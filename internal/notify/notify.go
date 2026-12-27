// Package notify tells a profile about new episodes with the system's own
// notifications (ADR-0069). The frontend knows what airs when (lib/calendar.ts)
// and hands over the whole list for a profile; the system keeps the schedule
// where it can (UNUserNotificationCenter on macOS and iOS), so a reminder comes
// even when Peli isn't running. A tap comes back as a links.Link.
package notify

import (
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"sync"
	"time"
)

// Permissions, as Permission and Request answer them.
const (
	PermissionGranted      = "granted"
	PermissionDenied       = "denied"
	PermissionUndetermined = "undetermined"
	// PermissionUnsupported: this build can't notify (Linux, or a bundle the
	// system won't let).
	PermissionUnsupported = "unsupported"
)

// MaxReminders is how many reminders are scheduled at most over all profiles:
// iOS keeps 64 per app. The soonest win.
const MaxReminders = 60

// Codes for MarshalError.
const (
	CodeInvalid     = "invalid"
	CodeDenied      = "denied"
	CodeUnsupported = "unsupported"
	CodeFailed      = "failed"
)

// Error is a refusal or a failure with a code.
type Error struct{ Code string }

func (e *Error) Error() string { return "notify: " + e.Code }

func fail(code string) error { return &Error{Code: code} }

// MarshalError gives the frontend a code for each error.
func MarshalError(err error) []byte {
	code := CodeFailed
	var e *Error
	if errors.As(err, &e) {
		code = e.Code
	}
	data, _ := json.Marshal(map[string]string{"code": code, "message": "notify: " + code})
	return data
}

// Reminder is one episode, or several of a show's on one day.
type Reminder struct {
	// ID is stable for the show and day ("tt0903747:2026-12-30"), so a new
	// Schedule replaces it rather than adding another.
	ID string `json:"id"`
	// Title and Body are the notification's text, already worded.
	Title string `json:"title"`
	Body  string `json:"body"`
	// At is when it shows, unix ms.
	At int64 `json:"at"`
	// What a tap opens.
	ContentType string `json:"contentType"`
	ContentID   string `json:"contentId"`
	VideoID     string `json:"videoId"`
}

// Service is the bound API.
type Service struct {
	p platform
	// mu keeps one Schedule's read of the pending reminders and its writes
	// together, or two profiles' could pass the cap between them.
	mu  sync.Mutex
	now func() time.Time
	// The profiles on this device (UseProfiles).
	profiles func() ([]uint64, error)
}

// NewService returns a Service on this platform's notifications.
func NewService() *Service { return &Service{p: newPlatform(), now: time.Now} }

// UseProfiles tells s which profiles exist, so it can drop the reminders of
// removed ones. Call it before the app runs. A function rather than a method,
// so Wails doesn't bind it.
func UseProfiles(s *Service, profiles func() ([]uint64, error)) { s.profiles = profiles }

// DropRemoved removes the pending reminders of profiles that no longer exist
// (signed out, deleted). It asks the system and waits, so keep it off the main
// thread.
func DropRemoved(s *Service) {
	s.mu.Lock()
	defer s.mu.Unlock()
	pending, err := s.p.pending()
	if err != nil {
		return // no notifications here, so nothing pending
	}
	_, gone := split(pending, s.exists())
	if len(gone) == 0 {
		return
	}
	if err := s.p.apply(gone, nil); err != nil {
		slog.Warn("notify: removed profiles' reminders not dropped", "error", err)
	}
}

// exists answers whether a profile is still on this device. With no list to
// go by, every profile is: nothing is removed on a guess.
func (s *Service) exists() func(uint64) bool {
	if s.profiles != nil {
		if ids, err := s.profiles(); err == nil {
			return func(id uint64) bool { return slices.Contains(ids, id) }
		}
	}
	return func(uint64) bool { return true }
}

// Permission says whether Peli may notify, without asking.
func (s *Service) Permission() string { return s.p.permission() }

// Request asks the user, if they haven't been, and returns the answer.
func (s *Service) Request() (string, error) {
	answer, err := s.p.request()
	if err != nil {
		return "", fail(CodeFailed)
	}
	return answer, nil
}

// Schedule replaces profileID's reminders with these; an empty list clears
// them. Past ones are dropped.
func (s *Service) Schedule(profileID uint64, reminders []Reminder) error {
	permission := s.p.permission()
	if permission == PermissionUnsupported {
		return fail(CodeUnsupported)
	}
	for _, r := range reminders {
		if r.ID == "" || r.Title == "" || r.ContentType == "" || r.ContentID == "" {
			return fail(CodeInvalid)
		}
	}
	// Clearing works without permission; scheduling would be silently lost.
	if len(reminders) > 0 && permission != PermissionGranted {
		return fail(CodeDenied)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	pending, err := s.p.pending()
	if err != nil {
		return fail(CodeFailed)
	}
	exists := s.exists()
	// A list sent for a profile just removed only clears it.
	if !exists(profileID) {
		reminders = nil
	}
	pending, gone := split(pending, exists)
	remove, add := plan(profileID, reminders, pending, s.now().UnixMilli())
	if err := s.p.apply(append(gone, remove...), add); err != nil {
		return fail(CodeFailed)
	}
	return nil
}
