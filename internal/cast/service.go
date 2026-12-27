package cast

import (
	"cmp"
	"context"
	"math"
	"slices"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/k22i/Peli/internal/playback"
	"github.com/k22i/Peli/internal/safego"
)

const (
	airPlayID = "airplay"
	// lookFor is how long discovery runs after the last Look(true).
	lookFor = time.Minute
	// seekJump is how far the TV's position may stray from the expected one
	// before it counts as a seek made on the TV.
	seekJump = 5.0
)

// sighting is a Chromecast found on the network; instance is its service
// name, addr its host:port.
type sighting struct {
	instance string
	device   Device
	addr     string
}

// browseFunc reports Chromecasts as they appear and go, until stop, which
// doesn't wait for calls in flight.
type browseFunc func(found func(sighting), gone func(instance string)) (stop func(), err error)

// session is one cast. Fields below done are guarded by Service.mu.
type session struct {
	receiver receiver
	media    Media
	// prev is the cast this one replaces, stopped before this one loads, so
	// its Stop can't end the new one's receiver app.
	prev *session
	once sync.Once
	done chan struct{}

	// at is when Service.state.Position was true.
	at         time.Time
	replaced   bool
	started    bool // first frame reported
	paused     bool
	lastReport time.Time
}

// end stops the session's TV, once; later calls wait for the first.
func (s *session) end() {
	s.once.Do(func() {
		if s.prev != nil {
			s.prev.end()
			s.prev = nil
		}
		close(s.done)
		_ = s.receiver.Stop()
	})
}

// Service is the bound API.
type Service struct {
	cfg Config

	// Set by NewService, replaced by tests.
	browse      browseFunc
	newReceiver func(device Device, addr string) receiver
	tick, every time.Duration
	lookFor     time.Duration
	airplay     bool

	mu         sync.Mutex
	emit       func(name string, data any)
	looking    bool
	lookGen    int
	stopBrowse func()
	lookTimer  *time.Timer
	found      map[string]sighting // by instance
	state      State
	cur, last  *session
	reports    []playback.Report

	// reportMu and emitMu keep reports and events in order.
	reportMu, emitMu sync.Mutex
}

// NewService returns a Service; nothing is looked for until Look.
func NewService(cfg Config) *Service {
	s := &Service{
		cfg:     cfg,
		browse:  browseChromecasts,
		tick:    time.Second,
		every:   playback.ReportEvery,
		lookFor: lookFor,
		airplay: newAirPlay(cfg.Version) != nil,
		found:   map[string]sighting{},
		state:   idleState(),
	}
	s.newReceiver = func(device Device, addr string) receiver {
		if device.Kind == KindAirPlay {
			return newAirPlay(cfg.Version)
		}
		return newChromecast(addr, defaultTiming)
	}
	return s
}

func idleState() State { return State{Status: StatusIdle, Volume: 1} }

// ServiceStartup has the service send its events.
func (s *Service) ServiceStartup(context.Context, application.ServiceOptions) error {
	if app := application.Get(); app != nil {
		s.mu.Lock()
		s.emit = func(name string, data any) { app.Event.Emit(name, data) }
		s.mu.Unlock()
	}
	return nil
}

// ServiceShutdown stops the TV too: what it plays may come from this app's
// server, which is about to be gone.
func (s *Service) ServiceShutdown() error {
	_ = s.Look(false)
	return s.Stop()
}

// Look starts or stops looking for devices. EventDevices follows each change.
func (s *Service) Look(on bool) error {
	s.mu.Lock()
	if !on {
		changed := s.stopLookingLocked()
		s.mu.Unlock()
		if changed {
			s.emitDevices()
		}
		return nil
	}
	if s.looking {
		s.lookTimer.Reset(s.lookFor)
		s.mu.Unlock()
		return nil
	}
	s.lookGen++
	gen := s.lookGen
	clear(s.found)
	stop, err := s.browse(func(seen sighting) { s.sighted(gen, seen) }, func(instance string) { s.gone(gen, instance) })
	if err != nil {
		s.mu.Unlock()
		return fail(CodeFailed)
	}
	s.looking, s.stopBrowse = true, stop
	s.lookTimer = time.AfterFunc(s.lookFor, func() {
		s.mu.Lock()
		changed := s.lookGen == gen && s.stopLookingLocked()
		s.mu.Unlock()
		if changed {
			s.emitDevices()
		}
	})
	s.mu.Unlock()
	s.emitDevices()
	return nil
}

// stopLookingLocked stops discovery, keeping what was found so it can still
// be played to.
func (s *Service) stopLookingLocked() bool {
	if !s.looking {
		return false
	}
	s.looking = false
	s.lookGen++
	s.lookTimer.Stop()
	s.stopBrowse()
	return true
}

// sighted and gone come from the browser's own goroutines, never from within
// browse.
func (s *Service) sighted(gen int, seen sighting) {
	s.mu.Lock()
	if s.lookGen != gen || s.found[seen.instance] == seen {
		s.mu.Unlock()
		return
	}
	s.found[seen.instance] = seen
	s.mu.Unlock()
	s.emitDevices()
}

func (s *Service) gone(gen int, instance string) {
	s.mu.Lock()
	if _, ok := s.found[instance]; s.lookGen != gen || !ok {
		s.mu.Unlock()
		return
	}
	delete(s.found, instance)
	s.mu.Unlock()
	s.emitDevices()
}

// Devices is what's been found so far.
func (s *Service) Devices() Devices {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := Devices{Looking: s.looking, Devices: make([]Device, 0, len(s.found)+1)}
	for _, seen := range s.found {
		out.Devices = append(out.Devices, seen.device)
	}
	slices.SortFunc(out.Devices, func(a, b Device) int { return cmp.Or(cmp.Compare(a.Name, b.Name), cmp.Compare(a.ID, b.ID)) })
	out.Devices = slices.CompactFunc(out.Devices, func(a, b Device) bool { return a.ID == b.ID })
	if s.airplay {
		out.Devices = slices.Insert(out.Devices, 0, airPlayDevice())
	}
	return out
}

func airPlayDevice() Device { return Device{ID: airPlayID, Kind: KindAirPlay, Name: "AirPlay"} }

func (s *Service) emitDevices() {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	devices := s.Devices()
	s.mu.Lock()
	emit := s.emit
	s.mu.Unlock()
	if emit != nil {
		emit(EventDevices, devices)
	}
}

func (s *Service) emitState() {
	s.emitMu.Lock()
	defer s.emitMu.Unlock()
	state := s.State()
	s.mu.Lock()
	emit := s.emit
	s.mu.Unlock()
	if emit != nil {
		emit(EventState, state)
	}
}

// Play casts media to the device, replacing what it plays. For AirPlay it
// shows the system's picker, and plays once one is picked.
func (s *Service) Play(deviceID string, media Media) error {
	var device Device
	var addr string
	s.mu.Lock()
	if deviceID == airPlayID && s.airplay {
		device = airPlayDevice()
	}
	for _, seen := range s.found {
		if seen.device.ID == deviceID {
			device, addr = seen.device, seen.addr
		}
	}
	s.mu.Unlock()
	if device.ID == "" {
		return fail(CodeNotFound)
	}
	if _, local := localPath(media.URL); !local && !isHTTP(media.URL) || media.StartAt < 0 || math.IsNaN(media.StartAt) || math.IsInf(media.StartAt, 0) {
		return fail(CodeInvalid)
	}
	if support := s.Supports(device.Kind, media); !support.OK {
		return fail(support.Reason)
	}
	rx := s.newReceiver(device, addr)
	if rx == nil {
		return fail(CodeUnsupported)
	}
	sess := &session{receiver: rx, media: media, done: make(chan struct{})}

	s.mu.Lock()
	prev := s.takeLocked()
	sess.prev, s.cur = prev, sess
	sess.at = time.Now()
	s.state = State{
		Status: StatusConnecting, Device: &device, Title: media.Title, Subtitle: media.Subtitle, Poster: media.Poster,
		Position: media.StartAt, Volume: 1, Watching: media.Watching,
	}
	s.mu.Unlock()
	s.flush()
	s.emitState()

	if prev != nil {
		prev.end()
	}
	s.mu.Lock()
	replaced := s.cur != sess
	s.mu.Unlock()
	if replaced {
		return nil
	}
	safego.Go("cast.tick", func() { s.run(sess) })

	err := rx.Load(media, func(state State) { s.update(sess, state) })

	s.mu.Lock()
	replaced = sess.replaced
	failed := err != nil && s.cur == sess
	if failed {
		s.state.Status, s.state.Error = StatusError, errorCode(err)
		s.cur, s.last = nil, sess
	}
	s.mu.Unlock()
	if replaced {
		return nil
	}
	if failed {
		sess.end()
		s.emitState()
	}
	return err
}

func errorCode(err error) string {
	if e, ok := err.(*Error); ok {
		return e.Code
	}
	return CodeFailed
}

// takeLocked removes the cast, queueing its final report, and returns the
// session whose TV the caller must end: it, or one still being ended.
func (s *Service) takeLocked() *session {
	sess := s.cur
	if sess == nil {
		sess, s.last = s.last, nil
		if sess != nil {
			sess.replaced = true
		}
		return sess
	}
	sess.replaced = true
	s.reportLocked(sess, playback.ReportStopped, s.positionLocked())
	sess.started = false
	s.cur, s.last = nil, nil
	return sess
}

// positionLocked is where the TV is now: what it last said, moved on by the
// time since while it plays.
func (s *Service) positionLocked() float64 {
	position := s.state.Position
	if s.state.Status == StatusPlaying && s.cur != nil {
		position += time.Since(s.cur.at).Seconds()
		if s.state.Duration > 0 {
			position = min(position, s.state.Duration)
		}
	}
	return position
}

// reportLocked queues a report, once the film has shown its first frame.
func (s *Service) reportLocked(sess *session, why string, position float64) {
	if !sess.started || sess.media.Watching == nil || s.cfg.Report == nil || s.state.Duration <= 0 {
		return
	}
	sess.lastReport = time.Now()
	s.reports = append(s.reports, playback.Report{
		Watching: *sess.media.Watching,
		Position: min(max(position, 0), s.state.Duration),
		Duration: s.state.Duration,
		Why:      why,
	})
}

// flush delivers the queued reports.
func (s *Service) flush() {
	s.reportMu.Lock()
	defer s.reportMu.Unlock()
	s.mu.Lock()
	reports := s.reports
	s.reports = nil
	s.mu.Unlock()
	for _, r := range reports {
		s.cfg.Report(r)
	}
}

// update takes what the receiver says of sess.
func (s *Service) update(sess *session, got State) {
	s.mu.Lock()
	if s.cur != sess {
		s.mu.Unlock()
		return
	}
	over := false
	switch got.Status {
	case StatusEnded, StatusError, StatusIdle:
		// The last position stands: a TV says 0 once it stops.
		position := s.positionLocked()
		why := playback.ReportStopped
		if got.Status == StatusEnded {
			position, why = s.state.Duration, playback.ReportEnded
		}
		s.reportLocked(sess, why, position)
		sess.started = false
		if got.Status == StatusIdle {
			s.state = idleState()
		} else {
			s.state.Status, s.state.Error, s.state.Position = got.Status, got.Error, position
		}
		s.cur, s.last = nil, sess
		over = true
	default:
		expected, before := s.positionLocked(), s.state.Status
		s.state.Status, s.state.Volume, s.state.Muted = got.Status, got.Volume, got.Muted
		if got.Duration > 0 {
			s.state.Duration = got.Duration
		}
		if got.Status == StatusPlaying || got.Status == StatusPaused || got.Position > 0 {
			s.state.Position = got.Position
		} else {
			s.state.Position = expected
		}
		sess.at = time.Now()
		settled := func(status string) bool { return status == StatusPlaying || status == StatusPaused }
		if settled(before) && settled(got.Status) && math.Abs(got.Position-expected) > seekJump {
			s.reportLocked(sess, playback.ReportSeeked, got.Position)
		}
		switch got.Status {
		case StatusPlaying:
			switch {
			case !sess.started && s.state.Duration > 0:
				sess.started, sess.paused = true, false
				s.reportLocked(sess, playback.ReportStarted, s.state.Position)
			case sess.paused:
				sess.paused = false
				s.reportLocked(sess, playback.ReportResumed, s.state.Position)
			}
		case StatusPaused:
			if sess.started && !sess.paused {
				sess.paused = true
				s.reportLocked(sess, playback.ReportPaused, s.state.Position)
			}
		}
	}
	s.mu.Unlock()
	s.flush()
	s.emitState()
	if over {
		// Not from here: Stop waits for this call to return.
		safego.Go("cast.end", sess.end)
	}
}

// run emits the moving position and reports it, while sess plays.
func (s *Service) run(sess *session) {
	tick := time.NewTicker(s.tick)
	defer tick.Stop()
	for {
		select {
		case <-sess.done:
			return
		case <-tick.C:
		}
		s.mu.Lock()
		if s.cur != sess {
			s.mu.Unlock()
			return
		}
		playing := s.state.Status == StatusPlaying
		if playing && time.Since(sess.lastReport) >= s.every {
			s.reportLocked(sess, playback.ReportPlaying, s.positionLocked())
		}
		s.mu.Unlock()
		if playing {
			s.flush()
			s.emitState()
		}
	}
}

// State is what the TV is doing now.
func (s *Service) State() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	state := s.state
	state.Position = s.positionLocked()
	return state
}

func (s *Service) current() (*session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur == nil {
		return nil, fail(CodeInvalid)
	}
	return s.cur, nil
}

// Resume, Pause, Seek, SetVolume and SetMuted control the TV.
func (s *Service) Resume() error {
	sess, err := s.current()
	if err != nil {
		return err
	}
	return sess.receiver.Play()
}

func (s *Service) Pause() error {
	sess, err := s.current()
	if err != nil {
		return err
	}
	return sess.receiver.Pause()
}

func (s *Service) Seek(to float64) error {
	if math.IsNaN(to) || math.IsInf(to, 0) {
		return fail(CodeInvalid)
	}
	sess, err := s.current()
	if err != nil {
		return err
	}
	s.mu.Lock()
	to = max(to, 0)
	if s.state.Duration > 0 {
		to = min(to, s.state.Duration)
	}
	s.mu.Unlock()
	if err := sess.receiver.Seek(to); err != nil {
		return err
	}
	s.mu.Lock()
	if s.cur != sess {
		s.mu.Unlock()
		return nil
	}
	s.state.Position, sess.at = to, time.Now()
	s.reportLocked(sess, playback.ReportSeeked, to)
	s.mu.Unlock()
	s.flush()
	s.emitState()
	return nil
}

func (s *Service) SetVolume(to float64) error {
	if math.IsNaN(to) {
		return fail(CodeInvalid)
	}
	sess, err := s.current()
	if err != nil {
		return err
	}
	return sess.receiver.SetVolume(min(max(to, 0), 1))
}

func (s *Service) SetMuted(on bool) error {
	sess, err := s.current()
	if err != nil {
		return err
	}
	return sess.receiver.SetMuted(on)
}

// Stop ends casting.
func (s *Service) Stop() error {
	s.mu.Lock()
	sess := s.takeLocked()
	s.state = idleState()
	s.mu.Unlock()
	s.flush()
	if sess != nil {
		sess.end()
	}
	s.emitState()
	return nil
}
