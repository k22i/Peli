package cast

import (
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func request(t *testing.T, method, address, ranged string) (*http.Response, string) {
	t.Helper()
	req, err := http.NewRequest(method, address, nil)
	if err != nil {
		t.Fatal(err)
	}
	if ranged != "" {
		req.Header.Set("Range", ranged)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	body, err := io.ReadAll(res.Body)
	if err != nil {
		t.Fatal(err)
	}
	return res, string(body)
}

func TestServeOnlyWhatIsRegistered(t *testing.T) {
	dir := t.TempDir()
	film := filepath.Join(dir, "film.mp4")
	sub := filepath.Join(dir, "film.srt")
	os.WriteFile(film, []byte("0123456789"), 0o600)
	os.WriteFile(sub, []byte("1\r\n00:00:01,500 --> 00:00:02,000 X1:2\r\n{\\an8}Caf\xe9\r\n"), 0o600)
	fileURL := func(p string) string { return (&url.URL{Scheme: "file", Path: filepath.ToSlash(p)}).String() }

	address, subtitles, stop, err := serve(Media{URL: fileURL(film), Subtitles: []Subtitle{{URL: fileURL(sub)}}}, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	defer stop()

	res, body := request(t, http.MethodGet, address, "bytes=2-4")
	if res.StatusCode != http.StatusPartialContent || body != "234" || res.Header.Get("Content-Type") != "video/mp4" {
		t.Fatalf("range: %d %q", res.StatusCode, body)
	}
	if res, body := request(t, http.MethodHead, address, ""); res.ContentLength != 10 || body != "" {
		t.Fatalf("HEAD: %d %q", res.ContentLength, body)
	}
	res, body = request(t, http.MethodGet, subtitles[0].URL, "")
	if want := "WEBVTT\n\n1\n00:00:01.500 --> 00:00:02.000 X1:2\nCafé\n"; body != want || res.Header.Get("Access-Control-Allow-Origin") != "*" {
		t.Fatalf("subtitle = %q", body)
	}
	if res, _ := request(t, http.MethodOptions, subtitles[0].URL, ""); res.StatusCode != http.StatusNoContent {
		t.Fatalf("OPTIONS: %d", res.StatusCode)
	}

	base := address[:strings.LastIndex(address, "/")+1]
	for _, wrong := range []string{base + "00000000000000000000000000000000.mp4", base, base + "film.mp4", base + "?url=" + url.QueryEscape("https://example.com")} {
		if res, _ := request(t, http.MethodGet, wrong, ""); res.StatusCode != http.StatusNotFound {
			t.Errorf("GET %s: %d", wrong, res.StatusCode)
		}
	}

	stop()
	stop()
	if res, err := http.Get(address); err == nil {
		res.Body.Close()
		t.Fatal("still served after stop")
	}
}

func TestServeProxiesWithTheAddonsHeaders(t *testing.T) {
	origin := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("X-Key") != "k" {
			w.WriteHeader(http.StatusForbidden)
			return
		}
		http.ServeContent(w, r, "film.mp4", testModTime, strings.NewReader("0123456789"))
	}))
	defer origin.Close()
	media := Media{URL: origin.URL + "/film.mp4", Headers: map[string]string{"X-Key": "k"}}
	address, _, stop, err := serve(media, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	defer stop()
	if address == media.URL {
		t.Fatal("the TV got a link it can't open")
	}
	res, body := request(t, http.MethodGet, address, "bytes=7-")
	if res.StatusCode != http.StatusPartialContent || body != "789" || res.Header.Get("Content-Range") != "bytes 7-9/10" {
		t.Fatalf("%d %q", res.StatusCode, body)
	}

	// A plain link, with only Peli's own User-Agent, goes as it is.
	plain := Media{URL: "https://cdn.example/film.mp4", UserAgent: "Peli/1.0"}
	address, _, stopPlain, err := serve(plain, "127.0.0.1")
	if err != nil {
		t.Fatal(err)
	}
	stopPlain()
	if address != plain.URL {
		t.Fatalf("proxied a plain link: %s", address)
	}
}

func TestSupports(t *testing.T) {
	s := &Service{}
	film := func(name, video, audio string) Media {
		return Media{URL: "https://cdn.example/x", Filename: name, VideoCodec: video, AudioCodec: audio}
	}
	for _, c := range []struct {
		kind  string
		media Media
		want  Support
	}{
		{KindChromecast, film("a.mp4", "h264", "aac"), Support{OK: true, Sure: true}},
		{KindChromecast, film("a.mkv", "h264", "aac"), Support{OK: true}},
		{KindChromecast, film("a.mp4", "hevc", "eac3"), Support{OK: true}},
		{KindChromecast, film("a.mp4", "", ""), Support{OK: true}},
		{KindChromecast, film("a.mp4", "h264", "dts"), Support{Reason: CodeFormat, Sure: true}},
		{KindChromecast, film("a.avi", "", ""), Support{Reason: CodeFormat, Sure: true}},
		{KindAirPlay, film("a.mkv", "h264", "aac"), Support{Reason: CodeFormat, Sure: true}},
		{KindAirPlay, film("a.mov", "hevc", "alac"), Support{OK: true, Sure: true}},
		{KindAirPlay, film("a.mp4", "av1", "aac"), Support{Reason: CodeFormat, Sure: true}},
		{KindChromecast, Media{URL: "https://cdn.example/a.m3u8", Headers: map[string]string{"Referer": "x"}}, Support{Reason: CodeFormat, Sure: true}},
		{KindChromecast, Media{Torrent: true}, Support{Reason: CodeTorrent, Sure: true}},
	} {
		if got := s.Supports(c.kind, c.media); got != c.want {
			t.Errorf("%s %s %s/%s = %+v, want %+v", c.kind, c.media.Filename, c.media.VideoCodec, c.media.AudioCodec, got, c.want)
		}
	}
}

func TestMDNSAnswer(t *testing.T) {
	if got := parseMDNS(mdnsQuery(), testSource); got != nil {
		t.Fatalf("a question is no answer: %v", got)
	}
	got := parseMDNS(mdnsAnswer(t), testSource)
	want := castSighting("Chromecast-abc", "abc", "Living room", "Chromecast Ultra", "192.168.1.20:8010")
	if len(got) != 1 || got[0] != want {
		t.Fatalf("got %+v", got)
	}
}
