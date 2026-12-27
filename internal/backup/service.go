package backup

import (
	"bytes"
	"compress/gzip"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
	"unicode"

	"github.com/k22i/Peli/internal/store"
)

const (
	format  = "peli-backup"
	version = 1
	// extension is the backup file's, without the dot.
	extension = "pelibackup"

	// A library of tens of thousands of titles is a few MB; these keep a
	// wrong or hostile file from filling memory.
	maxFileSize = 32 << 20
	maxDataSize = 128 << 20

	// openFor is how long an opened file waits for Restore.
	openFor = 10 * time.Minute
)

// document is the file: gzip-compressed JSON.
type document struct {
	Format  string `json:"format"`
	Version int    `json:"version"`
	App     string `json:"app"`
	SavedAt int64  `json:"savedAt"`
	Profile struct {
		Name string `json:"name"`
	} `json:"profile"`
	store.Backup
}

// files is where backups come from and go to: the system's dialogs on the
// desktop, the document picker on iOS.
type files interface {
	// save puts data in a file the user chooses, suggested as name; false
	// when they cancel.
	save(name string, data []byte) (bool, error)
	// open returns the path of the file the user chooses, "" when they
	// cancel, and what to call once it has been read.
	open() (path string, done func(), err error)
}

// opened is the file read by Open, waiting for Restore.
type opened struct {
	token  string
	until  time.Time
	backup store.Backup
	expire *time.Timer
}

// Service is the bound API.
type Service struct {
	cfg     Config
	files   files
	now     func() time.Time
	maxFile int64
	maxData int64

	mu      sync.Mutex
	pending *opened
}

// NewService returns a Service over cfg's store.
func NewService(cfg Config) *Service {
	return &Service{cfg: cfg, files: newFiles(), now: time.Now, maxFile: maxFileSize, maxData: maxDataSize}
}

// Save asks where, and writes profileID's backup there. It returns false when
// the user cancelled.
func (s *Service) Save(profileID uint64, options SaveOptions) (bool, error) {
	profile, b, err := s.cfg.Open().ExportBackup(profileID)
	if err != nil {
		return false, coded(err)
	}
	if err := strip(&b, options); err != nil {
		return false, fail(CodeFailed)
	}
	doc := document{Format: format, Version: version, App: s.cfg.Version, SavedAt: s.now().UnixMilli(), Backup: b}
	doc.Profile.Name = profile.Name
	var data bytes.Buffer
	zip := gzip.NewWriter(&data)
	if err := json.NewEncoder(zip).Encode(doc); err != nil {
		return false, fail(CodeFailed)
	}
	if err := zip.Close(); err != nil {
		return false, fail(CodeFailed)
	}
	saved, err := s.files.save(fileName(profile.Name, s.now()), data.Bytes())
	if err != nil {
		return false, fail(CodeFailed)
	}
	return saved, nil
}

// Open asks for a file and reads it; nil when the user cancelled. Nothing
// changes until Restore.
func (s *Service) Open() (*Summary, error) {
	current, ok, err := s.cfg.Open().ProfileInUse()
	if err != nil {
		return nil, fail(CodeFailed)
	}
	if ok && current.Kids {
		return nil, fail(CodeKids)
	}
	path, done, err := s.files.open()
	if err != nil {
		return nil, fail(CodeFailed)
	}
	if path == "" {
		return nil, nil
	}
	defer done()
	doc, err := s.read(path)
	if err != nil {
		return nil, err
	}

	random := make([]byte, 16)
	if _, err := rand.Read(random); err != nil {
		return nil, fail(CodeFailed)
	}
	file := &opened{token: hex.EncodeToString(random), until: s.now().Add(openFor), backup: doc.Backup}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.drop()
	s.pending = file
	// The file can hold addon keys, so it doesn't stay in memory unused.
	file.expire = time.AfterFunc(openFor, func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.pending == file {
			s.pending = nil
		}
	})
	return &Summary{
		Token: file.token, Profile: doc.Profile.Name, SavedAt: doc.SavedAt,
		Library: len(doc.Library), Progress: len(doc.Progress), Watched: len(doc.Watched), Addons: len(doc.Addons),
	}, nil
}

// read reads and checks the backup at path.
func (s *Service) read(path string) (*document, error) {
	f, err := os.Open(path)
	if err != nil {
		return nil, fail(CodeFailed)
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		return nil, fail(CodeFailed)
	}
	if !info.Mode().IsRegular() || info.Size() > s.maxFile {
		return nil, fail(CodeInvalid)
	}
	zip, err := gzip.NewReader(io.LimitReader(f, s.maxFile))
	if err != nil {
		return nil, fail(CodeInvalid)
	}
	data, err := io.ReadAll(io.LimitReader(zip, s.maxData+1))
	if err != nil || int64(len(data)) > s.maxData {
		return nil, fail(CodeInvalid)
	}
	// The header first: a later version may shape the rest differently.
	var header struct {
		Format  string `json:"format"`
		Version int    `json:"version"`
	}
	if json.Unmarshal(data, &header) != nil || header.Format != format || header.Version < 1 {
		return nil, fail(CodeInvalid)
	}
	if header.Version > version {
		return nil, fail(CodeNewer)
	}
	doc := &document{}
	if json.Unmarshal(data, doc) != nil || doc.Check() != nil {
		return nil, fail(CodeInvalid)
	}
	return doc, nil
}

// Restore merges the opened file into profileID, a local profile: the newer
// progress wins, library and watched marks are joined, settings are replaced
// and addons it doesn't have are added at the end.
func (s *Service) Restore(profileID uint64, token string) (Restored, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.pending == nil || token != s.pending.token || !s.now().Before(s.pending.until) {
		return Restored{}, fail(CodeExpired)
	}
	merged, err := s.cfg.Open().MergeBackup(profileID, s.pending.backup)
	if err != nil {
		// Nothing changed, so the file is still good for another try.
		return Restored{}, coded(err)
	}
	s.drop()
	return Restored{Library: merged.Library, Progress: merged.Progress, Watched: merged.Watched, Addons: merged.Addons}, nil
}

// drop forgets the opened file. s.mu is held.
func (s *Service) drop() {
	if s.pending != nil {
		s.pending.expire.Stop()
		s.pending = nil
	}
}

// coded turns a store error into the frontend's. The error's own text stays
// here: it can name an addon's address.
func coded(err error) error {
	switch {
	case errors.Is(err, store.ErrKidsProfile):
		return fail(CodeKids)
	case errors.Is(err, store.ErrSyncedProfile):
		return fail(CodeSynced)
	default:
		return fail(CodeFailed)
	}
}

// fileName is "Peli-<profile>-<date>.pelibackup", with what a file system
// won't take left out of the profile's name.
func fileName(profile string, at time.Time) string {
	name := strings.Map(func(r rune) rune {
		if unicode.IsControl(r) || strings.ContainsRune(`/\:*?"<>|`, r) {
			return -1
		}
		return r
	}, profile)
	if runes := []rune(name); len(runes) > 40 {
		name = string(runes[:40])
	}
	if name = strings.TrimSpace(name); name == "" {
		name = "profile"
	}
	return "Peli-" + name + "-" + at.Format(time.DateOnly) + "." + extension
}

// writeFile writes data to path for this user only, replacing it whole or not
// at all.
func writeFile(path string, data []byte) error {
	// CreateTemp makes the file 0600.
	tmp, err := os.CreateTemp(filepath.Dir(path), ".peli-backup-*")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // fails once renamed
	_, err = tmp.Write(data)
	if err == nil {
		err = tmp.Sync()
	}
	if closeErr := tmp.Close(); err == nil {
		err = closeErr
	}
	if err != nil {
		return err
	}
	return os.Rename(tmp.Name(), path)
}
