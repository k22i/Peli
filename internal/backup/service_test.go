package backup

import (
	"bytes"
	"compress/gzip"
	"errors"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/k22i/Peli/internal/store"
)

// fake stands in for the dialogs: what was saved is what gets opened.
type fake struct{ path string }

func (f *fake) save(name string, data []byte) (bool, error) {
	f.path = filepath.Join(filepath.Dir(f.path), name)
	return true, writeFile(f.path, data)
}

func (f *fake) open() (string, func(), error) { return f.path, func() {}, nil }

type rig struct {
	*Service
	db    *store.Store
	files *fake
}

func newRig(t *testing.T) rig {
	t.Helper()
	db, err := store.Open(filepath.Join(t.TempDir(), "peli.db"))
	ok(t, err)
	t.Cleanup(func() { db.Close() })
	s := NewService(Config{Open: func() *store.Store { return db }, Version: "1.2.3"})
	files := &fake{path: filepath.Join(t.TempDir(), "none")}
	s.files = files
	return rig{s, db, files}
}

func (r rig) guest(t *testing.T) uint64 {
	t.Helper()
	p, err := r.db.CurrentProfile()
	ok(t, err)
	return p.ID
}

func ok(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}

func same(t *testing.T, got, want any) {
	t.Helper()
	if !reflect.DeepEqual(got, want) {
		t.Errorf("got %+v, want %+v", got, want)
	}
}

func code(t *testing.T, err error, want string) {
	t.Helper()
	var e *Error
	if !errors.As(err, &e) || e.Code != want {
		t.Errorf("got error %v, want code %q", err, want)
	}
}

const (
	addonURL  = "https://addon.example/CONFIG-SECRETKEY/manifest.json"
	addonHost = "addon.example"
)

var film = store.LibraryItem{
	ContentID: "tt1", ContentType: "movie", Name: "One", AddedAt: 10,
	Poster:       "https://addon.example/CONFIG-SECRETKEY/poster/tt1.jpg",
	Background:   "https://images.metahub.space/background/medium/tt1/img",
	AddonBaseURL: "https://addon.example/CONFIG-SECRETKEY",
}

// seed fills profile id with a bit of everything, addon addresses in every
// place they can turn up.
func seed(t *testing.T, db *store.Store, id uint64) {
	t.Helper()
	one, two := 1, 2
	ok(t, db.SaveLibraryItem(id, film))
	_, err := db.SaveProgress(id, store.Progress{ContentID: "tt9", ContentType: "series", Season: &one, Episode: &two, Position: 5, Duration: 100, LastWatched: 1000})
	ok(t, err)
	ok(t, db.MarkWatched(id, store.WatchedItem{ContentID: "tt9", ContentType: "series", Season: &one, Episode: &one, WatchedAt: 900}))
	settings := store.DefaultProfileSettings()
	settings.AudioLanguages = []string{"fr", "en"}
	settings.AnimePosterAddon = addonURL
	ok(t, db.SaveProfileSettings(id, settings))
	ok(t, db.SetTitleAdjustments(id, "tt1", &store.TitleAdjustments{Sound: &store.Sound{Equalizer: "bass"}, ChangedAt: 5}))
	ok(t, db.InstallAddon(id, store.Addon{URL: addonURL, Name: "Mine", Enabled: true}))
	ok(t, db.SetChosenSource(id, "tt9", &store.ChosenSource{Source: addonURL}))
	ok(t, db.SetCollections(id, []byte(`[{"id":"c","title":"Favourites","folders":[{"id":"f","coverImageUrl":"`+addonURL+`","sources":[]}]}]`)))
	ok(t, db.SetHomeLayout(id, store.HomeLayout{Rows: []store.HomeRow{{CollectionID: "c", Enabled: true}}}))
}

// unzip returns the saved file's JSON.
func unzip(t *testing.T, path string) []byte {
	t.Helper()
	f, err := os.Open(path)
	ok(t, err)
	defer f.Close()
	zip, err := gzip.NewReader(f)
	ok(t, err)
	data, err := io.ReadAll(zip)
	ok(t, err)
	return data
}

func (r rig) write(t *testing.T, data []byte) {
	t.Helper()
	r.files.path = filepath.Join(filepath.Dir(r.files.path), "file.pelibackup")
	ok(t, os.WriteFile(r.files.path, data, 0o600))
}

func zipped(t *testing.T, data []byte) []byte {
	t.Helper()
	var out bytes.Buffer
	zip := gzip.NewWriter(&out)
	_, err := zip.Write(data)
	ok(t, err)
	ok(t, zip.Close())
	return out.Bytes()
}

// save backs up the source's Guest and points the target's dialog at it.
func save(t *testing.T, from, to rig, options SaveOptions) *Summary {
	t.Helper()
	saved, err := from.Save(from.guest(t), options)
	ok(t, err)
	if !saved {
		t.Fatal("not saved")
	}
	to.files.path = from.files.path
	summary, err := to.Open()
	ok(t, err)
	return summary
}

func TestRoundTripIntoAFreshGuest(t *testing.T) {
	from, to := newRig(t), newRig(t)
	seed(t, from.db, from.guest(t))
	summary := save(t, from, to, SaveOptions{Addons: true})
	same(t, []any{summary.Profile, summary.Library, summary.Progress, summary.Watched, summary.Addons}, []any{"Guest", 1, 1, 1, 1})
	if name := filepath.Base(from.files.path); !strings.HasPrefix(name, "Peli-Guest-") || !strings.HasSuffix(name, ".pelibackup") {
		t.Errorf("file name %q", name)
	}
	if info, err := os.Stat(from.files.path); err != nil || info.Mode().Perm() != 0o600 {
		t.Errorf("file mode %v, %v", info.Mode(), err)
	}

	id := to.guest(t)
	restored, err := to.Restore(id, summary.Token)
	ok(t, err)
	same(t, restored, Restored{Library: 1, Progress: 1, Watched: 1, Addons: 1})

	source := from.guest(t)
	for name, read := range map[string]func(*store.Store, uint64) (any, error){
		"library":     func(s *store.Store, id uint64) (any, error) { return s.Library(id) },
		"progress":    func(s *store.Store, id uint64) (any, error) { return s.TitleProgress(id, "tt9") },
		"watched":     func(s *store.Store, id uint64) (any, error) { return s.Watched(id) },
		"settings":    func(s *store.Store, id uint64) (any, error) { return s.ProfileSettings(id) },
		"adjustments": func(s *store.Store, id uint64) (any, error) { return s.TitleAdjustments(id, "tt1") },
		"collections": func(s *store.Store, id uint64) (any, error) { return s.Collections(id) },
		"layout":      func(s *store.Store, id uint64) (any, error) { return s.HomeLayout(id) },
		"addons":      func(s *store.Store, id uint64) (any, error) { return s.Addons(id) },
	} {
		want, err := read(from.db, source)
		ok(t, err)
		got, err := read(to.db, id)
		ok(t, err)
		if !reflect.DeepEqual(got, want) {
			t.Errorf("%s: got %+v, want %+v", name, got, want)
		}
	}
	pending, err := to.db.Pending(id)
	ok(t, err)
	same(t, len(pending), 0)

	// The token is for one restore.
	_, err = to.Restore(id, summary.Token)
	code(t, err, CodeExpired)
}

func TestAddonAddressesStayOutUnlessAsked(t *testing.T) {
	from, to := newRig(t), newRig(t)
	seed(t, from.db, from.guest(t))
	summary := save(t, from, to, SaveOptions{})
	same(t, summary.Addons, 0)
	data := unzip(t, from.files.path)
	for _, secret := range []string{addonHost, "SECRETKEY"} {
		if bytes.Contains(data, []byte(secret)) {
			t.Errorf("the file holds %q:\n%s", secret, data)
		}
	}
	// Artwork that isn't the addon's stays.
	if !bytes.Contains(data, []byte(film.Background)) {
		t.Error("public artwork was dropped")
	}

	// A target that has its own anime poster addon keeps it.
	id := to.guest(t)
	settings := store.DefaultProfileSettings()
	settings.AnimePosterAddon = "https://mine.example/manifest.json"
	ok(t, to.db.SaveProfileSettings(id, settings))
	_, err := to.Restore(id, summary.Token)
	ok(t, err)
	got, err := to.db.ProfileSettings(id)
	ok(t, err)
	same(t, got.AnimePosterAddon, settings.AnimePosterAddon)
	same(t, got.AudioLanguages, []string{"fr", "en"})
}

func TestMergeKeepsWhatIsNewer(t *testing.T) {
	from, to := newRig(t), newRig(t)
	seed(t, from.db, from.guest(t))
	_, err := from.db.SaveProgress(from.guest(t), store.Progress{ContentID: "tt5", ContentType: "movie", Position: 50, Duration: 100, LastWatched: 5000})
	ok(t, err)

	id := to.guest(t)
	one, two := 1, 2
	mine := film
	mine.Name = "My own name"
	ok(t, to.db.SaveLibraryItem(id, mine))
	ok(t, to.db.SaveLibraryItem(id, store.LibraryItem{ContentID: "tt7", ContentType: "movie"}))
	newer, err := to.db.SaveProgress(id, store.Progress{ContentID: "tt9", ContentType: "series", Season: &one, Episode: &two, Position: 80, Duration: 100, LastWatched: 2000})
	ok(t, err)
	_, err = to.db.SaveProgress(id, store.Progress{ContentID: "tt5", ContentType: "movie", Position: 10, Duration: 100, LastWatched: 100})
	ok(t, err)
	ok(t, to.db.InstallAddon(id, store.Addon{URL: "https://other.example/manifest.json", Enabled: true}))

	summary := save(t, from, to, SaveOptions{Addons: true})
	restored, err := to.Restore(id, summary.Token)
	ok(t, err)
	same(t, restored, Restored{Library: 0, Progress: 1, Watched: 1, Addons: 1})

	episode, err := to.db.TitleProgress(id, "tt9")
	ok(t, err)
	same(t, episode, []store.Progress{newer})
	older, err := to.db.TitleProgress(id, "tt5")
	ok(t, err)
	same(t, older[0].Position, int64(50))
	library, err := to.db.Library(id)
	ok(t, err)
	same(t, len(library), 2)
	same(t, library[0].Name, "My own name")
	addons, err := to.db.Addons(id)
	ok(t, err)
	same(t, []string{addons[0].URL, addons[1].URL}, []string{"https://other.example/manifest.json", addonURL})
}

func TestBadFilesAreRefused(t *testing.T) {
	r := newRig(t)
	r.maxFile, r.maxData = 1<<10, 1<<12
	good := zipped(t, []byte(`{"format":"peli-backup","version":1}`))
	for name, file := range map[string]struct {
		data []byte
		code string
	}{
		"not gzip":        {[]byte(`{"format":"peli-backup","version":1}`), CodeInvalid},
		"truncated":       {good[:len(good)-6], CodeInvalid},
		"not JSON":        {zipped(t, []byte("hello")), CodeInvalid},
		"another format":  {zipped(t, []byte(`{"format":"other","version":1}`)), CodeInvalid},
		"a huge file":     {make([]byte, 2<<10), CodeInvalid},
		"a gzip bomb":     {zipped(t, []byte(`{"format":"peli-backup","version":1,"app":"`+strings.Repeat("a", 1<<13)+`"}`)), CodeInvalid},
		"a later version": {zipped(t, []byte(`{"format":"peli-backup","version":2,"library":{}}`)), CodeNewer},
		"a record without an id": {
			zipped(t, []byte(`{"format":"peli-backup","version":1,"library":[{"contentType":"movie"}]}`)), CodeInvalid,
		},
		"an unknown setting value": {
			zipped(t, []byte(`{"format":"peli-backup","version":1,"settings":{"captions":"loud"}}`)), CodeInvalid,
		},
		"a bad adjustment": {
			zipped(t, []byte(`{"format":"peli-backup","version":1,"titleAdjustments":{"tt1":{"sound":{"equalizer":"x"}}}}`)), CodeInvalid,
		},
	} {
		t.Run(name, func(t *testing.T) {
			r.write(t, file.data)
			summary, err := r.Open()
			if summary != nil {
				t.Errorf("opened: %+v", summary)
			}
			code(t, err, file.code)
		})
	}
}

// Settings from another build: a language Peli doesn't accept is dropped and
// a field it doesn't know is ignored.
func TestSettingsAreNormalised(t *testing.T) {
	r := newRig(t)
	r.write(t, zipped(t, []byte(`{"format":"peli-backup","version":1,"extra":1,
		"settings":{"audioLanguages":["fr","nonsense","fr"],"subtitleLanguage":"??","future":true}}`)))
	summary, err := r.Open()
	ok(t, err)
	id := r.guest(t)
	_, err = r.Restore(id, summary.Token)
	ok(t, err)
	got, err := r.db.ProfileSettings(id)
	ok(t, err)
	same(t, got.AudioLanguages, []string{"fr"})
	same(t, got.SubtitleLanguage, "")
}

func TestOpenedFileExpires(t *testing.T) {
	r := newRig(t)
	now := time.Now()
	r.now = func() time.Time { return now }
	r.write(t, zipped(t, []byte(`{"format":"peli-backup","version":1}`)))
	first, err := r.Open()
	ok(t, err)
	// Opening another drops the first.
	second, err := r.Open()
	ok(t, err)
	_, err = r.Restore(r.guest(t), first.Token)
	code(t, err, CodeExpired)

	now = now.Add(openFor)
	_, err = r.Restore(r.guest(t), second.Token)
	code(t, err, CodeExpired)
}

func TestKidsAndSyncedAreRefused(t *testing.T) {
	r := newRig(t)
	index := 1
	linked, err := r.db.CreateProfile(store.Profile{Name: "Linked", NuvioIndex: &index, PinEnabled: true})
	ok(t, err)
	r.write(t, zipped(t, []byte(`{"format":"peli-backup","version":1}`)))
	summary, err := r.Open()
	ok(t, err)
	_, err = r.Restore(linked.ID, summary.Token)
	code(t, err, CodeSynced)

	ok(t, r.db.SetKids(linked.ID, true))
	_, err = r.Restore(linked.ID, summary.Token)
	code(t, err, CodeKids)
	_, err = r.Save(linked.ID, SaveOptions{})
	code(t, err, CodeKids)
	ok(t, r.db.SetCurrentProfile(linked.ID))
	_, err = r.Open()
	code(t, err, CodeKids)
}
