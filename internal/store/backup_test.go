package store

import (
	"errors"
	"testing"

	bolt "go.etcd.io/bbolt"
)

// A restore that fails part of the way through leaves the profile as it was.
func TestMergeBackupIsAllOrNothing(t *testing.T) {
	s, _ := openTemp(t)
	guest := must[Profile](t)(s.CurrentProfile())
	// Addons are merged last, so a list that can't be read fails after
	// everything else was written.
	check(t, s.db.Update(func(tx *bolt.Tx) error {
		p, err := profileBucket(tx, guest.ID)
		if err != nil {
			return err
		}
		return p.Put(keyAddons, []byte("{broken"))
	}))

	b := Backup{
		Library:          []LibraryItem{{ContentID: "tt1", ContentType: "movie", Name: "One"}},
		Progress:         []Progress{{ContentID: "tt1", ContentType: "movie", Position: 5, Duration: 10, LastWatched: 1}},
		Watched:          []WatchedItem{{ContentID: "tt2", ContentType: "movie"}},
		Settings:         []byte(`{"audioLanguages":["fr"]}`),
		TitleAdjustments: map[string]TitleAdjustments{"tt1": {Sound: &Sound{Equalizer: "bass"}}},
		Addons:           []Addon{{URL: "https://a.example/manifest.json", Enabled: true}},
	}
	check(t, b.Check())
	if _, err := s.MergeBackup(guest.ID, b); err == nil {
		t.Fatal("merged over a broken addon list")
	}
	equal(t, must[[]LibraryItem](t)(s.Library(guest.ID)), []LibraryItem{})
	equal(t, must[[]Progress](t)(s.TitleProgress(guest.ID, "tt1")), []Progress{})
	equal(t, must[[]WatchedItem](t)(s.Watched(guest.ID)), []WatchedItem{})
	equal(t, must[ProfileSettings](t)(s.ProfileSettings(guest.ID)), DefaultProfileSettings())
	equal(t, must[int](t)(s.AdjustedTitles(guest.ID)), 0)
}

// Kids profiles neither give nor take a backup, a synced one takes none, and
// while a kids profile is in use no other profile's data moves either.
func TestBackupRefusals(t *testing.T) {
	s, _ := openTemp(t)
	guest := must[Profile](t)(s.CurrentProfile())
	linked := must[Profile](t)(s.CreateProfile(Profile{Name: "Linked", NuvioIndex: ptr(1), PinEnabled: true}))

	if _, err := s.MergeBackup(linked.ID, Backup{}); !errors.Is(err, ErrSyncedProfile) {
		t.Errorf("merging into a synced profile: %v", err)
	}
	if _, _, err := s.ExportBackup(linked.ID); err != nil {
		t.Errorf("saving a synced profile: %v", err)
	}

	check(t, s.SetKids(linked.ID, true))
	if _, _, err := s.ExportBackup(linked.ID); !errors.Is(err, ErrKidsProfile) {
		t.Errorf("saving a kids profile: %v", err)
	}
	if _, err := s.MergeBackup(linked.ID, Backup{}); !errors.Is(err, ErrKidsProfile) {
		t.Errorf("merging into a kids profile: %v", err)
	}
	check(t, s.SetCurrentProfile(linked.ID))
	if _, _, err := s.ExportBackup(guest.ID); !errors.Is(err, ErrKidsProfile) {
		t.Errorf("saving the Guest from a kids profile: %v", err)
	}
	if _, err := s.MergeBackup(guest.ID, Backup{}); !errors.Is(err, ErrKidsProfile) {
		t.Errorf("merging into the Guest from a kids profile: %v", err)
	}
}
