// Package cast plays a film or an episode on a TV (ADR-0068): a Chromecast on
// the local network, found over mDNS and spoken to with the Cast protocol, or
// an AirPlay receiver, through AVPlayer and the system's own picker. The TV
// fetches the video itself, from the stream's link or through a small server
// Peli runs on the local network for files and links that need headers.
//
// Peli doesn't convert video, so Supports says beforehand what a receiver can
// play. How far the TV got is reported like the player's own playback, so
// progress, the watched mark and trackers follow.
package cast

import (
	"encoding/json"
	"errors"

	"github.com/wailsapp/wails/v3/pkg/application"

	"github.com/k22i/Peli/internal/playback"
)

// Events. Each carries the whole of what it names.
const (
	EventDevices = "cast:devices" // Devices
	EventState   = "cast:state"   // State
)

func init() {
	application.RegisterEvent[Devices](EventDevices)
	application.RegisterEvent[State](EventState)
}

// Kinds of Device.
const (
	KindChromecast = "chromecast"
	KindAirPlay    = "airplay"
)

// Device is a TV. AirPlay has one Device, the system picker's: ID "airplay".
type Device struct {
	ID    string `json:"id"`
	Kind  string `json:"kind"`
	Name  string `json:"name"`
	Model string `json:"model"`
}

// Devices is what's been found while looking.
type Devices struct {
	Looking bool     `json:"looking"`
	Devices []Device `json:"devices"`
}

// Statuses of a State.
const (
	StatusIdle       = "idle" // not casting
	StatusConnecting = "connecting"
	StatusLoading    = "loading"
	StatusPlaying    = "playing"
	StatusPaused     = "paused"
	StatusBuffering  = "buffering"
	StatusEnded      = "ended"
	StatusError      = "error"
)

// Codes: State.Error, Support.Reason and MarshalError.
const (
	CodeUnreachable = "unreachable" // the TV doesn't answer
	CodeFormat      = "format"      // it can't play this container or codec
	CodeRefused     = "refused"     // it answered the load with an error
	CodeLost        = "lost"        // the connection dropped
	CodeNotFound    = "not_found"   // no such device any more
	CodeTorrent     = "torrent"     // torrent streams don't cast
	CodeUnsupported = "unsupported" // not on this platform
	CodeInvalid     = "invalid"
	CodeFailed      = "failed"
)

// State is what the TV is doing. Times are in seconds.
type State struct {
	Status   string  `json:"status"`
	Device   *Device `json:"device"`
	Title    string  `json:"title"`
	Subtitle string  `json:"subtitle"`
	Poster   string  `json:"poster"`
	Position float64 `json:"position"`
	Duration float64 `json:"duration"`
	// Volume is 0 to 1.
	Volume float64 `json:"volume"`
	Muted  bool    `json:"muted"`
	// Error is a code, with StatusError.
	Error string `json:"error"`
	// Watching is what plays, for going back to it in the player.
	Watching *playback.Watching `json:"watching"`
}

// Subtitle is a text track the TV can show: a WebVTT or SubRip address, or a
// downloaded file's path. Peli serves it to the TV as WebVTT.
type Subtitle struct {
	URL      string `json:"url"`
	Language string `json:"language"`
	Label    string `json:"label"`
	// On shows it from the start; one at most.
	On bool `json:"on"`
}

// Media is what to play.
type Media struct {
	// URL is a resolved http(s) link, or a downloaded file's file:// address.
	URL         string            `json:"url"`
	Headers     map[string]string `json:"headers"`
	UserAgent   string            `json:"userAgent"`
	ContentType string            `json:"contentType"`
	// Filename, VideoCodec and AudioCodec are what the player knows of the
	// file ("hevc", "eac3"), "" for unknown; Supports reads them.
	Filename   string `json:"filename"`
	VideoCodec string `json:"videoCodec"`
	AudioCodec string `json:"audioCodec"`
	// Torrent: the stream is a torrent's.
	Torrent   bool               `json:"torrent"`
	Title     string             `json:"title"`
	Subtitle  string             `json:"subtitle"`
	Poster    string             `json:"poster"`
	StartAt   float64            `json:"startAt"`
	Subtitles []Subtitle         `json:"subtitles"`
	Watching  *playback.Watching `json:"watching"`
}

// Support says whether a kind of device can play a Media.
type Support struct {
	OK bool `json:"ok"`
	// Reason is a code when it can't; Sure is false when the codecs aren't
	// known, so it may still fail.
	Reason string `json:"reason"`
	Sure   bool   `json:"sure"`
}

// Error is a refusal or a failure with a code. Its text never holds a URL.
type Error struct{ Code string }

func (e *Error) Error() string { return "cast: " + e.Code }

func fail(code string) error { return &Error{Code: code} }

// MarshalError gives the frontend a code for each error.
func MarshalError(err error) []byte {
	code := CodeFailed
	var e *Error
	if errors.As(err, &e) {
		code = e.Code
	}
	data, _ := json.Marshal(map[string]string{"code": code, "message": "cast: " + code})
	return data
}

// receiver is one connection to a TV: Chromecast's (chromecast.go) or
// AirPlay's (airplay_*.go). Methods return once the command is sent; what
// comes of it arrives through the onState given to Load, which may be called
// from any goroutine, with the receiver's own fields of State filled in
// (Status, Position, Duration, Volume, Muted, Error).
type receiver interface {
	Load(media Media, onState func(State)) error
	Play() error
	Pause() error
	Seek(to float64) error
	SetVolume(to float64) error
	SetMuted(on bool) error
	// Stop ends playback on the TV and closes the connection. No onState
	// comes after it returns.
	Stop() error
}

// Config is what the service is built from.
type Config struct {
	Version string
	// Report takes how far the TV got, as the player's own reports go
	// (playback.Report); nil for nowhere.
	Report func(playback.Report)
}
