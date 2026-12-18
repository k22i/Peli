package store

import (
	"fmt"
	"sort"
	"time"

	bolt "go.etcd.io/bbolt"
)

var keyContinueDismissed = []byte("continue-dismissed")

// Progress is how far a profile got in a film or episode. Fields follow
// Nuvio's watch_progress; positions are ms, times ms since epoch.
type Progress struct {
	// Built by SaveProgress the way Nuvio builds it: the content ID, or
	// "<content id>_s<season>e<episode>" for an episode.
	Key         string `json:"key"`
	ContentID   string `json:"contentId"`
	ContentType string `json:"contentType"`
	VideoID     string `json:"videoId"`
	Season      *int   `json:"season,omitempty"`
	Episode     *int   `json:"episode,omitempty"`
	Position    int64  `json:"position"`
	Duration    int64  `json:"duration"`
	LastWatched int64  `json:"lastWatched"`
}

// ProgressKey returns Nuvio's progress key for a title or episode.
func ProgressKey(contentID string, season, episode *int) string {
	if season == nil || episode == nil {
		return contentID
	}
	return fmt.Sprintf("%s_s%de%d", contentID, *season, *episode)
}

// finished matches Nuvio, which marks an item watched at 90 %.
func (p Progress) finished() bool {
	return p.Duration > 0 && p.Position*10 >= p.Duration*9
}

// ContinueWatching returns profile id's unfinished progress, most recently
// watched first, with only the latest entry per title.
func (s *Store) ContinueWatching(id uint64) ([]Progress, error) {
	all := []Progress{}
	err := s.view(id, func(p *bolt.Bucket) error {
		return each(p.Bucket(bucketProgress), func(entry Progress) { all = append(all, entry) })
	})
	if err != nil {
		return nil, err
	}
	sort.SliceStable(all, func(i, j int) bool { return all[i].LastWatched > all[j].LastWatched })

	entries := []Progress{}
	seen := map[string]bool{}
	for _, entry := range all {
		if seen[entry.ContentID] {
			continue
		}
		seen[entry.ContentID] = true
		if entry.Position > 0 && !entry.finished() {
			entries = append(entries, entry)
		}
	}
	return entries, nil
}

// FinishedProgress returns profile id's finished (≥ 90 %) progress entries,
// most recently watched first. Used by Up Next and New episodes to track
// rewatch recency without mutating synced watched marks.
func (s *Store) FinishedProgress(id uint64) ([]Progress, error) {
	entries := []Progress{}
	err := s.view(id, func(p *bolt.Bucket) error {
		return each(p.Bucket(bucketProgress), func(entry Progress) {
			if entry.finished() {
				entries = append(entries, entry)
			}
		})
	})
	if err != nil {
		return nil, err
	}
	sort.SliceStable(entries, func(i, j int) bool { return entries[i].LastWatched > entries[j].LastWatched })
	return entries, nil
}

// TitleProgress returns profile id's progress in a film, or in every episode
// of a series, in key order.
func (s *Store) TitleProgress(id uint64, contentID string) ([]Progress, error) {
	entries := []Progress{}
	err := s.view(id, func(p *bolt.Bucket) error {
		return eachPrefix(p.Bucket(bucketProgress), []byte(contentID), func(entry Progress) {
			// The prefix also matches longer IDs ("tt12" and "tt123").
			if entry.ContentID == contentID {
				entries = append(entries, entry)
			}
		})
	})
	return entries, err
}

// SaveProgress stores progress for profile id, setting its Key.
func (s *Store) SaveProgress(id uint64, entry Progress) (Progress, error) {
	if entry.ContentID == "" || entry.ContentType == "" {
		return Progress{}, fmt.Errorf("%w: progress needs a content ID and type", ErrInvalidItem)
	}
	if entry.VideoID == "" {
		entry.VideoID = entry.ContentID
	}
	entry.Key = ProgressKey(entry.ContentID, entry.Season, entry.Episode)
	err := s.update(id, func(p *bolt.Bucket) error {
		if err := put(p.Bucket(bucketProgress), []byte(entry.Key), entry); err != nil {
			return err
		}
		if err := clearDismissed(p, entry.ContentID); err != nil {
			return err
		}
		return enqueue(p, SurfaceProgress, OpUpsert, entry.Key, entry)
	})
	if err != nil {
		return Progress{}, err
	}
	return entry, nil
}

// RemoveProgress removes the progress entry with key from profile id.
func (s *Store) RemoveProgress(id uint64, key string) error {
	return s.update(id, func(p *bolt.Bucket) error {
		return remove(p, bucketProgress, SurfaceProgress, []byte(key), key)
	})
}

// ClearContinueWatching takes a title out of profile id's Continue Watching
// without marking it watched: it removes the title's unfinished progress, in
// one transaction, queues the deletes like any removal, and records a local
// dismissal timestamp so a series with watched episodes stays out of Continue
// Watching until the user plays or marks an episode again.
func (s *Store) ClearContinueWatching(id uint64, contentID string) (int, error) {
	removed := 0
	err := s.update(id, func(p *bolt.Bucket) error {
		var keys []string
		err := eachPrefix(p.Bucket(bucketProgress), []byte(contentID), func(entry Progress) {
			// The prefix also matches longer IDs ("tt12" and "tt123").
			if entry.ContentID == contentID && !entry.finished() {
				keys = append(keys, entry.Key)
			}
		})
		if err != nil {
			return err
		}
		for _, key := range keys {
			if err := remove(p, bucketProgress, SurfaceProgress, []byte(key), key); err != nil {
				return err
			}
		}
		if contentID != "" {
			if err := setDismissed(p, contentID, time.Now().UnixMilli()); err != nil {
				return err
			}
		}
		removed = len(keys)
		return nil
	})
	return removed, err
}

// ContinueDismissed returns the content IDs profile id explicitly removed from
// Continue Watching, mapped to the dismissal time (ms since epoch). Stored
// locally on this device; Nuvio has no dismissal surface to sync.
func (s *Store) ContinueDismissed(id uint64) (map[string]int64, error) {
	dismissed := map[string]int64{}
	err := s.view(id, func(p *bolt.Bucket) error {
		return decodeOnto(p.Get(keyContinueDismissed), &dismissed)
	})
	return dismissed, err
}

// UndismissContinueWatching forgets a dismissal recorded by
// ClearContinueWatching, for the Undo toast action.
func (s *Store) UndismissContinueWatching(id uint64, contentID string) error {
	if contentID == "" {
		return nil
	}
	return s.update(id, func(p *bolt.Bucket) error {
		return clearDismissed(p, contentID)
	})
}

func setDismissed(p *bolt.Bucket, contentID string, at int64) error {
	dismissed := map[string]int64{}
	if err := decodeOnto(p.Get(keyContinueDismissed), &dismissed); err != nil {
		return err
	}
	dismissed[contentID] = at
	return put(p, keyContinueDismissed, dismissed)
}

func clearDismissed(p *bolt.Bucket, contentID string) error {
	raw := p.Get(keyContinueDismissed)
	if len(raw) == 0 {
		return nil
	}
	dismissed := map[string]int64{}
	if err := decodeOnto(raw, &dismissed); err != nil {
		return err
	}
	if _, ok := dismissed[contentID]; !ok {
		return nil
	}
	delete(dismissed, contentID)
	if len(dismissed) == 0 {
		return p.Delete(keyContinueDismissed)
	}
	return put(p, keyContinueDismissed, dismissed)
}
