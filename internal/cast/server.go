package cast

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"log/slog"
	"mime"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/k22i/Peli/internal/safego"
)

// The TV fetches the video itself. A plain link it gets as it is; a
// downloaded file, a link that needs headers, and subtitles it gets from this
// server on the local network (ADR-0068). The server runs only while something
// is being cast, serves only the items registered with it, each under an
// unguessable token, and never fetches an address a client names.

// maxSubtitle bounds a subtitle file.
const maxSubtitle = 5 << 20

// servedSubtitle is a Subtitle as the TV fetches it: URL serves WebVTT.
type servedSubtitle struct {
	URL      string
	Language string
	Label    string
	On       bool
}

// item is one thing the server serves: a file, a link, or a subtitle.
type item struct {
	file      string
	link      string
	headers   map[string]string
	userAgent string
	// vtt: convert what file or link holds to WebVTT.
	vtt         bool
	contentType string
}

type mediaServer struct {
	// items is complete before the listener accepts, and only read after.
	items  map[string]*item
	client *http.Client
}

// needsProxy reports whether a link only works with headers a TV won't send.
// Peli's own User-Agent, which every resolved stream carries, isn't one: the
// TV's does as well.
func needsProxy(media Media) bool {
	return len(media.Headers) > 0 || media.UserAgent != "" && !strings.HasPrefix(media.UserAgent, "Peli/")
}

// localPath returns the file a file:// URL or an absolute path names.
func localPath(raw string) (string, bool) {
	if filepath.IsAbs(raw) {
		return raw, true
	}
	u, err := url.Parse(raw)
	if err != nil || u.Scheme != "file" || u.Path == "" {
		return "", false
	}
	p := u.Path
	// file:///C:/films/a.mp4 parses to /C:/films/a.mp4.
	if runtime.GOOS == "windows" && len(p) > 2 && p[0] == '/' && p[2] == ':' {
		p = p[1:]
	}
	return filepath.FromSlash(p), true
}

func isHTTP(raw string) bool {
	u, err := url.Parse(raw)
	return err == nil && (u.Scheme == "http" || u.Scheme == "https") && u.Host != ""
}

// serve makes media reachable from the TV at host ("" when it isn't known,
// as with AirPlay). It returns the address to give the TV — media.URL itself
// when the TV can fetch that — and the subtitles' addresses. The server, if
// one was needed, runs until stop, which may be called more than once.
func serve(media Media, host string) (string, []servedSubtitle, func(), error) {
	srv := &mediaServer{items: map[string]*item{}}

	var main *item
	if file, ok := localPath(media.URL); ok {
		if info, err := os.Stat(file); err != nil || !info.Mode().IsRegular() {
			return "", nil, nil, fail(CodeInvalid)
		}
		main = &item{file: file}
	} else if !isHTTP(media.URL) {
		return "", nil, nil, fail(CodeInvalid)
	} else if needsProxy(media) {
		main = &item{link: media.URL, headers: media.Headers, userAgent: media.UserAgent}
	}

	var subs []Subtitle
	for _, sub := range media.Subtitles {
		if _, ok := localPath(sub.URL); ok || isHTTP(sub.URL) {
			subs = append(subs, sub)
		}
	}
	if main == nil && len(subs) == 0 {
		return media.URL, nil, func() {}, nil
	}

	ip, err := localIP(host)
	if err != nil {
		return "", nil, nil, fail(CodeUnreachable)
	}
	listener, err := net.Listen("tcp", netip.AddrPortFrom(ip, 0).String())
	if err != nil {
		return "", nil, nil, fail(CodeFailed)
	}
	base := "http://" + listener.Addr().String()

	mediaURL := media.URL
	if main != nil {
		ext := containerOf(media)
		main.contentType = contentTypeOf(media)
		if ext == "hls" {
			ext = "m3u8"
		} else if ext == "" {
			ext = "mp4"
		}
		p, err := srv.add(main, ext)
		if err != nil {
			listener.Close()
			return "", nil, nil, fail(CodeFailed)
		}
		mediaURL = base + p
	}
	served := make([]servedSubtitle, 0, len(subs))
	agent := "Peli"
	if strings.HasPrefix(media.UserAgent, "Peli/") {
		agent = media.UserAgent
	}
	for _, sub := range subs {
		// The video's headers stay with the video's host.
		it := &item{vtt: true, userAgent: agent, contentType: "text/vtt; charset=utf-8"}
		if file, ok := localPath(sub.URL); ok {
			it.file = file
		} else {
			it.link = sub.URL
		}
		p, err := srv.add(it, "vtt")
		if err != nil {
			listener.Close()
			return "", nil, nil, fail(CodeFailed)
		}
		served = append(served, servedSubtitle{URL: base + p, Language: sub.Language, Label: sub.Label, On: sub.On})
	}

	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.ResponseHeaderTimeout = 30 * time.Second
	// The TV's Range must reach the file's own bytes.
	transport.DisableCompression = true
	srv.client = &http.Client{Transport: transport, CheckRedirect: func(r *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("too many redirects")
		}
		// The first link can carry a key; don't tell the next host.
		r.Header.Del("Referer")
		return nil
	}}

	ctx, cancel := context.WithCancel(context.Background())
	server := &http.Server{
		Handler:           srv,
		ReadHeaderTimeout: 10 * time.Second,
		BaseContext:       func(net.Listener) context.Context { return ctx },
		// Its messages can quote a request's path, which is the token.
		ErrorLog: slog.NewLogLogger(slog.DiscardHandler, slog.LevelError),
	}
	safego.Go("cast.server", func() { _ = server.Serve(listener) })
	var once sync.Once
	stop := func() {
		once.Do(func() {
			cancel()
			_ = server.Close()
			transport.CloseIdleConnections()
		})
	}
	return mediaURL, served, stop, nil
}

// add registers it under a new 128-bit token and returns its path.
func (s *mediaServer) add(it *item, ext string) (string, error) {
	var token [16]byte
	if _, err := rand.Read(token[:]); err != nil {
		return "", err
	}
	p := "/" + hex.EncodeToString(token[:]) + "." + ext
	s.items[p] = it
	return p, nil
}

func (s *mediaServer) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	it := s.items[r.URL.Path]
	if it == nil {
		http.NotFound(w, r)
		return
	}
	h := w.Header()
	// A receiver is a web page: without these it won't read the subtitles.
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS")
	h.Set("Access-Control-Allow-Headers", "Content-Type, Accept-Encoding, Range")
	h.Set("Access-Control-Expose-Headers", "Content-Length, Content-Range, Accept-Ranges")
	switch r.Method {
	case http.MethodOptions:
		w.WriteHeader(http.StatusNoContent)
		return
	case http.MethodGet, http.MethodHead:
	default:
		h.Set("Allow", "GET, HEAD, OPTIONS")
		w.WriteHeader(http.StatusMethodNotAllowed)
		return
	}
	switch {
	case it.vtt:
		s.serveSubtitle(w, r, it)
	case it.file != "":
		f, err := os.Open(it.file)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		defer f.Close()
		info, err := f.Stat()
		if err != nil {
			http.NotFound(w, r)
			return
		}
		h.Set("Content-Type", it.contentType)
		http.ServeContent(w, r, "", info.ModTime(), f)
	default:
		s.proxy(w, r, it)
	}
}

func (s *mediaServer) fetch(r *http.Request, it *item, ranged string) (*http.Response, error) {
	req, err := http.NewRequestWithContext(r.Context(), r.Method, it.link, nil)
	if err != nil {
		return nil, err
	}
	for name, value := range it.headers {
		req.Header.Set(name, value)
	}
	if it.userAgent != "" {
		req.Header.Set("User-Agent", it.userAgent)
	}
	if ranged != "" {
		req.Header.Set("Range", ranged)
	}
	return s.client.Do(req)
}

func (s *mediaServer) proxy(w http.ResponseWriter, r *http.Request, it *item) {
	res, err := s.fetch(r, it, r.Header.Get("Range"))
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	defer res.Body.Close()
	h := w.Header()
	for _, name := range []string{"Content-Length", "Content-Range", "Accept-Ranges"} {
		if v := res.Header.Get(name); v != "" {
			h.Set(name, v)
		}
	}
	kind := res.Header.Get("Content-Type")
	if kind == "" || strings.HasPrefix(kind, "application/octet-stream") || strings.HasPrefix(kind, "application/force-download") {
		kind = it.contentType
	}
	h.Set("Content-Type", kind)
	w.WriteHeader(res.StatusCode)
	_, _ = io.Copy(w, res.Body)
}

func (s *mediaServer) serveSubtitle(w http.ResponseWriter, r *http.Request, it *item) {
	var body io.ReadCloser
	if it.file != "" {
		f, err := os.Open(it.file)
		if err != nil {
			http.NotFound(w, r)
			return
		}
		body = f
	} else {
		get := r.Clone(r.Context())
		get.Method = http.MethodGet
		res, err := s.fetch(get, it, "")
		if err != nil || res.StatusCode != http.StatusOK {
			if err == nil {
				res.Body.Close()
			}
			w.WriteHeader(http.StatusBadGateway)
			return
		}
		body = res.Body
	}
	defer body.Close()
	data, err := io.ReadAll(io.LimitReader(body, maxSubtitle))
	if err != nil {
		w.WriteHeader(http.StatusBadGateway)
		return
	}
	vtt, err := toWebVTT(data)
	if err != nil {
		w.WriteHeader(http.StatusUnsupportedMediaType)
		return
	}
	w.Header().Set("Content-Type", it.contentType)
	http.ServeContent(w, r, "", time.Time{}, bytes.NewReader(vtt))
}

// contentTypeOf is the content type to name to a TV.
func contentTypeOf(media Media) string {
	switch containerOf(media) {
	case "mp4", "m4v":
		return "video/mp4"
	case "webm":
		return "video/webm"
	case "mkv":
		return "video/x-matroska"
	case "mov":
		return "video/quicktime"
	case "hls":
		return "application/x-mpegurl"
	}
	if kind, _, err := mime.ParseMediaType(media.ContentType); err == nil && strings.HasPrefix(kind, "video/") {
		return kind
	}
	if kind := mime.TypeByExtension(path.Ext(media.Filename)); strings.HasPrefix(kind, "video/") {
		return kind
	}
	return "video/mp4"
}

// localIP is this machine's address as the TV at host reaches it, or, with
// no host, its address on the local network.
func localIP(host string) (netip.Addr, error) {
	if host != "" {
		// Connecting a UDP socket sends nothing; it only picks the route.
		conn, err := net.Dial("udp", net.JoinHostPort(host, "9"))
		if err != nil {
			return netip.Addr{}, err
		}
		defer conn.Close()
		return conn.LocalAddr().(*net.UDPAddr).AddrPort().Addr().Unmap(), nil
	}
	for _, ip := range lanIPs() {
		return ip, nil
	}
	return netip.Addr{}, errors.New("cast: no local network")
}

// lanIPs are the private IPv4 addresses of the interfaces a TV could be on:
// not VPN tunnels, mobile data or Apple's peer-to-peer links.
func lanIPs() []netip.Addr {
	ifaces, err := net.Interfaces()
	if err != nil {
		return nil
	}
	var out []netip.Addr
	for _, iface := range ifaces {
		if iface.Flags&net.FlagUp == 0 || iface.Flags&net.FlagLoopback != 0 || tunnel(iface.Name) {
			continue
		}
		addrs, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, a := range addrs {
			prefix, err := netip.ParsePrefix(a.String())
			if err != nil {
				continue
			}
			if ip := prefix.Addr().Unmap(); ip.Is4() && ip.IsPrivate() {
				out = append(out, ip)
			}
		}
	}
	return out
}

func tunnel(name string) bool {
	for _, prefix := range []string{"utun", "tun", "tap", "pdp_ip", "awdl", "llw", "ipsec", "ppp"} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}
