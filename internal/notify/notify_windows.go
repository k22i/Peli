//go:build windows

package notify

import (
	"context"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/services/notifications"

	"github.com/k22i/Peli/internal/links"
)

// toasts is Windows: Wails' notifications service for the toasts and the
// clicks on them. It can't schedule past the app's life, so the reminders are
// kept here with one timer and come only while Peli runs (ADR-0069).
type toasts struct {
	mu    sync.Mutex
	toast *notifications.NotificationService // nil until it has started
	items map[string]item
	timer *time.Timer
}

func newPlatform() platform { return &toasts{items: map[string]item{}} }

// ServiceStartup registers Peli for toasts (the service writes its own
// registry keys). A failure leaves notifications unsupported.
func (s *Service) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	s.p.(*toasts).start(ctx, options)
	return nil
}

func (t *toasts) start(ctx context.Context, options application.ServiceOptions) {
	toast := notifications.New()
	toast.OnNotificationResponse(tapped)
	if err := toast.ServiceStartup(ctx, options); err != nil {
		slog.Warn("notify: toasts unavailable", "error", err)
		return
	}
	t.mu.Lock()
	t.toast = toast
	t.mu.Unlock()
}

// tapped follows a click on a toast and brings Peli forward.
func tapped(result notifications.NotificationResult) {
	data := result.Response.UserInfo
	text := func(key string) string {
		v, _ := data[key].(string)
		return v
	}
	if result.Error != nil || text("type") == "" || text("id") == "" {
		return
	}
	profileID, _ := strconv.ParseUint(text("profile"), 10, 64)
	links.Fire(item{Profile: profileID, Reminder: Reminder{
		ContentType: text("type"), ContentID: text("id"), VideoID: text("videoId"),
	}}.link())
	if app := application.Get(); app != nil {
		for _, w := range app.Window.GetAll() {
			w.UnMinimise()
			w.Focus()
		}
	}
}

func (t *toasts) permission() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.toast == nil {
		return PermissionUnsupported
	}
	return PermissionGranted
}

// Windows asks nobody; the user turns toasts off in its Settings.
func (t *toasts) request() (string, error) { return t.permission(), nil }

func (t *toasts) pending() ([]entry, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	entries := make([]entry, 0, len(t.items))
	for ident, i := range t.items {
		entries = append(entries, entry{ident, i.At})
	}
	return entries, nil
}

func (t *toasts) apply(remove []string, add []item) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	for _, ident := range remove {
		delete(t.items, ident)
	}
	for _, i := range add {
		t.items[i.Ident] = i
	}
	t.arm()
	return nil
}

// arm sets the timer for the soonest reminder; t.mu is held. It wakes at
// least once a minute, since a timer doesn't count the time the PC sleeps.
func (t *toasts) arm() {
	if t.timer != nil {
		t.timer.Stop()
		t.timer = nil
	}
	if len(t.items) == 0 {
		return
	}
	wait := time.Minute
	for _, i := range t.items {
		wait = min(wait, time.Until(time.UnixMilli(i.At)))
	}
	t.timer = time.AfterFunc(max(wait, 0), t.show)
}

// show sends every reminder that is due.
func (t *toasts) show() {
	t.mu.Lock()
	var due []item
	now := time.Now().UnixMilli()
	for ident, i := range t.items {
		if i.At <= now {
			due = append(due, i)
			delete(t.items, ident)
		}
	}
	toast := t.toast
	t.arm()
	t.mu.Unlock()
	for _, i := range due {
		err := toast.SendNotification(notifications.NotificationOptions{
			ID: i.Ident, Title: i.Title, Body: i.Body,
			Data: map[string]any{
				"profile": strconv.FormatUint(i.Profile, 10),
				"type":    i.ContentType, "id": i.ContentID, "videoId": i.VideoID,
			},
		})
		if err != nil {
			slog.Warn("notify: toast failed", "error", err)
		}
	}
}
