package party

import (
	"encoding/json"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/k22i/Peli/internal/backend"
	"github.com/k22i/Peli/internal/secrets"
)

type fakeKeychain struct {
	mu    sync.Mutex
	items map[string]string
}

func (k *fakeKeychain) Get(key string) (string, error) {
	k.mu.Lock()
	defer k.mu.Unlock()
	v, ok := k.items[key]
	if !ok {
		return "", secrets.ErrNotFound
	}
	return v, nil
}

func (k *fakeKeychain) Set(key, value string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.items[key] = value
	return nil
}

func (k *fakeKeychain) Delete(key string) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	delete(k.items, key)
	return nil
}

// lastRig is a rig signed in to an account, remembering into k.
func lastRig(t *testing.T, host bool) (*rig, *fakeKeychain) {
	t.Helper()
	r := newRig(t, host)
	r.me.Account = "account-1"
	k := &fakeKeychain{items: map[string]string{}}
	UseKeychain(r.s, k)
	return r, k
}

func (r *rig) join(t *testing.T) {
	t.Helper()
	if err := r.s.Join("abc def"); err != nil {
		t.Fatal(err)
	}
}

// relaunch is Peli started again on the same keychain.
func (r *rig) relaunch(k *fakeKeychain) *Service {
	s := NewService(r.api, r.s.who)
	s.now = r.time
	s.checkedAt = r.time().Add(24 * time.Hour)
	UseKeychain(s, k)
	return s
}

func TestQuitOrCrashOffersGoingBack(t *testing.T) {
	for _, quit := range []bool{true, false} {
		r, k := lastRig(t, false)
		r.join(t)
		if got := r.s.LastParty(); got != nil {
			t.Fatalf("offered the party this device is in: %+v", got)
		}
		if quit {
			r.advance(time.Hour)
			if err := r.s.ServiceShutdown(); err != nil {
				t.Fatal(err)
			}
			if !r.api.called("leave") {
				t.Fatal("quitting with others there didn't give up the seat")
			}
		} else {
			r.s.last.flush()
		}
		got := r.relaunch(k).LastParty()
		if got == nil || got.Code != "ABCDEF" || got.Title == "" {
			t.Fatalf("quit=%v: LastParty = %+v", quit, got)
		}
		if quit && got.At != r.time().UnixMilli() {
			t.Fatalf("At = %d, want when it quit", got.At)
		}
	}
}

func TestQuitAloneKeepsTheSeat(t *testing.T) {
	r, k := lastRig(t, true)
	r.api.answer.Members = r.api.answer.Members[:1]
	r.join(t)
	if err := r.s.ServiceShutdown(); err != nil {
		t.Fatal(err)
	}
	if r.api.called("leave") {
		t.Fatal("left a party with nobody else in it")
	}
	if r.relaunch(k).LastParty() == nil {
		t.Fatal("not offered")
	}
}

func TestEveryWayOutForgets(t *testing.T) {
	refused := func(code string) backend.PartySnapshot { return backend.PartySnapshot{Error: code} }
	for name, out := range map[string]struct {
		host bool
		do   func(t *testing.T, r *rig)
	}{
		"leave": {do: func(t *testing.T, r *rig) { r.s.Leave() }},
		"end": {host: true, do: func(t *testing.T, r *rig) {
			if err := r.s.End(); err != nil {
				t.Fatal(err)
			}
		}},
		"ended broadcast": {do: func(t *testing.T, r *rig) {
			r.connect(t).handler.Broadcast("ended", []byte(`{}`))
		}},
		"removed": {do: func(t *testing.T, r *rig) {
			r.connect(t).handler.Broadcast("member_left", []byte(`{"member_id":"me","reason":"removed"}`))
		}},
		"heartbeat says ended": {do: func(t *testing.T, r *rig) {
			r.s.locked(r.s.cur, func() { r.s.applySnapshot(r.s.cur, refused(backend.PartyEnded)) })
		}},
		"seat gone and party not found": {do: func(t *testing.T, r *rig) {
			r.api.mu.Lock()
			r.api.answer = refused(backend.PartyNotFound)
			r.api.mu.Unlock()
			r.s.locked(r.s.cur, func() { r.s.applySnapshot(r.s.cur, refused(backend.PartyNotMember)) })
			eventually(t, "out of the party", func() bool { return r.s.State().Party == nil })
		}},
		"going back to one that's gone": {do: func(t *testing.T, r *rig) {
			r.s.last.flush()
			// As after a crash: the memory is there, the session isn't.
			r.s.mu.Lock()
			r.s.stop(r.s.cur)
			r.s.mu.Unlock()
			r.api.mu.Lock()
			r.api.answer = refused(backend.PartyNotFound)
			r.api.mu.Unlock()
			if r.s.Join("ABCDEF") == nil {
				t.Fatal("joined a party that isn't there")
			}
		}},
		"said no": {do: func(t *testing.T, r *rig) {
			r.s.mu.Lock()
			r.s.stop(r.s.cur)
			r.s.mu.Unlock()
			r.s.ForgetLastParty()
		}},
	} {
		t.Run(name, func(t *testing.T) {
			r, k := lastRig(t, out.host)
			r.join(t)
			out.do(t, r)
			// As before a quit: what is queued is written.
			r.s.last.flush()
			if got := r.relaunch(k).LastParty(); got != nil {
				t.Fatalf("still offered: %+v", got)
			}
			if _, err := k.Get(lastKey); err == nil {
				t.Fatal("the code is still in the keychain")
			}
		})
	}
}

func TestWrongCodeKeepsTheLastParty(t *testing.T) {
	r, k := lastRig(t, false)
	r.join(t)
	r.s.mu.Lock()
	r.s.stop(r.s.cur)
	r.s.mu.Unlock()
	r.api.mu.Lock()
	r.api.answer = backend.PartySnapshot{Error: backend.PartyNotFound}
	r.api.mu.Unlock()
	_ = r.s.Join("ZZZZZZ")
	r.s.last.flush()
	if r.relaunch(k).LastParty() == nil {
		t.Fatal("a mistyped code forgot the party")
	}
}

func TestLastPartyOnlyForWhoJoined(t *testing.T) {
	for name, change := range map[string]func(*Me){
		"another account": func(me *Me) { me.Account = "account-2" },
		"another profile": func(me *Me) { me.ProfileID = 2 },
		"kids":            func(me *Me) { me.Kids = true },
		"signed out":      func(me *Me) { me.Linked = false },
	} {
		t.Run(name, func(t *testing.T) {
			r, k := lastRig(t, false)
			r.join(t)
			r.s.last.flush()
			was := r.me
			r.nowMu.Lock()
			change(&r.me)
			r.nowMu.Unlock()
			again := r.relaunch(k)
			if got := again.LastParty(); got != nil {
				t.Fatalf("offered: %+v", got)
			}
			// It waits for them to come back.
			r.nowMu.Lock()
			r.me = was
			r.nowMu.Unlock()
			if again.LastParty() == nil {
				t.Fatal("lost for the one who joined")
			}
		})
	}
}

func TestLastPartyExpires(t *testing.T) {
	r, k := lastRig(t, false)
	r.join(t)
	r.s.last.flush()
	r.advance(8 * time.Hour)
	if r.relaunch(k).LastParty() == nil {
		t.Fatal("gone before 8 h")
	}
	r.advance(time.Second)
	if got := r.relaunch(k).LastParty(); got != nil {
		t.Fatalf("offered after 8 h: %+v", got)
	}
}

func TestMediaChangeRefreshesLastParty(t *testing.T) {
	r, k := lastRig(t, false)
	r.join(t)
	r.advance(time.Minute)
	next := episode
	next.Title = strings.Repeat("é", 3*lastTitleMax)
	next.Episode = new(int)
	data, err := json.Marshal(map[string]any{"media": next.wire()})
	if err != nil {
		t.Fatal(err)
	}
	r.connect(t).handler.Broadcast("media", data)
	r.s.last.flush()
	item, ok := readSaved(k)
	if !ok || item.At != r.time().UnixMilli() || len([]rune(item.Title)) != lastTitleMax {
		t.Fatalf("saved = %v, at %d, title %d runes", ok, item.At, len([]rune(item.Title)))
	}
}

func TestParseCode(t *testing.T) {
	if code, ok := ParseCode("abc-234"); !ok || code != "ABC234" {
		t.Fatalf("ParseCode = %q, %v", code, ok)
	}
	// What typing forgives, a link doesn't.
	if _, ok := ParseCode("ABC234!"); ok {
		t.Fatal("took a code with something else in it")
	}
}
