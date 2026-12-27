package markers

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"reflect"
	"slices"
	"testing"

	"github.com/k22i/Peli/internal/animelist"
	"github.com/k22i/Peli/internal/store"
)

// IntroDB's answers, as recorded on 2026-10-31: Breaking Bad's S2E3 (intro
// and credits), and a film with credits, a post-credits scene, and an
// "intro" someone put after the credits.
const (
	episode = `{"imdb_id":"tt0903747","media_type":"tv","is_movie":false,"season":2,"episode":3,
		"intro":{"start_sec":216,"end_sec":232,"start_ms":216000,"end_ms":232000,"confidence":1,"submission_count":1,"updated_at":"2026-04-08T18:47:54.773Z"},
		"recap":null,
		"outro":{"start_sec":2770,"end_sec":2828,"start_ms":2770000,"end_ms":2828000,"confidence":1,"submission_count":1,"updated_at":"2026-04-14T12:26:10.078Z"},
		"post_credits":null,"no_intro":false,"no_recap":false,"no_outro":false}`
	film = `{"imdb_id":"tt0371746","media_type":"movie","is_movie":true,"season":0,"episode":0,
		"intro":{"start_sec":7512,"end_sec":7545,"start_ms":7512000,"end_ms":7545000,"confidence":1,"submission_count":1,"updated_at":"2026-09-16T13:13:26.441Z"},
		"recap":null,
		"outro":{"start_sec":7038,"end_sec":7540,"start_ms":7038000,"end_ms":7540000,"confidence":1,"submission_count":1,"updated_at":"2026-09-12T20:55:48.377Z"},
		"post_credits":{"start_sec":7540,"end_sec":7580,"start_ms":7540000,"end_ms":7580000,"confidence":1,"submission_count":1,"updated_at":"2026-09-12T21:02:11.302Z"},
		"no_intro":false,"no_recap":false,"no_outro":false}`
)

type settings struct{ online bool }

func (s settings) DeviceSettings() (store.DeviceSettings, error) {
	return store.DeviceSettings{SkipTimesOnline: s.online}, nil
}

// introDB answers GET /segments with answers by query, 404 for the rest,
// and keeps every query it was asked.
func introDB(t *testing.T, answers map[string]string) (*Service, *[]string) {
	t.Helper()
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.RawQuery)
		if r.URL.Path != "/segments" || r.Header.Get("User-Agent") == "" {
			http.Error(w, `{"error":"bad request"}`, http.StatusBadRequest)
			return
		}
		body, ok := answers[r.URL.RawQuery]
		if !ok {
			http.Error(w, `{"error":"not found"}`, http.StatusNotFound)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	s := NewService("test")
	s.base = server.URL
	return s, &asked
}

func TestSegments(t *testing.T) {
	s, _ := introDB(t, map[string]string{
		"episode=3&imdb_id=tt0903747&season=2": episode,
		"imdb_id=tt0371746&is_movie=true":      film,
	})
	for name, test := range map[string]struct {
		title Title
		want  []Segment
	}{
		"an episode": {Title{IMDbID: "tt0903747", Season: 2, Episode: 3}, []Segment{
			{Kind: KindIntro, Start: 216, End: 232}, {Kind: KindCredits, Start: 2770, End: 2828},
		}},
		// The scene after the credits is for watching. Its "intro" after
		// them is as IntroDB has it; the frontend drops it.
		"a film": {Title{IMDbID: "tt0371746"}, []Segment{
			{Kind: KindIntro, Start: 7512, End: 7545}, {Kind: KindCredits, Start: 7038, End: 7540},
		}},
		"unknown": {Title{IMDbID: "tt0903747", Season: 9, Episode: 1}, []Segment{}},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := s.Segments(context.Background(), test.title)
			if err != nil || !reflect.DeepEqual(got, test.want) {
				t.Fatalf("Segments = %+v, %v; want %+v", got, err, test.want)
			}
		})
	}
}

func TestSegmentsAsksNothingForOtherIDs(t *testing.T) {
	s, asked := introDB(t, nil)
	for _, title := range []Title{
		{IMDbID: "kitsu:7442", Episode: 1},
		{IMDbID: "tt0903747&season=1", Season: 1, Episode: 1},
		{IMDbID: "tt0903747", Season: -1, Episode: 1},
	} {
		got, err := s.Segments(context.Background(), title)
		if err != nil || len(got) != 0 {
			t.Errorf("Segments(%+v) = %+v, %v; want none", title, got, err)
		}
	}
	if len(*asked) != 0 {
		t.Errorf("asked IntroDB %q", *asked)
	}
}

func TestSegmentsFollowSettings(t *testing.T) {
	s, asked := introDB(t, map[string]string{"episode=3&imdb_id=tt0903747&season=2": episode})
	title := Title{IMDbID: "tt0903747", Season: 2, Episode: 3}

	UseSettings(s, settings{online: false})
	if got, err := s.Segments(context.Background(), title); err != nil || len(got) != 0 || len(*asked) != 0 {
		t.Fatalf("turned off: Segments = %+v, %v after %d requests; want none and none", got, err, len(*asked))
	}
	UseSettings(s, settings{online: true})
	if got, err := s.Segments(context.Background(), title); err != nil || len(got) != 2 {
		t.Fatalf("turned on: Segments = %+v, %v", got, err)
	}
}

func TestSegmentsUnavailable(t *testing.T) {
	for name, status := range map[string]int{"rate limited": http.StatusTooManyRequests, "down": http.StatusBadGateway} {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(status)
			}))
			defer server.Close()
			s := NewService("test")
			s.base = server.URL
			_, err := s.Segments(context.Background(), Title{IMDbID: "tt0903747", Season: 1, Episode: 1})
			if !errors.Is(err, ErrUnavailable) {
				t.Fatalf("err = %v; want ErrUnavailable", err)
			}
		})
	}
}

// AniSkip's answer for Fullmetal Alchemist: Brotherhood, episode 1, as
// recorded on 2026-12-27, with a recap and a mixed ending added.
const aniSkipped = `{"found":true,"results":[
	{"interval":{"startTime":1349.903,"endTime":1474},"skipType":"mixed-ed","skipId":"473e6917","episodeLength":1474.692},
	{"interval":{"startTime":58.642,"endTime":148.642},"skipType":"op","skipId":"067cdb2a","episodeLength":1469.6349},
	{"interval":{"startTime":0,"endTime":40},"skipType":"recap","skipId":"x","episodeLength":1469}],
	"message":"Successfully found skip times","statusCode":200}`

func animeSegments() []Segment {
	return []Segment{
		{Kind: KindRecap, Start: 0, End: 40},
		{Kind: KindIntro, Start: 58.642, End: 148.642},
		{Kind: KindCredits, Start: 1349.903, End: 1474},
	}
}

// withAniSkip adds a fake AniSkip and an anime list to s: Kitsu 3936 is MAL
// 5114, AniList 999001 is MAL 77, and tt2560140 is one show with an entry a
// season, the third split into two cours.
func withAniSkip(t *testing.T, s *Service, answers map[string]string) *[]string {
	t.Helper()
	var asked []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.URL.Path)
		if got := r.URL.Query()["types[]"]; len(got) != 5 || r.URL.Query().Get("episodeLength") != "0" {
			http.Error(w, `{"statusCode":400}`, http.StatusBadRequest)
			return
		}
		body, ok := answers[r.URL.Path]
		if !ok {
			w.WriteHeader(http.StatusNotFound)
			_, _ = w.Write([]byte(`{"found":false,"results":[],"statusCode":404}`))
			return
		}
		_, _ = w.Write([]byte(body))
	}))
	t.Cleanup(server.Close)
	s.aniSkip = server.URL
	one, three := 1, 3
	UseAnime(s, animelist.FromEntries([]animelist.Entry{
		{AniList: 5114, Kitsu: 3936, MAL: 5114},
		{AniList: 999001, MAL: 77},
		{AniList: 1, MAL: 16498, IMDb: []string{"tt2560140"}, Season: &one, Type: "TV"},
		{AniList: 2, MAL: 35760, IMDb: []string{"tt2560140"}, Season: &three, Type: "TV"},
		{AniList: 3, MAL: 38524, IMDb: []string{"tt2560140"}, Season: &three, Offset: 12, Type: "TV"},
	}))
	return &asked
}

func TestAnimeSegments(t *testing.T) {
	for name, test := range map[string]struct {
		title   Title
		introDB int
		aniSkip []string
		want    []Segment
	}{
		"by Kitsu id":          {Title{KitsuID: 3936, Episode: 1}, 0, []string{"/v2/skip-times/5114/1"}, animeSegments()},
		"a film is episode 1":  {Title{KitsuID: 3936}, 0, []string{"/v2/skip-times/5114/1"}, animeSegments()},
		"by AniList id":        {Title{AniListID: 999001, Episode: 2}, 0, []string{"/v2/skip-times/77/2"}, []Segment{}},
		"not in the list":      {Title{KitsuID: 1, Episode: 1}, 0, nil, []Segment{}},
		"a later season":       {Title{IMDbID: "tt2560140", Season: 3, Episode: 5}, 1, []string{"/v2/skip-times/35760/5"}, animeSegments()},
		"its second cour":      {Title{IMDbID: "tt2560140", Season: 3, Episode: 15}, 1, []string{"/v2/skip-times/38524/3"}, []Segment{}},
		"a season with no one": {Title{IMDbID: "tt2560140", Season: 2, Episode: 1}, 1, nil, []Segment{}},
		"a special":            {Title{IMDbID: "tt2560140", Episode: 1}, 1, nil, []Segment{}},
		"not anime":            {Title{IMDbID: "tt0903747", Season: 9, Episode: 1}, 1, nil, []Segment{}},
		"IntroDB first": {Title{IMDbID: "tt2560140", Season: 1, Episode: 1}, 1, nil, []Segment{
			{Kind: KindIntro, Start: 216, End: 232}, {Kind: KindCredits, Start: 2770, End: 2828},
		}},
	} {
		t.Run(name, func(t *testing.T) {
			s, introAsked := introDB(t, map[string]string{"episode=1&imdb_id=tt2560140&season=1": episode})
			asked := withAniSkip(t, s, map[string]string{
				"/v2/skip-times/5114/1":  aniSkipped,
				"/v2/skip-times/35760/5": aniSkipped,
			})
			got, err := s.Segments(context.Background(), test.title)
			if err != nil || !reflect.DeepEqual(got, test.want) {
				t.Fatalf("Segments = %+v, %v; want %+v", got, err, test.want)
			}
			if len(*introAsked) != test.introDB || !slices.Equal(*asked, test.aniSkip) {
				t.Errorf("asked IntroDB %q and AniSkip %q", *introAsked, *asked)
			}
		})
	}
}

func TestAniSkipFollowsSettings(t *testing.T) {
	s, _ := introDB(t, nil)
	asked := withAniSkip(t, s, map[string]string{"/v2/skip-times/5114/1": aniSkipped})
	UseSettings(s, settings{online: false})
	got, err := s.Segments(context.Background(), Title{KitsuID: 3936, Episode: 1})
	if err != nil || len(got) != 0 || len(*asked) != 0 {
		t.Fatalf("Segments = %+v, %v, asked %q; want nothing asked", got, err, *asked)
	}
}

func TestAniSkipUnavailable(t *testing.T) {
	for name, status := range map[string]int{"rate limited": http.StatusTooManyRequests, "down": http.StatusBadGateway} {
		t.Run(name, func(t *testing.T) {
			s, _ := introDB(t, nil)
			withAniSkip(t, s, nil)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
				w.WriteHeader(status)
			}))
			defer server.Close()
			s.aniSkip = server.URL
			for _, title := range []Title{{KitsuID: 3936, Episode: 1}, {IMDbID: "tt2560140", Season: 1, Episode: 1}} {
				if _, err := s.Segments(context.Background(), title); !errors.Is(err, ErrUnavailable) {
					t.Errorf("Segments(%+v) err = %v; want ErrUnavailable", title, err)
				}
			}
		})
	}
}

func TestAnimeTitle(t *testing.T) {
	for id, want := range map[string]Title{
		"kitsu:7442:3": {KitsuID: 7442, Episode: 3},
		"kitsu:7442":   {KitsuID: 7442},
		"anilist:21:5": {AniListID: 21, Episode: 5},
		"tt0903747":    {},
		"kitsu:x:1":    {},
	} {
		if got, ok := AnimeTitle(id); got != want || ok != (want != Title{}) {
			t.Errorf("AnimeTitle(%q) = %+v, %v; want %+v", id, got, ok, want)
		}
	}
}
