package livetv

import (
	"bytes"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/k22i/Peli/internal/store"
)

const (
	xtreamUser     = "kevin"
	xtreamPassword = "p4ss word"
)

// fakeXtream is an Xtream panel: numbers arrive as strings in places, as they
// do from real ones.
type fakeXtream struct {
	mu      sync.Mutex
	account string // player_api.php's answer to a sign-in, "" for a good one
	formats string
	name    string // the first stream's name
	clock   time.Time
}

func (x *fakeXtream) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	x.mu.Lock()
	defer x.mu.Unlock()
	q := r.URL.Query()
	good := q.Get("username") == xtreamUser && q.Get("password") == xtreamPassword
	stamp := func(t time.Time) string { return t.UTC().Format("20060102150405 +0000") }
	switch {
	case r.URL.Path == "/xmltv.php" && good:
		io.WriteString(w, `<tv><channel id="bbc1.uk"><display-name>BBC One</display-name></channel>`)
		for _, hours := range []int{-200, -100, -30, -1, 1} {
			start := x.clock.Add(time.Duration(hours) * time.Hour)
			for _, id := range []string{"bbc1.uk", "itv1.uk"} {
				fmt.Fprintf(w, `<programme start=%q stop=%q channel=%q><title>%d</title></programme>`,
					stamp(start), stamp(start.Add(time.Hour)), id, hours)
			}
		}
		io.WriteString(w, `</tv>`)
	case r.URL.Path != "/player_api.php":
		http.NotFound(w, r)
	case !good:
		io.WriteString(w, `{"user_info":{"auth":0}}`)
	case q.Get("action") == "get_live_categories":
		io.WriteString(w, `[{"category_id":"5","category_name":"News"}]`)
	case q.Get("action") == "get_live_streams":
		fmt.Fprintf(w, `[
			{"num":1,"name":%q,"stream_id":"101","stream_icon":null,"epg_channel_id":"bbc1.uk","category_id":5,"tv_archive":1,"tv_archive_duration":"3"},
			{"num":"2","name":"ITV","stream_id":102,"epg_channel_id":"itv1.uk","category_id":"5","tv_archive":"0","tv_archive_duration":0}]`, x.name)
	case x.account != "":
		io.WriteString(w, x.account)
	default:
		fmt.Fprintf(w, `{"user_info":{"auth":"1","status":"Active","exp_date":"%d","allowed_output_formats":[%s]},
			"server_info":{"timezone":"Asia/Tokyo"}}`, x.clock.Add(time.Hour).Unix(), x.formats)
	}
}

func newXtream(t *testing.T) (*serviceFixture, *Service, *fakeXtream, SourceInput) {
	t.Helper()
	f := newServiceFixture(t)
	s := f.s
	x := &fakeXtream{formats: `"m3u8","ts"`, name: "BBC One", clock: f.now()}
	server := httptest.NewServer(x)
	t.Cleanup(server.Close)
	return f, s, x, SourceInput{
		ProfileID: f.profile.ID, Kind: KindXtream,
		Server: server.URL + "/", Username: xtreamUser, Password: xtreamPassword,
	}
}

func TestXtreamRefusals(t *testing.T) {
	f, s, x, in := newXtream(t)
	wrong := in
	wrong.Password = "nope-secret"
	_, err := s.AddSource(wrong)
	f.codeIs(t, err, CodeDenied)
	if strings.Contains(err.Error(), "secret") || strings.Contains(err.Error(), "http") {
		t.Errorf("error text %q names the login", err)
	}
	for account, code := range map[string]string{
		`{"user_info":{"auth":1,"status":"Expired"}}`:                CodeDenied,
		`{"user_info":{"auth":1,"status":"Active","exp_date":"10"}}`: CodeDenied,
		`<html>a router's sign-in page</html>`:                       CodeNotPlaylist,
		`{"ok":true}`:                                                CodeNotPlaylist,
	} {
		x.mu.Lock()
		x.account = account
		x.mu.Unlock()
		_, err := s.AddSource(in)
		f.codeIs(t, err, code)
	}
	unreachable := in
	unreachable.Server = "http://127.0.0.1:1"
	_, err = s.AddSource(unreachable)
	f.codeIs(t, err, CodeUnreachable)
	if f.keys.len() != 0 {
		t.Error("a refused account left something in the keychain")
	}
}

func TestXtreamSource(t *testing.T) {
	f, s, x, in := newXtream(t)
	// A store at a path this test knows, to read its bytes afterwards.
	path := filepath.Join(t.TempDir(), "peli.db")
	db, err := store.Open(path)
	f.ok(t, err)
	t.Cleanup(func() { db.Close() })
	profile, err := db.CreateProfile(store.Profile{Name: "Kevin"})
	f.ok(t, err)
	f.db, f.profile, in.ProfileID = db, profile, profile.ID

	added, err := s.AddSource(in)
	f.ok(t, err)
	src := f.waitIdle(t, added.ID)
	if src.Kind != KindXtream || src.Channels != 2 || src.PlaylistError != "" || src.GuideError != "" {
		t.Fatalf("source = %+v", src)
	}
	channels, err := s.Channels(f.profile.ID, src.ID)
	f.ok(t, err)
	bbc, itv := channels[0], channels[1]
	if bbc.Group != "News" || bbc.TvgID != "bbc1.uk" || bbc.CatchUpDays != 3 || itv.CatchUpDays != 0 {
		t.Fatalf("channels = %+v", channels)
	}

	// The past is kept only where it can be played, and never past a week or
	// the longest channel's reach.
	guides, err := s.Guide(f.profile.ID, []string{bbc.ID, itv.ID}, 0, f.now().Add(48*time.Hour).UnixMilli())
	f.ok(t, err)
	titles := func(g ChannelGuide) (out []string) {
		for _, p := range g.Programmes {
			out = append(out, p.Title)
		}
		return out
	}
	if got := titles(guides[0]); !slices.Equal(got, []string{"-30", "-1", "1"}) {
		t.Errorf("catch-up channel's programmes = %v", got)
	}
	if got := titles(guides[1]); !slices.Equal(got, []string{"-1", "1"}) {
		t.Errorf("other channel's programmes = %v", got)
	}

	live, err := s.Stream(f.profile.ID, bbc.ID)
	f.ok(t, err)
	if want := "/live/kevin/p4ss%20word/101.ts"; !strings.HasSuffix(live.URL, want) || live.Origin != "livetv:"+bbc.ID {
		t.Errorf("live = %q %q", live.URL, live.Origin)
	}
	start := f.now().Add(-2 * time.Hour)
	past, err := s.CatchUp(f.profile.ID, bbc.ID, start.UnixMilli(), start.Add(90*time.Minute).UnixMilli())
	f.ok(t, err)
	tokyo := start.In(time.FixedZone("", 9*3600)).Format("2006-01-02:15-04")
	if want := "/timeshift/kevin/p4ss%20word/90/" + tokyo + "/101.ts"; !strings.HasSuffix(past.URL, want) {
		t.Errorf("catch-up = %q, want suffix %q", past.URL, want)
	}

	// A rename keeps the channel's id, so favourites survive it.
	x.mu.Lock()
	x.name = "BBC One HD"
	x.formats = `"m3u8"`
	x.mu.Unlock()
	f.ok(t, s.Refresh(f.profile.ID, src.ID))
	f.waitIdle(t, src.ID)
	renamed, err := s.Channels(f.profile.ID, src.ID)
	f.ok(t, err)
	if renamed[0].ID != bbc.ID || renamed[0].Name != "BBC One HD" {
		t.Errorf("after a rename: %+v, was %+v", renamed[0], bbc)
	}
	live, err = s.Stream(f.profile.ID, bbc.ID)
	f.ok(t, err)
	if !strings.HasSuffix(live.URL, "/101.m3u8") {
		t.Errorf("m3u8-only account streams %q", live.URL)
	}

	// Nothing of the login is in the store's file.
	saved, err := os.ReadFile(path)
	f.ok(t, err)
	for _, secret := range []string{xtreamPassword, "p4ss", "player_api", "xmltv", "/live/"} {
		if bytes.Contains(saved, []byte(secret)) {
			t.Errorf("the store file holds %q", secret)
		}
	}

	f.ok(t, s.RemoveSource(f.profile.ID, src.ID))
	if f.keys.len() != 0 {
		t.Error("removing the source left its login in the keychain")
	}
}

func TestCatchUpKinds(t *testing.T) {
	start := time.Date(2026, 12, 26, 20, 5, 0, 0, time.UTC)
	stop := start.Add(time.Hour)
	now := start.Add(3 * time.Hour)
	const u, e, n = "1798315500", "1798319100", "1798326300"
	for _, c := range []struct{ name, attrs, url, want string }{
		{"default", `catchup="default" catchup-source="http://h/a?s={utc}&e={utcend}&x=${start}-${end}&d={duration:60}&o=${offset}&f={Y}{m}{d}{H}{M}{S}&g={utc:Y-m-d}" catchup-days="2"`,
			"http://h/live.ts", "http://h/a?s=" + u + "&e=" + e + "&x=" + u + "-" + e + "&d=60&o=10800&f=20261226200500&g=2026-12-26"},
		{"append", `catchup-type="append" catchup-source="?from={start}&to={end}" tvg-rec="2"`,
			"http://h/live.m3u8?token=1", "http://h/live.m3u8?token=1&from=" + u + "&to=" + e},
		{"shift", `catchup="shift" catchup-days="2"`,
			"http://h/live.ts", "http://h/live.ts?utc=" + u + "&lutc=" + n},
		{"flussonic", `catchup="flussonic" catchup-days="2"`,
			"http://h/ch/index.m3u8?token=1", "http://h/ch/index-" + u + "-3600.m3u8?token=1"},
		{"fs mpegts", `catchup="fs" catchup-days="2"`,
			"http://h/ch/mpegts?token=1", "http://h/ch/timeshift_abs-" + u + ".ts?token=1"},
		{"xc", `catchup="xc" catchup-days="2"`,
			"http://h:80/live/u/p/7.ts", "http://h:80/timeshift/u/p/60/2026-12-26:20-05/7.ts"},
		{"unknown kind", `catchup="vod" catchup-days="2"`, "http://h/live.ts", ""},
		{"unknown placeholder", `catchup="default" catchup-source="http://h/{catchup-id}"`, "http://h/live.ts", ""},
		{"not an xtream link", `catchup="xc" catchup-days="2"`, "http://h/live.ts", ""},
		{"not a flussonic link", `catchup="flussonic" catchup-days="2"`, "http://h/ch/stream", ""},
		{"no kind", `tvg-rec="3"`, "http://h/live.ts", ""},
	} {
		p, err := ParsePlaylist(strings.NewReader("#EXTM3U\n#EXTINF:-1 " + c.attrs + ",A\n" + c.url + "\n"))
		if err != nil {
			t.Fatal(err)
		}
		entry := p.Entries[0]
		if c.want == "" {
			if entry.CatchUp != "" || entry.CatchUpDays != 0 {
				t.Errorf("%s: kept %d days of %q", c.name, entry.CatchUpDays, entry.CatchUp)
			}
			continue
		}
		got, ok := fillCatchUp(entry.CatchUp, start, stop, now, time.UTC)
		if !ok || got != c.want || entry.CatchUpDays != 2 {
			t.Errorf("%s: %d days, %q, want %q", c.name, entry.CatchUpDays, got, c.want)
		}
	}

	// The header's catch-up covers entries that don't say otherwise.
	p, err := ParsePlaylist(strings.NewReader("#EXTM3U catchup=\"shift\" catchup-days=\"5\"\n" +
		"#EXTINF:-1,A\nhttp://h/a.ts\n#EXTINF:-1 catchup-days=\"0\",B\nhttp://h/b.ts\n"))
	if err != nil {
		t.Fatal(err)
	}
	if p.Entries[0].CatchUpDays != 5 || p.Entries[1].CatchUpDays != 0 {
		t.Errorf("days = %d, %d, want 5, 0", p.Entries[0].CatchUpDays, p.Entries[1].CatchUpDays)
	}
}

func TestCatchUpWindow(t *testing.T) {
	f, s, _, in := newXtream(t)
	added, err := s.AddSource(in)
	f.ok(t, err)
	f.waitIdle(t, added.ID)
	channels, err := s.Channels(f.profile.ID, added.ID)
	f.ok(t, err)
	bbc, itv := channels[0].ID, channels[1].ID
	try := func(profile uint64, channel string, ago time.Duration) error {
		start := f.now().Add(-ago)
		_, err := s.CatchUp(profile, channel, start.UnixMilli(), start.Add(time.Hour).UnixMilli())
		return err
	}
	f.ok(t, try(f.profile.ID, bbc, 10*time.Minute)) // still on air
	f.ok(t, try(f.profile.ID, bbc, 71*time.Hour))
	f.codeIs(t, try(f.profile.ID, bbc, 73*time.Hour), CodeNoCatchUp) // older than 3 days
	f.codeIs(t, try(f.profile.ID, bbc, -time.Minute), CodeNoCatchUp) // not started
	f.codeIs(t, try(f.profile.ID, itv, time.Hour), CodeNoCatchUp)    // not recorded
	f.codeIs(t, try(f.profile.ID, added.ID+":000000000000", time.Hour), CodeNoCatchUp)
	other, err := f.db.CreateProfile(store.Profile{Name: "Sam"})
	f.ok(t, err)
	f.codeIs(t, try(other.ID, bbc, time.Hour), CodeNoCatchUp)
	f.ok(t, f.db.SetKids(f.profile.ID, true))
	f.codeIs(t, try(f.profile.ID, bbc, time.Hour), CodeNoCatchUp)
}
