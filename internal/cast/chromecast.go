package cast

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"net"
	"sync"
	"time"

	"github.com/k22i/Peli/internal/safego"
)

// The Chromecast receiver (ADR-0068): one TLS connection to the TV, speaking
// Cast v2 to its platform ("receiver-0") and to Google's default media
// receiver, which plays the address it is given.

const (
	mediaReceiverApp = "CC1AD845"
	senderID         = "sender-0"
	platformID       = "receiver-0"
)

// castTiming is how long things may take.
type castTiming struct {
	ping  time.Duration // between PINGs
	dead  time.Duration // silence that ends a connection
	reply time.Duration // to connect, or for the receiver app to start
	load  time.Duration // for the TV to answer LOAD
}

var defaultTiming = castTiming{ping: 5 * time.Second, dead: 15 * time.Second, reply: 15 * time.Second, load: time.Minute}

type castLink struct {
	conn net.Conn
	wmu  sync.Mutex
	down chan struct{} // closed once reading stops
}

func (l *castLink) send(destination, namespace string, payload map[string]any) error {
	data, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	l.wmu.Lock()
	defer l.wmu.Unlock()
	_ = l.conn.SetWriteDeadline(time.Now().Add(5 * time.Second))
	_, err = l.conn.Write(encodeFrame(castMessage{source: senderID, destination: destination, namespace: namespace, payload: string(data)}))
	if err != nil {
		// The reader notices and reconnects.
		_ = l.conn.Close()
	}
	return err
}

// appStatus is what a RECEIVER_STATUS says of our app.
type appStatus struct {
	session, transport string
}

type chromecast struct {
	addr   string // host:port
	timing castTiming
	ctx    context.Context
	cancel context.CancelFunc

	// cbMu orders onState calls; closed under it, none follows Stop.
	cbMu    sync.Mutex
	onState func(State)

	mu      sync.Mutex
	link    *castLink
	closed  bool
	done    bool // the session is over; nothing more is reported
	loaded  bool // LOAD was sent
	foreign bool // the app is no longer ours to stop
	app     appStatus
	media   int // mediaSessionId
	// reconnecting: the one try to get a dropped session back is running.
	reconnecting bool
	request      int
	loadReq      int
	resyncReq    int
	loadBy       time.Time
	state        State
	stopServe    func()
	// apps carries RECEIVER_STATUS to Load or a reconnect waiting for it;
	// refused, a LAUNCH_ERROR.
	apps    chan appStatus
	refused chan struct{}
}

func newChromecast(addr string, timing castTiming) *chromecast {
	ctx, cancel := context.WithCancel(context.Background())
	return &chromecast{
		addr: addr, timing: timing, ctx: ctx, cancel: cancel,
		state:   State{Status: StatusConnecting, Volume: 1},
		apps:    make(chan appStatus, 8),
		refused: make(chan struct{}, 1),
	}
}

// open dials the TV and starts reading from it.
func (c *chromecast) open() (*castLink, error) {
	dialer := tls.Dialer{
		NetDialer: &net.Dialer{Timeout: min(c.timing.reply, 5*time.Second)},
		// A Chromecast's certificate is signed by itself, for no host name:
		// there is nothing to verify it against. Official senders authenticate
		// the device over a Google-signed challenge; what Peli sends over this
		// link is a video's address, to a device on the user's own network.
		Config: &tls.Config{InsecureSkipVerify: true},
	}
	ctx, cancel := context.WithTimeout(c.ctx, c.timing.reply)
	defer cancel()
	conn, err := dialer.DialContext(ctx, "tcp", c.addr)
	if err != nil {
		return nil, fail(CodeUnreachable)
	}
	link := &castLink{conn: conn, down: make(chan struct{})}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		conn.Close()
		return nil, fail(CodeFailed)
	}
	c.link = link
	c.mu.Unlock()
	if err := link.send(platformID, nsConnection, map[string]any{"type": "CONNECT"}); err != nil {
		conn.Close()
		return nil, fail(CodeUnreachable)
	}
	safego.Go("cast.chromecast.read", func() { c.read(link) })
	safego.Go("cast.chromecast.heartbeat", func() { c.heartbeat(link) })
	return link, nil
}

func (c *chromecast) read(link *castLink) {
	for {
		_ = link.conn.SetReadDeadline(time.Now().Add(c.timing.dead))
		m, err := readFrame(link.conn)
		if err != nil {
			break
		}
		c.handle(link, m)
	}
	link.conn.Close()
	close(link.down)
	c.lost(link)
}

// heartbeat PINGs the TV, asks where a playing film is (the TV only says so
// when something changes), and gives up on a LOAD that gets no answer.
func (c *chromecast) heartbeat(link *castLink) {
	tick := time.NewTicker(c.timing.ping)
	defer tick.Stop()
	for {
		select {
		case <-link.down:
			return
		case <-tick.C:
		}
		if link.send(platformID, nsHeartbeat, map[string]any{"type": "PING"}) != nil {
			return
		}
		c.mu.Lock()
		ask, transport, media := 0, c.app.transport, c.media
		late := c.loaded && !c.done && media == 0 && time.Now().After(c.loadBy)
		if media != 0 && !c.done && c.state.Status == StatusPlaying {
			c.request++
			ask = c.request
		}
		c.mu.Unlock()
		if late {
			c.finish(StatusError, CodeFailed)
		}
		if ask != 0 {
			_ = link.send(transport, nsMedia, map[string]any{"type": "GET_STATUS", "requestId": ask, "mediaSessionId": media})
		}
	}
}

// waitApp waits for a RECEIVER_STATUS that match accepts.
func (c *chromecast) waitApp(link *castLink, match func(appStatus) bool) (appStatus, error) {
	timeout := time.NewTimer(c.timing.reply)
	defer timeout.Stop()
	for {
		select {
		case app := <-c.apps:
			if match(app) {
				return app, nil
			}
		case <-c.refused:
			return appStatus{}, fail(CodeRefused)
		case <-link.down:
			return appStatus{}, fail(CodeLost)
		case <-c.ctx.Done():
			return appStatus{}, fail(CodeFailed)
		case <-timeout.C:
			return appStatus{}, fail(CodeUnreachable)
		}
	}
}

// Load connects, starts the default media receiver and sends it the film.
func (c *chromecast) Load(media Media, onState func(State)) error {
	c.cbMu.Lock()
	c.onState = onState
	c.cbMu.Unlock()

	host, _, err := net.SplitHostPort(c.addr)
	if err != nil {
		return fail(CodeNotFound)
	}
	address, subtitles, stopServe, err := serve(media, host)
	if err != nil {
		return err
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		stopServe()
		return fail(CodeFailed)
	}
	c.stopServe = stopServe
	c.state.Position = media.StartAt
	c.mu.Unlock()

	link, err := c.open()
	if err != nil {
		return err
	}
	if err := link.send(platformID, nsReceiver, map[string]any{"type": "LAUNCH", "appId": mediaReceiverApp, "requestId": c.nextRequest()}); err != nil {
		return fail(CodeLost)
	}
	app, err := c.waitApp(link, func(a appStatus) bool { return a.transport != "" })
	if err != nil {
		return err
	}

	if err := c.sendLoad(link, app, media, address, subtitles); err != nil {
		return err
	}
	c.emit()
	return nil
}

// sendLoad holds c.mu while it writes, so a Stop can't slip in between and
// leave the film starting.
func (c *chromecast) sendLoad(link *castLink, app appStatus, media Media, address string, subtitles []servedSubtitle) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.closed {
		return fail(CodeFailed)
	}
	c.app = app
	if err := link.send(app.transport, nsConnection, map[string]any{"type": "CONNECT"}); err != nil {
		return fail(CodeLost)
	}
	c.request++
	c.loadReq, c.loaded, c.loadBy = c.request, true, time.Now().Add(c.timing.load)
	c.state.Status = StatusLoading
	if err := link.send(app.transport, nsMedia, loadMessage(c.loadReq, app.session, media, address, subtitles)); err != nil {
		return fail(CodeLost)
	}
	return nil
}

func loadMessage(request int, session string, media Media, address string, subtitles []servedSubtitle) map[string]any {
	metadata := map[string]any{"metadataType": 0, "title": media.Title, "subtitle": media.Subtitle}
	if media.Poster != "" && isHTTP(media.Poster) {
		metadata["images"] = []map[string]any{{"url": media.Poster}}
	}
	info := map[string]any{
		"contentId":   address,
		"contentType": contentTypeOf(media),
		"streamType":  "BUFFERED",
		"metadata":    metadata,
	}
	active := []int{}
	if len(subtitles) > 0 {
		tracks := make([]map[string]any, len(subtitles))
		for i, sub := range subtitles {
			name := sub.Label
			if name == "" {
				name = sub.Language
			}
			tracks[i] = map[string]any{
				"trackId": i + 1, "type": "TEXT", "subtype": "SUBTITLES",
				"trackContentId": sub.URL, "trackContentType": "text/vtt",
				"language": sub.Language, "name": name,
			}
			if sub.On && len(active) == 0 {
				active = append(active, i+1)
			}
		}
		info["tracks"] = tracks
	}
	return map[string]any{
		"type": "LOAD", "requestId": request, "sessionId": session, "media": info,
		"autoplay": true, "currentTime": media.StartAt, "activeTrackIds": active,
	}
}

func (c *chromecast) nextRequest() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.request++
	return c.request
}

// lost handles a dead connection: once the film was sent, one try to get back
// to the same session.
func (c *chromecast) lost(link *castLink) {
	c.mu.Lock()
	if c.closed || c.done || c.link != link {
		c.mu.Unlock()
		return
	}
	c.link = nil
	if !c.loaded || c.reconnecting {
		// Load, or the reconnect, is waiting and sees it.
		c.mu.Unlock()
		return
	}
	session := c.app.session
	c.reconnecting = true
	c.state.Status = StatusBuffering
	c.mu.Unlock()
	c.emit()

	for len(c.apps) > 0 {
		<-c.apps
	}
	next, err := c.open()
	if err == nil {
		err = next.send(platformID, nsReceiver, map[string]any{"type": "GET_STATUS", "requestId": c.nextRequest()})
	}
	var app appStatus
	if err == nil {
		// The first answer decides: our session is there, or it is gone.
		app, err = c.waitApp(next, func(appStatus) bool { return true })
	}
	if err != nil || app.session != session {
		c.finish(StatusError, CodeLost)
		return
	}
	c.mu.Lock()
	c.app, c.reconnecting = app, false
	c.request++
	c.resyncReq = c.request
	request := c.resyncReq
	c.mu.Unlock()
	if next.send(app.transport, nsConnection, map[string]any{"type": "CONNECT"}) == nil {
		_ = next.send(app.transport, nsMedia, map[string]any{"type": "GET_STATUS", "requestId": request})
	}
}

// emit reports the state as it is now.
func (c *chromecast) emit() {
	c.cbMu.Lock()
	defer c.cbMu.Unlock()
	c.mu.Lock()
	closed, state := c.closed, c.state
	c.mu.Unlock()
	if !closed && c.onState != nil {
		c.onState(state)
	}
}

// finish ends the session with status, once.
func (c *chromecast) finish(status, code string) {
	c.mu.Lock()
	if c.done || c.closed {
		c.mu.Unlock()
		return
	}
	c.done = true
	c.state.Status, c.state.Error = status, code
	c.mu.Unlock()
	c.emit()
}

type receiverStatus struct {
	Status struct {
		Applications []struct {
			AppID       string `json:"appId"`
			SessionID   string `json:"sessionId"`
			TransportID string `json:"transportId"`
		} `json:"applications"`
		Volume *struct {
			Level *float64 `json:"level"`
			Muted *bool    `json:"muted"`
		} `json:"volume"`
	} `json:"status"`
}

type mediaStatus struct {
	MediaSessionID int     `json:"mediaSessionId"`
	PlayerState    string  `json:"playerState"`
	IdleReason     string  `json:"idleReason"`
	CurrentTime    float64 `json:"currentTime"`
	Media          *struct {
		Duration float64 `json:"duration"`
	} `json:"media"`
	ExtendedStatus *struct {
		PlayerState string `json:"playerState"`
	} `json:"extendedStatus"`
}

func (c *chromecast) handle(link *castLink, m castMessage) {
	var head struct {
		Type      string `json:"type"`
		RequestID int    `json:"requestId"`
	}
	if json.Unmarshal([]byte(m.payload), &head) != nil {
		return
	}
	switch m.namespace {
	case nsHeartbeat:
		if head.Type == "PING" {
			_ = link.send(m.source, nsHeartbeat, map[string]any{"type": "PONG"})
		}
	case nsConnection:
		c.mu.Lock()
		ours := head.Type == "CLOSE" && c.loaded && m.source == c.app.transport
		if ours {
			c.foreign = true
		}
		c.mu.Unlock()
		if ours {
			c.finish(StatusIdle, "")
		}
	case nsReceiver:
		switch head.Type {
		case "LAUNCH_ERROR":
			select {
			case c.refused <- struct{}{}:
			default:
			}
		case "RECEIVER_STATUS":
			c.receiverStatus(m.payload)
		}
	case nsMedia:
		switch head.Type {
		case "MEDIA_STATUS":
			var body struct {
				Status []mediaStatus `json:"status"`
			}
			if json.Unmarshal([]byte(m.payload), &body) == nil {
				c.mediaStatus(head.RequestID, body.Status)
			}
		case "LOAD_FAILED":
			c.finish(StatusError, CodeRefused)
		case "LOAD_CANCELLED":
			c.finish(StatusIdle, "")
		case "INVALID_REQUEST", "INVALID_PLAYER_STATE":
			c.mu.Lock()
			load := head.RequestID == c.loadReq && c.media == 0
			c.mu.Unlock()
			if load {
				c.finish(StatusError, CodeRefused)
			}
		}
	}
}

func (c *chromecast) receiverStatus(payload string) {
	var body receiverStatus
	if json.Unmarshal([]byte(payload), &body) != nil {
		return
	}
	var app appStatus
	c.mu.Lock()
	for _, a := range body.Status.Applications {
		if a.AppID == mediaReceiverApp {
			app = appStatus{session: a.SessionID, transport: a.TransportID}
		}
	}
	changed := false
	if v := body.Status.Volume; v != nil {
		if v.Level != nil && *v.Level != c.state.Volume {
			c.state.Volume, changed = *v.Level, true
		}
		if v.Muted != nil && *v.Muted != c.state.Muted {
			c.state.Muted, changed = *v.Muted, true
		}
	}
	// While reconnecting, the waiter decides what a missing app means.
	gone := c.loaded && !c.done && !c.reconnecting && app.session != c.app.session
	if gone {
		c.foreign = true
	}
	c.mu.Unlock()
	select {
	case c.apps <- app:
	default: // nobody has been waiting for a while
	}
	switch {
	case gone:
		c.finish(StatusIdle, "")
	case changed:
		c.emit()
	}
}

func (c *chromecast) mediaStatus(request int, entries []mediaStatus) {
	c.mu.Lock()
	if !c.loaded || c.done {
		c.mu.Unlock()
		return
	}
	var entry *mediaStatus
	other := false
	for i := range entries {
		e := &entries[i]
		switch {
		case c.media != 0 && e.MediaSessionID == c.media:
			entry = e
		// Until the TV answers our LOAD, what it says is of someone else's.
		case c.media == 0 && (request == c.loadReq || request != 0 && request == c.resyncReq):
			entry, c.media = e, e.MediaSessionID
		case c.media != 0 && e.PlayerState != "IDLE":
			other = true
		}
	}
	if entry == nil {
		// Another sender's film, or nothing left after a reconnect.
		over := other || request != 0 && request == c.resyncReq && len(entries) == 0
		c.foreign = c.foreign || other
		c.mu.Unlock()
		if over {
			c.finish(StatusIdle, "")
		}
		return
	}
	if entry.Media != nil && entry.Media.Duration > 0 {
		c.state.Duration = entry.Media.Duration
	}
	switch entry.PlayerState {
	case "PLAYING":
		c.state.Status, c.state.Position = StatusPlaying, entry.CurrentTime
	case "PAUSED":
		c.state.Status, c.state.Position = StatusPaused, entry.CurrentTime
	case "BUFFERING":
		c.state.Status = StatusBuffering
		if entry.CurrentTime > 0 {
			c.state.Position = entry.CurrentTime
		}
	case "IDLE":
		if entry.ExtendedStatus != nil && entry.ExtendedStatus.PlayerState == "LOADING" {
			c.state.Status = StatusLoading
			break
		}
		reason := entry.IdleReason
		c.foreign = c.foreign || reason == "INTERRUPTED"
		c.mu.Unlock()
		switch reason {
		case "FINISHED":
			c.finish(StatusEnded, "")
		case "ERROR":
			c.finish(StatusError, CodeRefused)
		case "CANCELLED", "INTERRUPTED":
			c.finish(StatusIdle, "")
		}
		return
	}
	c.mu.Unlock()
	c.emit()
}

// command sends a media command for the film that plays.
func (c *chromecast) command(payload map[string]any) error {
	c.mu.Lock()
	link, transport, media := c.link, c.app.transport, c.media
	c.request++
	payload["requestId"] = c.request
	c.mu.Unlock()
	switch {
	case link == nil:
		return fail(CodeLost)
	case media == 0:
		return fail(CodeFailed)
	}
	payload["mediaSessionId"] = media
	if link.send(transport, nsMedia, payload) != nil {
		return fail(CodeLost)
	}
	return nil
}

func (c *chromecast) Play() error  { return c.command(map[string]any{"type": "PLAY"}) }
func (c *chromecast) Pause() error { return c.command(map[string]any{"type": "PAUSE"}) }

func (c *chromecast) Seek(to float64) error {
	return c.command(map[string]any{"type": "SEEK", "currentTime": to})
}

func (c *chromecast) volume(value map[string]any) error {
	c.mu.Lock()
	link := c.link
	c.request++
	request := c.request
	c.mu.Unlock()
	if link == nil || link.send(platformID, nsReceiver, map[string]any{"type": "SET_VOLUME", "requestId": request, "volume": value}) != nil {
		return fail(CodeLost)
	}
	return nil
}

func (c *chromecast) SetVolume(to float64) error { return c.volume(map[string]any{"level": to}) }
func (c *chromecast) SetMuted(on bool) error     { return c.volume(map[string]any{"muted": on}) }

// Stop stops the film and the receiver app, so the TV goes back to its own
// screen, and closes the connection and the server.
func (c *chromecast) Stop() error {
	c.cbMu.Lock()
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		c.cbMu.Unlock()
		return nil
	}
	c.closed = true
	link, app, media, foreign, stopServe := c.link, c.app, c.media, c.foreign, c.stopServe
	c.request += 2
	request := c.request
	c.mu.Unlock()
	c.cbMu.Unlock()
	c.cancel()
	if link != nil {
		if app.session != "" && !foreign {
			if media != 0 {
				_ = link.send(app.transport, nsMedia, map[string]any{"type": "STOP", "requestId": request - 1, "mediaSessionId": media})
			}
			_ = link.send(platformID, nsReceiver, map[string]any{"type": "STOP", "requestId": request, "sessionId": app.session})
		}
		_ = link.send(platformID, nsConnection, map[string]any{"type": "CLOSE"})
		link.conn.Close()
	}
	if stopServe != nil {
		stopServe()
	}
	return nil
}
