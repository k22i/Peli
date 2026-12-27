// Package notify tells a profile about new episodes with the system's own
// notifications (ADR-0069). The frontend knows what airs when (lib/calendar.ts)
// and hands over the whole list for a profile; the system keeps the schedule
// where it can (UNUserNotificationCenter on macOS and iOS), so a reminder comes
// even when Peli isn't running. A tap comes back as a links.Link.
package notify

import (
	"encoding/json"
	"errors"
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
type Service struct{}

// NewService returns a Service on this platform's notifications.
func NewService() *Service { return &Service{} }

// Permission says whether Peli may notify, without asking.
func (s *Service) Permission() string { return PermissionUnsupported }

// Request asks the user, if they haven't been, and returns the answer.
func (s *Service) Request() (string, error) { return PermissionUnsupported, nil }

// Schedule replaces profileID's reminders with these; an empty list clears
// them. Past ones are dropped.
func (s *Service) Schedule(profileID uint64, reminders []Reminder) error {
	return fail(CodeUnsupported)
}
