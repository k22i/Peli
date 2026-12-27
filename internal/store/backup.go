package store

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"

	bolt "go.etcd.io/bbolt"
)

// ErrSyncedProfile means a backup can't be restored into a profile linked to
// Nuvio: the account is where its data comes from (ADR-0072).
var ErrSyncedProfile = errors.New("store: a backup can't be restored into a synced profile")

// maxBackupID bounds the ids in a backup, well under bbolt's key limit.
const maxBackupID = 1024

// Backup is the part of a profile a backup file carries (ADR-0072). It lists
// what is in, so a new bucket or setting stays out of files until it is added
// here on purpose.
type Backup struct {
	Library  []LibraryItem `json:"library"`
	Progress []Progress    `json:"progress"`
	Watched  []WatchedItem `json:"watched"`
	// Settings is a ProfileSettings, or nil for a profile that never saved
	// any, whose defaults must not overwrite another's choices.
	Settings         json.RawMessage             `json:"settings,omitempty"`
	TitleAdjustments map[string]TitleAdjustments `json:"titleAdjustments,omitempty"`
	// HomeLayout and Collections are Nuvio's blobs, as stored (ADR-0022).
	HomeLayout        json.RawMessage  `json:"homeLayout,omitempty"`
	Collections       json.RawMessage  `json:"collections,omitempty"`
	ContinueDismissed map[string]int64 `json:"continueDismissed,omitempty"`
	Addons            []Addon          `json:"addons,omitempty"`
}

// Merged counts what MergeBackup changed.
type Merged struct {
	Library, Progress, Watched, Addons int
}

// ExportBackup reads profile id's backup in one transaction, with every addon
// in its list: the caller decides which leave the device. A kids profile, as
// the target or in use, is refused (ErrKidsProfile).
func (s *Store) ExportBackup(id uint64) (Profile, Backup, error) {
	var profile Profile
	b := Backup{Library: []LibraryItem{}, Progress: []Progress{}, Watched: []WatchedItem{}}
	err := s.db.View(func(tx *bolt.Tx) error {
		p, err := profileBucket(tx, id)
		if err != nil {
			return err
		}
		if profile, err = backupProfile(tx, p); err != nil {
			return err
		}
		if err := each(p.Bucket(bucketLibrary), func(v LibraryItem) { b.Library = append(b.Library, v) }); err != nil {
			return err
		}
		if err := each(p.Bucket(bucketProgress), func(v Progress) { b.Progress = append(b.Progress, v) }); err != nil {
			return err
		}
		if err := each(p.Bucket(bucketWatched), func(v WatchedItem) { b.Watched = append(b.Watched, v) }); err != nil {
			return err
		}
		if data := p.Get(keySettings); data != nil {
			settings := DefaultProfileSettings()
			if err := decodeOnto(data, &settings); err != nil {
				return err
			}
			if err := carryOverAudioLanguage(data, &settings); err != nil {
				return err
			}
			normaliseSettings(&settings)
			if b.Settings, err = json.Marshal(settings); err != nil {
				return err
			}
		}
		if titles := p.Bucket(bucketTitles); titles != nil {
			b.TitleAdjustments = map[string]TitleAdjustments{}
			if err := titles.ForEach(func(k, data []byte) error {
				var adj TitleAdjustments
				if err := json.Unmarshal(data, &adj); err != nil {
					return err
				}
				b.TitleAdjustments[string(k)] = adj
				return nil
			}); err != nil {
				return err
			}
		}
		// Values are only valid inside the transaction.
		b.HomeLayout = bytes.Clone(p.Get(keyHomeLayout))
		b.Collections = bytes.Clone(p.Get(keyCollections))
		if err := decodeOnto(p.Get(keyContinueDismissed), &b.ContinueDismissed); err != nil {
			return err
		}
		return decodeOnto(p.Get(keyAddons), &b.Addons)
	})
	return profile, b, err
}

// backupProfile returns the profile of bucket p, refusing a kids one, and any
// while a kids profile is in use (#26).
func backupProfile(tx *bolt.Tx, p *bolt.Bucket) (Profile, error) {
	var profile Profile
	if err := json.Unmarshal(p.Get(keyProfile), &profile); err != nil {
		return Profile{}, err
	}
	if profile.Kids {
		return Profile{}, ErrKidsProfile
	}
	if current := tx.Bucket(bucketSettings).Get(keyCurrent); current != nil {
		if c := tx.Bucket(bucketProfiles).Bucket(current); c != nil {
			var inUse Profile
			if err := json.Unmarshal(c.Get(keyProfile), &inUse); err != nil {
				return Profile{}, err
			}
			if inUse.Kids {
				return Profile{}, ErrKidsProfile
			}
		}
	}
	return profile, nil
}

// Check validates every record of a backup read from a file, with the rules
// the store applies when it saves them, and tidies what it can: progress keys
// are rebuilt, languages Peli doesn't accept are dropped from the settings,
// and built-in addons are left out.
func (b *Backup) Check() error {
	bad := func(what string) error { return fmt.Errorf("%w: backup %s", ErrInvalidItem, what) }
	id := func(v string) bool { return v != "" && len(v) <= maxBackupID && !strings.ContainsRune(v, 0) }
	number := func(n *int) bool { return n == nil || (*n >= 0 && *n < 1<<31) }
	for _, item := range b.Library {
		if !id(item.ContentID) || !id(item.ContentType) || item.AddedAt < 0 {
			return bad("library item")
		}
	}
	for i := range b.Progress {
		p := &b.Progress[i]
		if !id(p.ContentID) || !id(p.ContentType) || !number(p.Season) || !number(p.Episode) ||
			p.Position < 0 || p.Duration < 0 || p.LastWatched < 0 {
			return bad("progress")
		}
		if p.VideoID == "" {
			p.VideoID = p.ContentID
		}
		p.Key = ProgressKey(p.ContentID, p.Season, p.Episode)
	}
	for _, item := range b.Watched {
		if !id(item.ContentID) || !id(item.ContentType) || !number(item.Season) || !number(item.Episode) || item.WatchedAt < 0 {
			return bad("watched item")
		}
	}
	if b.Settings != nil {
		settings := DefaultProfileSettings()
		if err := json.Unmarshal(b.Settings, &settings); err != nil {
			return bad("settings")
		}
		normaliseSettings(&settings)
		if err := validateProfileSettings(settings); err != nil {
			return bad("settings")
		}
		data, err := json.Marshal(settings)
		if err != nil {
			return err
		}
		b.Settings = data
	}
	for contentID, adj := range b.TitleAdjustments {
		if !id(contentID) || adj.empty() || !adj.valid() {
			return bad("title adjustments")
		}
	}
	if b.HomeLayout != nil {
		var layout nuvioLayout
		data, err := canonicalJSON(b.HomeLayout)
		if err != nil || json.Unmarshal(data, &layout) != nil || data[0] != '{' {
			return bad("home layout")
		}
		b.HomeLayout = data
	}
	if b.Collections != nil {
		var list []nuvioCollection
		data, err := canonicalJSON(b.Collections)
		if err != nil || json.Unmarshal(data, &list) != nil || data[0] != '[' {
			return bad("collections")
		}
		seen := map[string]bool{}
		for _, c := range list {
			if c.ID == "" || seen[c.ID] {
				return bad("collections")
			}
			seen[c.ID] = true
		}
		b.Collections = data
	}
	for contentID, at := range b.ContinueDismissed {
		if !id(contentID) || at < 0 {
			return bad("dismissed titles")
		}
	}
	b.Addons = slices.DeleteFunc(b.Addons, func(a Addon) bool { return IsBuiltinAddon(a.URL) })
	if err := validateAddons(b.Addons); err != nil {
		return bad("addons") // without err, which names the address
	}
	return nil
}

// normaliseSettings drops language codes Peli doesn't accept and repeats, and
// gives the lists a value.
func normaliseSettings(settings *ProfileSettings) {
	valid := func(code string) string {
		if languageCode.MatchString(code) {
			return code
		}
		return ""
	}
	settings.SubtitleLanguage = valid(settings.SubtitleLanguage)
	settings.SecondSubtitleLanguage = valid(settings.SecondSubtitleLanguage)
	audio := []string{}
	for _, code := range settings.AudioLanguages {
		if valid(code) != "" && !slices.Contains(audio, code) && len(audio) < MaxAudioLanguages {
			audio = append(audio, code)
		}
	}
	settings.AudioLanguages = audio
	if settings.PicturePresets == nil {
		settings.PicturePresets = []NamedPicture{}
	}
	if settings.SubtitleStyle.Font == "" {
		settings.SubtitleStyle = DefaultSubtitleStyle()
	}
}

// MergeBackup merges a checked backup into local profile id in one
// transaction: library and watched marks are joined, the newer progress
// wins, settings, title adjustments, home layout and collections the file has
// replace the profile's, and addons it lacks go at the end. Nothing is queued
// for Nuvio. A kids profile is refused (ErrKidsProfile), and so is one that
// syncs (ErrSyncedProfile).
func (s *Store) MergeBackup(id uint64, b Backup) (Merged, error) {
	var merged Merged
	err := s.db.Update(func(tx *bolt.Tx) error {
		merged = Merged{}
		p, err := profileBucket(tx, id)
		if err != nil {
			return err
		}
		profile, err := backupProfile(tx, p)
		if err != nil {
			return err
		}
		if profile.NuvioIndex != nil {
			return ErrSyncedProfile
		}

		library := p.Bucket(bucketLibrary)
		for _, item := range b.Library {
			key := []byte(libraryKey(item.ContentID, item.ContentType))
			if library.Get(key) != nil {
				continue
			}
			if err := put(library, key, item); err != nil {
				return err
			}
			merged.Library++
		}

		dismissed := map[string]int64{}
		if err := decodeOnto(p.Get(keyContinueDismissed), &dismissed); err != nil {
			return err
		}
		progress := p.Bucket(bucketProgress)
		for _, entry := range b.Progress {
			var had Progress
			data := progress.Get([]byte(entry.Key))
			if err := decodeOnto(data, &had); err != nil {
				return err
			}
			if data != nil && had.LastWatched >= entry.LastWatched {
				continue
			}
			if err := put(progress, []byte(entry.Key), entry); err != nil {
				return err
			}
			merged.Progress++
			// Watched after it was dismissed: it's back, as when played.
			if at, ok := dismissed[entry.ContentID]; ok && entry.LastWatched > at {
				delete(dismissed, entry.ContentID)
			}
		}

		watched := p.Bucket(bucketWatched)
		for _, item := range b.Watched {
			key := watchedKey(item.ContentID, item.Season, item.Episode)
			if watched.Get(key) != nil {
				continue
			}
			if err := put(watched, key, item); err != nil {
				return err
			}
			merged.Watched++
		}

		if len(b.ContinueDismissed) > 0 {
			last := map[string]int64{}
			if err := each(progress, func(v Progress) { last[v.ContentID] = max(last[v.ContentID], v.LastWatched) }); err != nil {
				return err
			}
			for contentID, at := range b.ContinueDismissed {
				if at > dismissed[contentID] && at >= last[contentID] {
					dismissed[contentID] = at
				}
			}
		}
		if len(dismissed) > 0 {
			err = put(p, keyContinueDismissed, dismissed)
		} else {
			err = p.Delete(keyContinueDismissed)
		}
		if err != nil {
			return err
		}

		if b.Settings != nil {
			if err := mergeSettings(p, b.Settings); err != nil {
				return err
			}
		}
		if len(b.TitleAdjustments) > 0 {
			titles, err := p.CreateBucketIfNotExists(bucketTitles)
			if err != nil {
				return err
			}
			for contentID, adj := range b.TitleAdjustments {
				if err := put(titles, []byte(contentID), adj); err != nil {
					return err
				}
			}
		}
		if b.HomeLayout != nil {
			if err := p.Put(keyHomeLayout, b.HomeLayout); err != nil {
				return err
			}
		}
		if b.Collections != nil {
			if err := p.Put(keyCollections, b.Collections); err != nil {
				return err
			}
		}
		if len(b.Addons) == 0 {
			return nil
		}
		return editAddonList(p, func(addons []Addon) ([]Addon, error) {
			for _, addon := range b.Addons {
				if indexOfAddon(addons, addon.URL) < 0 {
					addons = append(addons, addon)
					merged.Addons++
				}
			}
			return addons, nil
		})
	})
	if err != nil {
		return Merged{}, err
	}
	return merged, nil
}

// mergeSettings replaces the profile's settings with the file's. A file saved
// without addons has no anime poster addon, so the profile's stays.
func mergeSettings(p *bolt.Bucket, data json.RawMessage) error {
	settings := DefaultProfileSettings()
	if err := json.Unmarshal(data, &settings); err != nil {
		return err
	}
	if settings.AnimePosterAddon == "" {
		var had ProfileSettings
		if err := decodeOnto(p.Get(keySettings), &had); err != nil {
			return err
		}
		settings.AnimePosterAddon = had.AnimePosterAddon
	}
	return put(p, keySettings, settings)
}
