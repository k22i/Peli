// The AirPlay receiver's rules (ADR-0068), kept apart from AVFoundation so
// they are tested without a TV: airplay.m reports what AVPlayer does, and this
// file decides what that means and what to tell the player to do next.

package cast

import (
	"net/url"
	"sync"
	"sync/atomic"
	"time"
)

// airplayPlayer is one AVPlayer with its route picker. Every method returns at
// once: the work happens later, on the main thread.
type airplayPlayer interface {
	play()
	pause()
	seek(to float64)
	volume(to float64)
	muted(on bool)
	release()
}

// The kinds of airplayEvent, as in airplay.h.
const (
	airplaySample = iota // the player's state changed, or a second passed
	airplayPickerOpened
	airplayPickerClosed
	airplayEnded
	airplayNoWindow // nowhere to show the picker
)

// AVPlayerItemStatus and AVPlayerTimeControlStatus.
const (
	itemReady  = 1
	itemFailed = 2

	controlWaiting = 1
	controlPlaying = 2
)

type airplayEvent struct {
	kind int
	// external: the video is going to an AirPlay receiver.
	external      bool
	item, control int
	position      float64
	duration      float64 // 0 while unknown or live
	domain        string  // the item's error, when item is itemFailed
	code          int
}

const (
	// pickerWait is how long the system gets to show the picker.
	pickerWait = 10 * time.Second
	// routeWait is how long a TV gets to connect once the picker has closed.
	// A dismissed picker looks the same, so it is also how long a dismissal
	// takes to be noticed.
	routeWait = 8 * time.Second
)

type airplay struct {
	// open makes the player; its events arrive on sink, from any thread.
	open func(address string, sink func(airplayEvent)) (airplayPlayer, error)
	// serve gives an address the TV can fetch media from (server.go).
	serve func(Media) (address string, stop func(), err error)
	// after runs f later, unless cancelled.
	after func(time.Duration, func()) (cancel func())
	// onMain says the caller is on the thread onState may be waiting for.
	onMain func() bool

	mu     sync.Mutex // guards what follows and every session's fields
	cur    *airplaySession
	level  float64
	silent bool
}

type airplaySession struct {
	player    airplayPlayer
	stopServe func()
	onState   func(State)
	cancel    func() // the pending timer

	startAt    float64
	position   float64
	duration   float64
	routed     bool // a receiver has the video
	started    bool // it has played on the receiver at least once
	wantPaused bool
	over       bool // released; nothing more will be reported

	// Delivery runs on its own goroutine, so onState never holds up the main
	// thread. deliver is held while onState runs, which is what Stop waits on.
	queue   []State
	sending bool
	dead    atomic.Bool
	deliver sync.Mutex
}

// Load shows the system's picker and returns. External subtitle files are
// left out: AVPlayer shows only the tracks inside the video (or its HLS
// playlist), and can't add one to a link.
func (a *airplay) Load(media Media, onState func(State)) error {
	a.retire()
	a.mu.Lock()
	defer a.mu.Unlock()
	address, stop, err := a.serve(media)
	if err != nil {
		return err
	}
	if u, err := url.Parse(address); err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" {
		stop()
		return fail(CodeInvalid)
	}
	s := &airplaySession{stopServe: stop, onState: onState, startAt: max(media.StartAt, 0)}
	s.position = s.startAt
	s.player, err = a.open(address, func(e airplayEvent) { a.event(s, e) })
	if err != nil {
		stop()
		return err
	}
	s.player.volume(a.level)
	a.cur = s
	a.wait(s, pickerWait, func() { a.finish(s, State{Status: StatusError, Error: CodeFailed}) })
	return nil
}

// wait replaces the session's timer. Holds mu; f runs holding it too, unless
// the session is over or the timer was replaced.
func (a *airplay) wait(s *airplaySession, d time.Duration, f func()) {
	s.stopTimer()
	var live atomic.Bool
	live.Store(true)
	cancel := a.after(d, func() {
		a.mu.Lock()
		defer a.mu.Unlock()
		if live.Load() && !s.over {
			f()
		}
	})
	s.cancel = func() { live.Store(false); cancel() }
}

func (s *airplaySession) stopTimer() {
	if s.cancel != nil {
		s.cancel()
		s.cancel = nil
	}
}

func (a *airplay) event(s *airplaySession, e airplayEvent) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if s.over {
		return
	}
	switch e.kind {
	case airplayPickerOpened:
		if !s.routed {
			s.stopTimer()
		}
		return
	case airplayPickerClosed:
		if !s.routed {
			// AVPlayer may not take up the route until it plays, so play
			// unheard (there is no picture on this device) and see.
			s.player.muted(true)
			s.player.play()
			a.wait(s, routeWait, func() { a.finish(s, State{Status: StatusIdle}) })
		}
		return
	case airplayNoWindow:
		a.finish(s, State{Status: StatusError, Error: CodeFailed})
		return
	case airplayEnded:
		if s.routed {
			s.position = s.duration
			a.finish(s, State{Status: StatusEnded})
		}
		return
	}

	if e.duration > 0 {
		s.duration = e.duration
	}
	if e.item == itemFailed {
		a.finish(s, State{Status: StatusError, Error: airplayErrorCode(e.domain, e.code)})
		return
	}
	switch {
	case !s.routed && !e.external:
		return
	case !s.routed:
		s.routed = true
		s.stopTimer()
		if s.wantPaused {
			s.player.pause()
		}
		s.player.seek(s.startAt)
		s.player.muted(a.silent)
		if !s.wantPaused {
			s.player.play()
		}
		a.report(s, StatusLoading)
		return
	case !e.external:
		s.player.pause()
		a.finish(s, State{Status: StatusError, Error: CodeLost})
		return
	}

	s.started = s.started || e.control == controlPlaying
	// Until it plays, the player's clock isn't where it was asked to start,
	// and reporting it would lose the saved position.
	if s.started {
		s.position = max(e.position, 0)
	}
	switch {
	case e.control == controlPlaying:
		a.report(s, StatusPlaying)
	case e.control == controlWaiting && s.started:
		a.report(s, StatusBuffering)
	case e.control != controlWaiting && (s.started || s.wantPaused && e.item == itemReady):
		a.report(s, StatusPaused)
	default:
		a.report(s, StatusLoading)
	}
}

// AVFoundation's error codes for a file the receiver can't decode or open.
var airplayFormatErrors = map[int]bool{
	-11821: true, // decode failed
	-11828: true, // file format not recognized
	-11829: true, // file failed to parse
	-11833: true, // decoder not found
	-11838: true, // operation not supported for asset
	-11848: true, // incompatible asset
	-11853: true, // failed to parse
	-11855: true, // undecodable media data
	-11864: true, // format unsupported
	-11870: true, // external playback not supported for asset
}

func airplayErrorCode(domain string, code int) string {
	if domain == "AVFoundationErrorDomain" && airplayFormatErrors[code] {
		return CodeFormat
	}
	return CodeRefused
}

// report queues what the TV is doing. Holds mu.
func (a *airplay) report(s *airplaySession, status string) {
	a.send(s, State{Status: status})
}

// finish releases the session and reports how it ended. Holds mu.
func (a *airplay) finish(s *airplaySession, last State) {
	s.release()
	a.send(s, last)
}

func (s *airplaySession) release() {
	s.over = true
	s.stopTimer()
	s.player.release()
	s.stopServe()
}

func (a *airplay) send(s *airplaySession, st State) {
	st.Position, st.Duration = s.position, s.duration
	st.Volume, st.Muted = a.level, a.silent
	s.queue = append(s.queue, st)
	if !s.sending {
		s.sending = true
		go a.drain(s)
	}
}

func (a *airplay) drain(s *airplaySession) {
	for {
		a.mu.Lock()
		if len(s.queue) == 0 {
			s.sending = false
			a.mu.Unlock()
			return
		}
		st := s.queue[0]
		s.queue = s.queue[1:]
		a.mu.Unlock()

		s.deliver.Lock()
		if !s.dead.Load() {
			s.onState(st)
		}
		s.deliver.Unlock()
	}
}

// retire ends the current session without a word: after it returns, its
// onState is not called again. It must not be called from inside onState. On
// the main thread it doesn't wait for a call already running, which may
// itself be waiting for that thread.
func (a *airplay) retire() {
	a.mu.Lock()
	s := a.cur
	a.cur = nil
	if s != nil {
		s.dead.Store(true)
		if !s.over {
			s.release()
		}
	}
	a.mu.Unlock()
	if s != nil && !a.onMain() {
		s.deliver.Lock()
		defer s.deliver.Unlock()
	}
}

// Stop ends playback and gives back the audio session.
func (a *airplay) Stop() error {
	a.retire()
	return nil
}

// do runs f on the session, if one is on.
func (a *airplay) do(f func(*airplaySession)) error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cur == nil || a.cur.over {
		return fail(CodeInvalid)
	}
	f(a.cur)
	return nil
}

// Play, Pause and Seek before a receiver is picked apply once it is.
func (a *airplay) Play() error {
	return a.do(func(s *airplaySession) {
		s.wantPaused = false
		if s.routed {
			s.player.play()
		}
	})
}

func (a *airplay) Pause() error {
	return a.do(func(s *airplaySession) {
		s.wantPaused = true
		if s.routed {
			s.player.pause()
		}
	})
}

func (a *airplay) Seek(to float64) error {
	return a.do(func(s *airplaySession) {
		to = max(to, 0)
		if s.duration > 0 {
			to = min(to, s.duration)
		}
		s.startAt, s.position = to, to
		if s.routed {
			s.player.seek(to)
		}
	})
}

func (a *airplay) SetVolume(to float64) error {
	return a.do(func(s *airplaySession) {
		a.level = min(max(to, 0), 1)
		s.player.volume(a.level)
	})
}

func (a *airplay) SetMuted(on bool) error {
	return a.do(func(s *airplaySession) {
		a.silent = on
		// Before the route the player is silent on purpose.
		if s.routed {
			s.player.muted(on)
		}
	})
}
