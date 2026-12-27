// Package links is what brings Peli to a page from outside it (ADR-0070): a
// peli:// link the system opened, or a tap on a notification. A Link waits in
// Pending until the frontend takes it, once a profile is in use and unlocked,
// as the Home Screen menu's taps do (internal/quickactions). Nothing here acts
// on a link: a party link only opens the Join page with its code filled in.
package links

import (
	"context"
	"log/slog"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// EventPending says a link is waiting for TakePending.
const EventPending = "links:pending"

// Scheme is Peli's URL scheme, registered in the Info.plists and the Windows
// installer.
const Scheme = "peli"

// The kinds of Link.
const (
	// KindParty is an invite: peli://party/<code>.
	KindParty = "party"
	// KindTitle opens a title's page, at VideoID's episode when it names one:
	// peli://title/<type>/<id>?video=<videoId>.
	KindTitle = "title"
)

// Link is where to go.
type Link struct {
	Kind string `json:"kind"`
	// Code is a party's, normalised; it's a credential, so never log it.
	Code string `json:"code,omitempty"`
	// ProfileID is whose title it is, 0 for whoever is watching.
	ProfileID uint64 `json:"profileId,omitempty"`
	Type      string `json:"type,omitempty"`
	ID        string `json:"id,omitempty"`
	VideoID   string `json:"videoId,omitempty"`
}

func init() {
	application.RegisterEvent[application.Void](EventPending)
}

// Open follows a URL the system handed to Peli. What Parse doesn't know is
// ignored. Only the kind is logged: a party link carries its code.
func Open(raw string) {
	l, ok := Parse(raw)
	if !ok {
		slog.Info("ignored a link Peli doesn't know")
		return
	}
	slog.Info("opening a link", "kind", l.Kind)
	Fire(l)
}

// Service is the bound API. The zero value is ready.
type Service struct{}

var (
	mu      sync.Mutex
	emit    func()
	pending *Link
)

// ServiceStartup wires the pending event to the app.
func (*Service) ServiceStartup(context.Context, application.ServiceOptions) error {
	if app := application.Get(); app != nil {
		mu.Lock()
		emit = func() { app.Event.Emit(EventPending) }
		mu.Unlock()
	}
	return nil
}

// Fire records a link for the frontend. A later one replaces one nobody took.
func Fire(l Link) {
	mu.Lock()
	pending = &l
	e := emit
	mu.Unlock()
	if e != nil {
		e()
	}
}

// TakePending returns the link waiting to be followed, once, or nil.
func (*Service) TakePending() *Link {
	mu.Lock()
	defer mu.Unlock()
	l := pending
	pending = nil
	return l
}
