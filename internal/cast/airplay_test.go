package cast

import (
	"slices"
	"testing"
	"time"
)

type fakeAirPlayer struct{ calls []string }

func (f *fakeAirPlayer) play()          { f.calls = append(f.calls, "play") }
func (f *fakeAirPlayer) pause()         { f.calls = append(f.calls, "pause") }
func (f *fakeAirPlayer) seek(float64)   { f.calls = append(f.calls, "seek") }
func (f *fakeAirPlayer) volume(float64) {}
func (f *fakeAirPlayer) release()       { f.calls = append(f.calls, "release") }
func (f *fakeAirPlayer) muted(on bool) {
	if on {
		f.calls = append(f.calls, "mute")
	}
}

type airplayRig struct {
	a      *airplay
	player *fakeAirPlayer
	event  func(airplayEvent)
	timer  func()
	states chan State
}

func newAirPlayRig(t *testing.T, startAt float64) *airplayRig {
	t.Helper()
	r := &airplayRig{player: &fakeAirPlayer{}, states: make(chan State, 32)}
	r.a = &airplay{
		open: func(_ string, sink func(airplayEvent)) (airplayPlayer, error) {
			r.event = sink
			return r.player, nil
		},
		serve: func(m Media) (string, func(), error) { return m.URL, func() {}, nil },
		after: func(_ time.Duration, f func()) func() {
			r.timer = f
			return func() {}
		},
		onMain: func() bool { return false },
		level:  1,
	}
	if err := r.a.Load(Media{URL: "http://tv.test/a.mp4", StartAt: startAt}, func(s State) { r.states <- s }); err != nil {
		t.Fatal(err)
	}
	return r
}

func (r *airplayRig) next(t *testing.T) State {
	t.Helper()
	select {
	case s := <-r.states:
		return s
	case <-time.After(5 * time.Second):
		t.Fatal("no state")
		return State{}
	}
}

func TestAirPlayDismissedPickerGoesIdle(t *testing.T) {
	r := newAirPlayRig(t, 600)
	r.event(airplayEvent{kind: airplayPickerOpened})
	r.event(airplayEvent{kind: airplayPickerClosed})
	// The unheard probe playing locally is not casting.
	r.event(airplayEvent{control: controlPlaying, position: 1})
	r.timer()
	if s := r.next(t); s.Status != StatusIdle {
		t.Errorf("status %q, want idle", s.Status)
	}
	if !slices.Contains(r.player.calls, "release") {
		t.Error("the player was not released")
	}
}

func TestAirPlayKeepsTheStartPositionUntilItPlaysAndReportsALostRoute(t *testing.T) {
	r := newAirPlayRig(t, 600)
	r.event(airplayEvent{kind: airplayPickerOpened})
	r.event(airplayEvent{external: true})
	if s := r.next(t); s.Status != StatusLoading || s.Position != 600 {
		t.Errorf("on the route: %q at %v, want loading at 600", s.Status, s.Position)
	}
	r.event(airplayEvent{external: true, control: controlWaiting, position: 0})
	if s := r.next(t); s.Status != StatusLoading || s.Position != 600 {
		t.Errorf("before playing: %q at %v, want loading at 600", s.Status, s.Position)
	}
	r.event(airplayEvent{external: true, control: controlPlaying, position: 601, duration: 3600})
	if s := r.next(t); s.Status != StatusPlaying || s.Position != 601 || s.Duration != 3600 {
		t.Errorf("playing: %+v", s)
	}
	r.event(airplayEvent{external: true, control: controlWaiting, position: 602})
	if s := r.next(t); s.Status != StatusBuffering {
		t.Errorf("status %q, want buffering", s.Status)
	}
	r.player.calls = nil
	r.event(airplayEvent{position: 0})
	if s := r.next(t); s.Status != StatusError || s.Error != CodeLost || s.Position != 602 {
		t.Errorf("route gone: %+v, want lost at 602", s)
	}
	if !slices.Equal(r.player.calls, []string{"pause", "release"}) {
		t.Errorf("calls %v, want pause then release", r.player.calls)
	}
}

func TestAirPlayPausedBeforeTheRouteDoesNotStart(t *testing.T) {
	r := newAirPlayRig(t, 0)
	if err := r.a.Pause(); err != nil {
		t.Fatal(err)
	}
	r.event(airplayEvent{external: true})
	r.next(t)
	r.event(airplayEvent{external: true, item: itemReady})
	if s := r.next(t); s.Status != StatusPaused {
		t.Errorf("status %q, want paused", s.Status)
	}
	if slices.Contains(r.player.calls, "play") {
		t.Errorf("calls %v: it played", r.player.calls)
	}
}

func TestAirPlayFailureCodes(t *testing.T) {
	for _, c := range []struct {
		domain string
		code   int
		want   string
	}{
		{"AVFoundationErrorDomain", -11828, CodeFormat},
		{"AVFoundationErrorDomain", -11850, CodeRefused},
		{"NSURLErrorDomain", -1100, CodeRefused},
	} {
		r := newAirPlayRig(t, 0)
		r.event(airplayEvent{item: itemFailed, domain: c.domain, code: c.code})
		if s := r.next(t); s.Status != StatusError || s.Error != c.want {
			t.Errorf("%s %d: %q %q, want %q", c.domain, c.code, s.Status, s.Error, c.want)
		}
	}
}

func TestAirPlayIsSilentAfterStop(t *testing.T) {
	r := newAirPlayRig(t, 0)
	r.event(airplayEvent{external: true})
	r.next(t)
	if err := r.a.Stop(); err != nil {
		t.Fatal(err)
	}
	r.event(airplayEvent{external: true, control: controlPlaying})
	r.timer()
	select {
	case s := <-r.states:
		t.Errorf("state after Stop: %+v", s)
	case <-time.After(50 * time.Millisecond):
	}
	if err := r.a.Play(); err == nil {
		t.Error("Play after Stop succeeded")
	}
}
