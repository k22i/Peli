package cast

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"math/big"
	"net"
	"slices"
	"sync"
	"testing"
	"time"
)

var testTiming = castTiming{ping: 20 * time.Millisecond, dead: 200 * time.Millisecond, reply: 2 * time.Second, load: 2 * time.Second}

// received is one message the fake TV got.
type received struct {
	namespace, destination, kind string
	body                         map[string]any
}

// fakeTV is a Cast receiver: it launches the app, answers LOAD with PLAYING
// and follows the media commands.
type fakeTV struct {
	t        *testing.T
	listener net.Listener

	mu       sync.Mutex
	conns    []net.Conn
	got      []received
	running  bool
	mute     bool // answers nothing, not even PING
	noLaunch bool // ignores LAUNCH
	refuse   bool // answers LOAD with LOAD_FAILED
	position float64
	player   string
}

func newFakeTV(t *testing.T) *fakeTV {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	template := &x509.Certificate{SerialNumber: big.NewInt(1), NotAfter: time.Now().Add(time.Hour)}
	der, err := x509.CreateCertificate(rand.Reader, template, template, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := tls.Listen("tcp", "127.0.0.1:0", &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: key}}})
	if err != nil {
		t.Fatal(err)
	}
	tv := &fakeTV{t: t, listener: listener}
	t.Cleanup(func() {
		listener.Close()
		tv.drop()
	})
	go func() {
		for {
			conn, err := listener.Accept()
			if err != nil {
				return
			}
			tv.mu.Lock()
			tv.conns = append(tv.conns, conn)
			tv.mu.Unlock()
			go tv.serve(conn)
		}
	}()
	return tv
}

func (tv *fakeTV) addr() string { return tv.listener.Addr().String() }

// drop closes every connection, as a network blip does.
func (tv *fakeTV) drop() {
	tv.mu.Lock()
	defer tv.mu.Unlock()
	for _, c := range tv.conns {
		c.Close()
	}
	tv.conns = nil
}

func (tv *fakeTV) set(change func()) {
	tv.mu.Lock()
	defer tv.mu.Unlock()
	change()
}

func write(conn net.Conn, source, namespace string, payload map[string]any) {
	data, _ := json.Marshal(payload)
	_, _ = conn.Write(encodeFrame(castMessage{source: source, destination: senderID, namespace: namespace, payload: string(data)}))
}

func (tv *fakeTV) receiverStatus(request any) map[string]any {
	apps := []map[string]any{}
	if tv.running {
		apps = append(apps, map[string]any{"appId": mediaReceiverApp, "sessionId": "session-1", "transportId": "web-1"})
	}
	return map[string]any{"type": "RECEIVER_STATUS", "requestId": request, "status": map[string]any{
		"applications": apps, "volume": map[string]any{"level": 0.5, "muted": false},
	}}
}

func (tv *fakeTV) mediaStatus(request any, state, reason string) map[string]any {
	return map[string]any{"type": "MEDIA_STATUS", "requestId": request, "status": []map[string]any{{
		"mediaSessionId": 7, "playerState": state, "idleReason": reason, "currentTime": tv.position,
		"media": map[string]any{"duration": 600},
	}}}
}

// push sends an unasked media status to every connection.
func (tv *fakeTV) push(state, reason string) {
	tv.mu.Lock()
	defer tv.mu.Unlock()
	for _, c := range tv.conns {
		write(c, "web-1", nsMedia, tv.mediaStatus(0, state, reason))
	}
}

func (tv *fakeTV) serve(conn net.Conn) {
	for {
		m, err := readFrame(conn)
		if err != nil {
			return
		}
		var body map[string]any
		if json.Unmarshal([]byte(m.payload), &body) != nil {
			tv.t.Errorf("payload isn't JSON")
			return
		}
		kind, _ := body["type"].(string)
		request := body["requestId"]
		tv.mu.Lock()
		if kind != "PING" {
			tv.got = append(tv.got, received{m.namespace, m.destination, kind, body})
		}
		if !tv.mute {
			switch m.namespace + " " + kind {
			case nsHeartbeat + " PING":
				write(conn, platformID, nsHeartbeat, map[string]any{"type": "PONG"})
			case nsReceiver + " LAUNCH":
				if !tv.noLaunch {
					tv.running = true
					write(conn, platformID, nsReceiver, tv.receiverStatus(request))
				}
			case nsReceiver + " GET_STATUS":
				write(conn, platformID, nsReceiver, tv.receiverStatus(request))
			case nsReceiver + " STOP":
				tv.running = false
			case nsMedia + " LOAD":
				if tv.refuse {
					write(conn, "web-1", nsMedia, map[string]any{"type": "LOAD_FAILED", "requestId": request})
					break
				}
				tv.player = "PLAYING"
				tv.position, _ = body["currentTime"].(float64)
				write(conn, "web-1", nsMedia, tv.mediaStatus(request, tv.player, ""))
			case nsMedia + " GET_STATUS":
				write(conn, "web-1", nsMedia, tv.mediaStatus(request, tv.player, ""))
			case nsMedia + " PAUSE":
				tv.player = "PAUSED"
				write(conn, "web-1", nsMedia, tv.mediaStatus(request, tv.player, ""))
			case nsMedia + " PLAY":
				tv.player = "PLAYING"
				write(conn, "web-1", nsMedia, tv.mediaStatus(request, tv.player, ""))
			case nsMedia + " SEEK":
				tv.position, _ = body["currentTime"].(float64)
				write(conn, "web-1", nsMedia, tv.mediaStatus(request, tv.player, ""))
			}
		}
		tv.mu.Unlock()
	}
}

func (tv *fakeTV) find(namespace, kind string) (received, bool) {
	tv.mu.Lock()
	defer tv.mu.Unlock()
	i := slices.IndexFunc(tv.got, func(r received) bool { return r.namespace == namespace && r.kind == kind })
	if i < 0 {
		return received{}, false
	}
	return tv.got[i], true
}

func eventually(t *testing.T, what string, ok func() bool) {
	t.Helper()
	for deadline := time.Now().Add(3 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("timed out waiting for %s", what)
		}
	}
}

// states collects what a receiver reports.
type states struct {
	mu   sync.Mutex
	list []State
}

func (s *states) add(state State) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.list = append(s.list, state)
}

func (s *states) last() State {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.list) == 0 {
		return State{}
	}
	return s.list[len(s.list)-1]
}

func (s *states) wait(t *testing.T, status string) State {
	t.Helper()
	eventually(t, "status "+status, func() bool { return s.last().Status == status })
	return s.last()
}

func load(t *testing.T, tv *fakeTV) (*chromecast, *states) {
	t.Helper()
	c := newChromecast(tv.addr(), testTiming)
	t.Cleanup(func() { c.Stop() })
	got := &states{}
	media := Media{URL: "https://cdn.example/film.mp4", Title: "Film", StartAt: 42}
	if err := c.Load(media, got.add); err != nil {
		t.Fatalf("Load: %v", err)
	}
	got.wait(t, StatusPlaying)
	return c, got
}

func TestChromecastPlaysAndControls(t *testing.T) {
	tv := newFakeTV(t)
	c, got := load(t, tv)

	sent, ok := tv.find(nsMedia, "LOAD")
	if !ok || sent.destination != "web-1" {
		t.Fatalf("LOAD not sent to the app: %+v", sent)
	}
	info := sent.body["media"].(map[string]any)
	if info["contentId"] != "https://cdn.example/film.mp4" || info["contentType"] != "video/mp4" || sent.body["currentTime"] != 42.0 {
		t.Fatalf("LOAD = %v", sent.body)
	}
	eventually(t, "position and volume", func() bool {
		s := got.last()
		return s.Position == 42 && s.Duration == 600 && s.Volume == 0.5
	})

	if err := c.Pause(); err != nil {
		t.Fatal(err)
	}
	got.wait(t, StatusPaused)
	if err := c.Seek(120); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the seek", func() bool { return got.last().Position == 120 })

	if err := c.Stop(); err != nil {
		t.Fatal(err)
	}
	eventually(t, "the app to be stopped", func() bool {
		stop, ok := tv.find(nsReceiver, "STOP")
		return ok && stop.body["sessionId"] == "session-1"
	})
}

func TestChromecastIdleReasons(t *testing.T) {
	for reason, want := range map[string]string{"FINISHED": StatusEnded, "ERROR": StatusError, "CANCELLED": StatusIdle, "INTERRUPTED": StatusIdle} {
		t.Run(reason, func(t *testing.T) {
			tv := newFakeTV(t)
			_, got := load(t, tv)
			tv.push("IDLE", reason)
			state := got.wait(t, want)
			if want == StatusError && state.Error != CodeRefused {
				t.Fatalf("error = %q", state.Error)
			}
		})
	}
}

func TestChromecastLoadRefused(t *testing.T) {
	tv := newFakeTV(t)
	tv.set(func() { tv.refuse = true })
	c := newChromecast(tv.addr(), testTiming)
	t.Cleanup(func() { c.Stop() })
	got := &states{}
	if err := c.Load(Media{URL: "https://cdn.example/film.mp4"}, got.add); err != nil {
		t.Fatal(err)
	}
	if state := got.wait(t, StatusError); state.Error != CodeRefused {
		t.Fatalf("error = %q", state.Error)
	}
}

func TestChromecastReconnectsOnceToTheSameSession(t *testing.T) {
	tv := newFakeTV(t)
	c, got := load(t, tv)
	tv.drop()
	eventually(t, "a resync", func() bool {
		got.mu.Lock()
		defer got.mu.Unlock()
		dropped := slices.IndexFunc(got.list, func(s State) bool { return s.Status == StatusBuffering })
		return dropped >= 0 && got.list[len(got.list)-1].Status == StatusPlaying
	})
	if err := c.Pause(); err != nil {
		t.Fatal(err)
	}
	got.wait(t, StatusPaused)
}

func TestChromecastSilenceIsLost(t *testing.T) {
	tv := newFakeTV(t)
	_, got := load(t, tv)
	tv.set(func() { tv.mute = true })
	// The reconnect's GET_STATUS goes unanswered too.
	eventually(t, "the loss", func() bool { return got.last().Status == StatusError })
	if code := got.last().Error; code != CodeLost {
		t.Fatalf("error = %q", code)
	}
}

func TestChromecastUnreachable(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := listener.Addr().String()
	listener.Close()
	c := newChromecast(addr, testTiming)
	defer c.Stop()
	err = c.Load(Media{URL: "https://cdn.example/film.mp4"}, func(State) {})
	if errorCode(err) != CodeUnreachable {
		t.Fatalf("err = %v", err)
	}
}
