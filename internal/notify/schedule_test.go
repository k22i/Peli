package notify

import (
	"errors"
	"fmt"
	"maps"
	"slices"
	"testing"
	"time"
)

// fake keeps reminders as the system would.
type fake struct {
	granted string
	items   map[string]int64
}

func (f *fake) permission() string       { return f.granted }
func (f *fake) request() (string, error) { return f.granted, nil }

func (f *fake) pending() ([]entry, error) {
	var entries []entry
	for ident, at := range f.items {
		entries = append(entries, entry{ident, at})
	}
	return entries, nil
}

func (f *fake) apply(remove []string, add []item) error {
	for _, ident := range remove {
		delete(f.items, ident)
	}
	for _, i := range add {
		f.items[i.Ident] = i.At
	}
	return nil
}

const now = 1_000_000

func service(f *fake) *Service {
	return &Service{p: f, now: func() time.Time { return time.UnixMilli(now) }}
}

func reminder(id string, at int64) Reminder {
	return Reminder{ID: id, Title: "Show", ContentType: "series", ContentID: "tt1", At: at}
}

func schedule(t *testing.T, s *Service, profile uint64, reminders ...Reminder) {
	t.Helper()
	if err := s.Schedule(profile, reminders); err != nil {
		t.Fatal(err)
	}
}

func idents(f *fake) []string { return slices.Sorted(maps.Keys(f.items)) }

func want(t *testing.T, f *fake, ids ...string) {
	t.Helper()
	if got := idents(f); !slices.Equal(got, ids) {
		t.Fatalf("pending = %v, want %v", got, ids)
	}
}

func TestScheduleReplacesOnlyThatProfile(t *testing.T) {
	f := &fake{granted: PermissionGranted, items: map[string]int64{}}
	s := service(f)
	schedule(t, s, 1, reminder("a", now+1), reminder("b", now+2))
	// 11 must not be taken for 1.
	schedule(t, s, 11, reminder("c", now+3))
	schedule(t, s, 1, reminder("d", now+4))
	want(t, f, "episode:11:c", "episode:1:d")
	schedule(t, s, 1)
	want(t, f, "episode:11:c")
}

func TestSchedulePastDropped(t *testing.T) {
	f := &fake{granted: PermissionGranted, items: map[string]int64{}}
	s := service(f)
	schedule(t, s, 1, reminder("moved", now+5))
	// An air date moved into the past takes the old reminder with it.
	schedule(t, s, 1, reminder("moved", now-1), reminder("now", now), reminder("next", now+1))
	want(t, f, "episode:1:next")
}

func TestScheduleSoonestWinOverAllProfiles(t *testing.T) {
	f := &fake{granted: PermissionGranted, items: map[string]int64{}}
	s := service(f)
	var first []Reminder
	for n := range MaxReminders {
		first = append(first, reminder(fmt.Sprintf("%02d", n), now+100+int64(n)))
	}
	schedule(t, s, 1, first...)
	// One sooner and one later than everything pending.
	schedule(t, s, 2, reminder("soon", now+1), reminder("late", now+10_000))
	if len(f.items) != MaxReminders {
		t.Fatalf("%d pending, want %d", len(f.items), MaxReminders)
	}
	if _, ok := f.items["episode:2:soon"]; !ok {
		t.Error("the soonest reminder lost its place")
	}
	for _, gone := range []string{"episode:2:late", fmt.Sprintf("episode:1:%02d", MaxReminders-1)} {
		if _, ok := f.items[gone]; ok {
			t.Errorf("%s should not be pending", gone)
		}
	}
}

func TestScheduleRefusals(t *testing.T) {
	code := func(err error) string {
		var e *Error
		if errors.As(err, &e) {
			return e.Code
		}
		return ""
	}
	f := &fake{granted: PermissionDenied, items: map[string]int64{"episode:1:a": now + 1}}
	s := service(f)
	if got := code(s.Schedule(1, []Reminder{reminder("b", now+1)})); got != CodeDenied {
		t.Errorf("denied: code %q", got)
	}
	// Turning reminders off still works with permission taken away.
	schedule(t, s, 1)
	want(t, f)
	f.granted = PermissionGranted
	if got := code(s.Schedule(1, []Reminder{reminder("", now+1)})); got != CodeInvalid {
		t.Errorf("no id: code %q", got)
	}
}

func TestRemovedProfilesRemindersAreDropped(t *testing.T) {
	f := &fake{granted: PermissionGranted, items: map[string]int64{}}
	s := service(f)
	schedule(t, s, 1, reminder("a", now+1))
	schedule(t, s, 2, reminder("b", now+2))
	schedule(t, s, 12, reminder("c", now+3))

	// A list that can't be read removes nothing.
	UseProfiles(s, func() ([]uint64, error) { return nil, errors.New("closed") })
	DropRemoved(s)
	want(t, f, "episode:12:c", "episode:1:a", "episode:2:b")

	// Signing out leaves the guest, 1.
	UseProfiles(s, func() ([]uint64, error) { return []uint64{1}, nil })
	DropRemoved(s)
	want(t, f, "episode:1:a")

	// A late list for a removed profile doesn't bring it back, and a
	// Schedule clears leftovers too.
	f.items["episode:12:c"] = now + 3
	schedule(t, s, 2, reminder("b", now+2))
	want(t, f, "episode:1:a")
}

// A test binary has no bundle identifier, as wails3 dev's bare binary has
// none: UNUserNotificationCenter would throw there.
func TestUnbundledBinaryIsUnsupported(t *testing.T) {
	s := NewService()
	if got := s.Permission(); got != PermissionUnsupported {
		t.Fatalf("Permission() = %q", got)
	}
	if got, err := s.Request(); got != PermissionUnsupported || err != nil {
		t.Fatalf("Request() = %q, %v", got, err)
	}
	var e *Error
	if err := s.Schedule(1, nil); !errors.As(err, &e) || e.Code != CodeUnsupported {
		t.Fatalf("Schedule() = %v", err)
	}
}
