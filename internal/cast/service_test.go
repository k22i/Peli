package cast

import (
	"math"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/k22i/Peli/internal/playback"
)

type reports struct {
	mu   sync.Mutex
	list []playback.Report
}

func (r *reports) add(report playback.Report) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.list = append(r.list, report)
}

func (r *reports) all() []playback.Report {
	r.mu.Lock()
	defer r.mu.Unlock()
	return slices.Clone(r.list)
}

func (r *reports) whys() []string {
	var out []string
	for _, report := range r.all() {
		if report.Why != playback.ReportPlaying {
			out = append(out, report.Why)
		}
	}
	return out
}

// fakeReceiver lets a test say what the TV does.
type fakeReceiver struct {
	mu      sync.Mutex
	onState func(State)
	stopped bool
}

func (f *fakeReceiver) Load(_ Media, onState func(State)) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.onState = onState
	return nil
}

func (f *fakeReceiver) say(status string, position float64) {
	f.mu.Lock()
	onState := f.onState
	f.mu.Unlock()
	onState(State{Status: status, Position: position, Duration: 600, Volume: 1})
}

func (f *fakeReceiver) Play() error             { return nil }
func (f *fakeReceiver) Pause() error            { return nil }
func (f *fakeReceiver) Seek(float64) error      { return nil }
func (f *fakeReceiver) SetVolume(float64) error { return nil }
func (f *fakeReceiver) SetMuted(bool) error     { return nil }
func (f *fakeReceiver) Stop() error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.stopped = true
	return nil
}

var testMedia = Media{URL: "https://cdn.example/film.mp4", Watching: &playback.Watching{ContentID: "tt1", ContentType: "movie"}}

// testService has one Chromecast at addr already found.
func testService(t *testing.T, addr string) (*Service, *reports) {
	t.Helper()
	got := &reports{}
	s := NewService(Config{Report: got.add})
	s.tick = 5 * time.Millisecond
	s.browse = func(found func(sighting), _ func(string)) (func(), error) {
		go found(castSighting("tv", "tv-1", "Living room", "Chromecast", addr))
		// A browser's stop doesn't wait for calls in flight.
		return func() {}, nil
	}
	t.Cleanup(func() { s.ServiceShutdown() })
	if err := s.Look(true); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the device", func() bool {
		return slices.ContainsFunc(s.Devices().Devices, func(d Device) bool { return d.ID == "tv-1" })
	})
	return s, got
}

func TestServiceReportsAsThePlayerDoes(t *testing.T) {
	s, got := testService(t, "127.0.0.1:1")
	s.every = 20 * time.Millisecond
	tv := &fakeReceiver{}
	s.newReceiver = func(Device, string) receiver { return tv }
	if err := s.Play("tv-1", testMedia); err != nil {
		t.Fatal(err)
	}
	tv.say(StatusLoading, 0)
	tv.say(StatusPlaying, 0)
	eventually(t, "a periodic report", func() bool {
		return slices.ContainsFunc(got.all(), func(r playback.Report) bool { return r.Why == playback.ReportPlaying })
	})
	tv.say(StatusPaused, 3)
	tv.say(StatusPlaying, 3)
	if err := s.Seek(300); err != nil {
		t.Fatal(err)
	}
	// The TV says 0 once it has ended; the report is of the whole film.
	tv.say(StatusEnded, 0)
	tv.say(StatusIdle, 0)
	if err := s.Stop(); err != nil {
		t.Fatal(err)
	}
	want := []string{playback.ReportStarted, playback.ReportPaused, playback.ReportResumed, playback.ReportSeeked, playback.ReportEnded}
	if whys := got.whys(); !slices.Equal(whys, want) {
		t.Fatalf("reports = %v, want %v", whys, want)
	}
	all := got.all()
	if end := all[len(all)-1]; end.Position != 600 {
		t.Fatalf("ended at %v", end.Position)
	}
}

func TestServiceStopReportsOnceWhereTheTVGot(t *testing.T) {
	s, got := testService(t, "127.0.0.1:1")
	tv := &fakeReceiver{}
	s.newReceiver = func(Device, string) receiver { return tv }
	if err := s.Play("tv-1", testMedia); err != nil {
		t.Fatal(err)
	}
	tv.say(StatusPlaying, 100)
	s.Stop()
	s.Stop()
	s.ServiceShutdown()
	if whys := got.whys(); !slices.Equal(whys, []string{playback.ReportStarted, playback.ReportStopped}) {
		t.Fatalf("reports = %v", whys)
	}
	if last := got.all()[1]; math.Abs(last.Position-100) > 2 {
		t.Fatalf("stopped at %v", last.Position)
	}
	if !tv.stopped || s.State().Status != StatusIdle {
		t.Fatalf("still casting: %+v", s.State())
	}
}

func TestServiceReplacesACastWhileItConnects(t *testing.T) {
	tv := newFakeTV(t)
	tv.set(func() { tv.noLaunch = true })
	s, _ := testService(t, tv.addr())
	first := make(chan error, 1)
	go func() { first <- s.Play("tv-1", testMedia) }()
	eventually(t, "the first launch", func() bool {
		_, ok := tv.find(nsReceiver, "LAUNCH")
		return ok
	})
	tv.set(func() { tv.noLaunch = false })
	second := testMedia
	second.URL = "https://cdn.example/second.mp4"
	if err := s.Play("tv-1", second); err != nil {
		t.Fatal(err)
	}
	select {
	case err := <-first:
		if err != nil {
			t.Fatalf("the replaced Play failed: %v", err)
		}
	case <-time.After(time.Second):
		t.Fatal("the first Play is still waiting")
	}
	eventually(t, "the second film", func() bool { return s.State().Status == StatusPlaying })
	sent, _ := tv.find(nsMedia, "LOAD")
	if got := sent.body["media"].(map[string]any)["contentId"]; got != second.URL {
		t.Fatalf("loaded %v", got)
	}
}

func TestServiceRefusesWhatTheTVCannotPlay(t *testing.T) {
	s, _ := testService(t, "127.0.0.1:1")
	for want, media := range map[string]Media{
		CodeTorrent: {URL: "http://127.0.0.1:1/x", Torrent: true},
		CodeFormat:  {URL: "https://cdn.example/film.mkv", AudioCodec: "truehd"},
		CodeInvalid: {URL: "magnet:?xt=urn:btih:abc"},
	} {
		if err := s.Play("tv-1", media); errorCode(err) != want {
			t.Errorf("Play = %v, want %s", err, want)
		}
	}
	if err := s.Play("gone", testMedia); errorCode(err) != CodeNotFound {
		t.Errorf("unknown device: %v", err)
	}
}
