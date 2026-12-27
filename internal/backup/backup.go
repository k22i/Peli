// Package backup saves a profile to a file and brings it back (ADR-0072):
// library, progress, watched marks, settings and, if asked, addons. It is for
// what Nuvio doesn't keep: the Guest profile, above all. A file never holds a
// token, a key, a PIN or a Live TV address; addon addresses can carry a debrid
// key, so they're in it only when the user says so.
package backup

import (
	"encoding/json"
	"errors"

	"github.com/k22i/Peli/internal/store"
)

// Codes for MarshalError.
const (
	CodeKids    = "kids_profile" // kids profiles neither save nor restore
	CodeSynced  = "synced"       // restoring is for local profiles only
	CodeInvalid = "invalid"      // not a Peli backup
	CodeNewer   = "newer"        // from a later Peli
	CodeExpired = "expired"      // the opened file was dropped; open it again
	CodeFailed  = "failed"
)

// Error is a refusal or a failure with a code.
type Error struct{ Code string }

func (e *Error) Error() string { return "backup: " + e.Code }

func fail(code string) error { return &Error{Code: code} }

// MarshalError gives the frontend a code for each error.
func MarshalError(err error) []byte {
	code := CodeFailed
	var e *Error
	if errors.As(err, &e) {
		code = e.Code
	}
	data, _ := json.Marshal(map[string]string{"code": code, "message": "backup: " + code})
	return data
}

// SaveOptions is what goes in the file besides the library, progress, watched
// marks and settings.
type SaveOptions struct {
	Addons bool `json:"addons"`
}

// Summary is what an opened file holds, for the user to confirm.
type Summary struct {
	// Token names the opened file for Restore, once.
	Token string `json:"token"`
	// Profile is the name it was saved from, SavedAt when (unix ms).
	Profile  string `json:"profile"`
	SavedAt  int64  `json:"savedAt"`
	Library  int    `json:"library"`
	Progress int    `json:"progress"`
	Watched  int    `json:"watched"`
	Addons   int    `json:"addons"`
}

// Restored is what Restore changed.
type Restored struct {
	Library  int `json:"library"`
	Progress int `json:"progress"`
	Watched  int `json:"watched"`
	Addons   int `json:"addons"`
}

// Config is what the service is built from.
type Config struct {
	Open    func() *store.Store
	Version string
}

// Service is the bound API.
type Service struct{ cfg Config }

// NewService returns a Service over cfg's store.
func NewService(cfg Config) *Service { return &Service{cfg: cfg} }

// Save asks where, and writes profileID's backup there. It returns false when
// the user cancelled.
func (s *Service) Save(profileID uint64, options SaveOptions) (bool, error) {
	return false, fail(CodeFailed)
}

// Open asks for a file and reads it; nil when the user cancelled. Nothing
// changes until Restore.
func (s *Service) Open() (*Summary, error) { return nil, fail(CodeFailed) }

// Restore merges the opened file into profileID, a local profile: the newer
// progress wins, library and watched marks are joined, settings are replaced
// and addons it doesn't have are added at the end.
func (s *Service) Restore(profileID uint64, token string) (Restored, error) {
	return Restored{}, fail(CodeFailed)
}
