// Package markers finds where a film's or episode's intro, recap and
// credits are (#69), from two community databases of skip times, read without
// a key: IntroDB (introdb.app) by IMDb id, and AniSkip (aniskip.com) for
// anime by MyAnimeList id. The player's own chapters, read from the file in
// the frontend, come first; these are for files without them. IntroDB answers
// browsers from its own site only (CORS), so Go asks them. See ADR-0039,
// "Skip intro and credits (#69)".
package markers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/k22i/Peli/internal/animelist"
	"github.com/k22i/Peli/internal/store"
)

// Segment kinds.
const (
	KindIntro   = "intro"
	KindRecap   = "recap"
	KindCredits = "credits"
)

// Segment is a part of the file to skip, in seconds from its start.
type Segment struct {
	Kind  string  `json:"kind"`
	Start float64 `json:"start"`
	End   float64 `json:"end"`
}

// Title names a film, or a series' episode, by IMDb id ("tt0903747").
// Season and Episode are 0 for a film.
type Title struct {
	IMDbID  string `json:"imdbId"`
	Season  int    `json:"season"`
	Episode int    `json:"episode"`
	// KitsuID names an anime entry, whose episodes count from 1 and have no
	// season; 0 for none. AniSkip answers for these.
	KitsuID int `json:"kitsuId,omitempty"`
	// AniListID names an anime entry the list has no Kitsu id for, as
	// Peli's AniList addon then does; counted like KitsuID.
	AniListID int `json:"anilistId,omitempty"`
}

var animeVideo = regexp.MustCompile(`^(kitsu|anilist):(\d{1,9})(?::(\d{1,5}))?$`)

// AnimeTitle is the Title of an anime video id: "kitsu:7442:3" or
// "anilist:21:3" for an episode, "kitsu:7442" for a film.
func AnimeTitle(videoID string) (Title, bool) {
	m := animeVideo.FindStringSubmatch(videoID)
	if m == nil {
		return Title{}, false
	}
	// The pattern keeps both numbers small; a film's missing episode is 0.
	id, _ := strconv.Atoi(m[2])
	episode, _ := strconv.Atoi(m[3])
	if strings.EqualFold(m[1], "kitsu") {
		return Title{KitsuID: id, Episode: episode}, true
	}
	return Title{AniListID: id, Episode: episode}, true
}

// Anime is the anime list (internal/animelist), which names the MyAnimeList
// entry a title plays and the episode within it. It doesn't download the list
// where the device wouldn't (mobile data on iOS).
type Anime interface {
	MAL(ctx context.Context, ref animelist.Ref) (mal, episode int, ok bool)
}

// Settings is where the service reads whether it may ask IntroDB and AniSkip:
// the store's device settings.
type Settings interface {
	DeviceSettings() (store.DeviceSettings, error)
}

// ErrUnavailable means IntroDB or AniSkip couldn't be reached, was rate
// limiting, or answered with something other than its JSON.
var ErrUnavailable = errors.New("markers: skip times unavailable")

// MaxWait caps one lookup: the skip button can do without it.
const MaxWait = 10 * time.Second

// DefaultBase is IntroDB's API, and aniSkipBase AniSkip's.
const (
	DefaultBase = "https://api.introdb.app"
	aniSkipBase = "https://api.aniskip.com"
)

var imdbID = regexp.MustCompile(`^tt\d{1,10}$`)

// Service is the Wails service the player screen asks for a title's
// segments.
type Service struct {
	base      string
	aniSkip   string
	userAgent string
	http      *http.Client
	// settings are nil until UseSettings: lookups stay on.
	settings Settings
	// anime is nil until UseAnime: AniSkip is then not asked.
	anime Anime
}

// NewService returns a Service that asks IntroDB and AniSkip, sending version
// in its User-Agent.
func NewService(version string) *Service {
	return &Service{
		base:      DefaultBase,
		aniSkip:   aniSkipBase,
		userAgent: fmt.Sprintf("Peli/%s (+https://github.com/k22i/Peli)", version),
		http:      &http.Client{Timeout: MaxWait},
	}
}

// UseSettings has the service ask only while the device's settings allow it.
// It isn't a method, so Wails doesn't bind it.
func UseSettings(s *Service, settings Settings) { s.settings = settings }

// UseAnime has the service ask AniSkip for the anime the list knows. It isn't
// a method, so Wails doesn't bind it.
func UseAnime(s *Service, anime Anime) { s.anime = anime }

// Segments returns title's intro, recap and credits: AniSkip's for an anime
// entry (KitsuID or AniListID), else IntroDB's by IMDb id, or, where IntroDB
// has none and the anime list says the season is an anime entry, AniSkip's.
// None when neither has any, when the title names neither, or when lookups are
// turned off in Settings.
func (s *Service) Segments(ctx context.Context, title Title) ([]Segment, error) {
	if title.Season < 0 || title.Episode < 0 || !s.allowed() {
		return []Segment{}, nil
	}
	if title.IMDbID == "" {
		if title.KitsuID <= 0 && title.AniListID <= 0 {
			return []Segment{}, nil
		}
		return s.fromAniSkip(ctx, animelist.Ref{Kitsu: title.KitsuID, AniList: title.AniListID, Episode: title.Episode})
	}
	if !imdbID.MatchString(title.IMDbID) {
		return []Segment{}, nil
	}
	found, err := s.fromIntroDB(ctx, title)
	// Season 0 with an episode is a special, which the list can't place.
	if err != nil || len(found) > 0 || (title.Season == 0 && title.Episode != 0) {
		return found, err
	}
	return s.fromAniSkip(ctx, animelist.Ref{IMDb: title.IMDbID, Season: title.Season, Episode: title.Episode})
}

func (s *Service) fromIntroDB(ctx context.Context, title Title) ([]Segment, error) {
	query := url.Values{"imdb_id": {title.IMDbID}}
	if title.Season == 0 && title.Episode == 0 {
		query.Set("is_movie", "true")
	} else {
		query.Set("season", strconv.Itoa(title.Season))
		query.Set("episode", strconv.Itoa(title.Episode))
	}
	var body answer
	if err := s.get(ctx, s.base+"/segments?"+query.Encode(), &body); err != nil {
		return nil, err
	}
	return body.segments(), nil
}

func (s *Service) fromAniSkip(ctx context.Context, ref animelist.Ref) ([]Segment, error) {
	if s.anime == nil {
		return []Segment{}, nil
	}
	mal, episode, ok := s.anime.MAL(ctx, ref)
	if !ok {
		return []Segment{}, nil
	}
	// episodeLength=0 asks for every submission, whatever the file's length;
	// the frontend keeps the times inside the file.
	query := url.Values{"types[]": {"op", "ed", "mixed-op", "mixed-ed", "recap"}, "episodeLength": {"0"}}
	var body skipTimes
	if err := s.get(ctx, fmt.Sprintf("%s/v2/skip-times/%d/%d?%s", s.aniSkip, mal, episode, query.Encode()), &body); err != nil {
		return nil, err
	}
	return body.segments(), nil
}

// get decodes the JSON at address into body; a 404, which both say for a
// title they have nothing for, leaves body empty.
func (s *Service) get(ctx context.Context, address string, body any) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, address, nil)
	if err != nil {
		return err
	}
	req.Header.Set("User-Agent", s.userAgent)
	req.Header.Set("Accept", "application/json")
	res, err := s.http.Do(req)
	if err != nil {
		// Not %w of err itself: it quotes the address, and so what's playing.
		var failed *url.Error
		if errors.As(err, &failed) {
			err = failed.Err
		}
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	defer res.Body.Close()
	switch {
	case res.StatusCode == http.StatusNotFound:
		return nil
	case res.StatusCode != http.StatusOK:
		return fmt.Errorf("%w: HTTP %d", ErrUnavailable, res.StatusCode)
	}
	if err := json.NewDecoder(io.LimitReader(res.Body, 64<<10)).Decode(body); err != nil {
		return fmt.Errorf("%w: %w", ErrUnavailable, err)
	}
	return nil
}

func (s *Service) allowed() bool {
	if s.settings == nil {
		return true
	}
	d, err := s.settings.DeviceSettings()
	if err != nil {
		slog.Warn("markers: device settings unread", "error", err)
		return false
	}
	return d.SkipTimesOnline
}

// answer is IntroDB's GET /segments. A segment it has no times for is null.
// Its "outro" is the end credits; "post_credits", a scene after them, is
// for watching, so it isn't skipped.
type answer struct {
	Intro *times `json:"intro"`
	Recap *times `json:"recap"`
	Outro *times `json:"outro"`
}

type times struct {
	Start float64 `json:"start_sec"`
	End   float64 `json:"end_sec"`
}

func (a answer) segments() []Segment {
	out := []Segment{}
	for _, part := range []struct {
		kind string
		t    *times
	}{{KindRecap, a.Recap}, {KindIntro, a.Intro}, {KindCredits, a.Outro}} {
		if part.t != nil && part.t.Start >= 0 && part.t.End > part.t.Start {
			out = append(out, Segment{Kind: part.kind, Start: part.t.Start, End: part.t.End})
		}
	}
	return out
}

// skipTimes is AniSkip's GET /v2/skip-times/{malId}/{episode}.
type skipTimes struct {
	Results []struct {
		Type     string `json:"skipType"`
		Interval struct {
			Start float64 `json:"startTime"`
			End   float64 `json:"endTime"`
		} `json:"interval"`
	} `json:"results"`
}

// segments keeps the first of each kind, in IntroDB's order. A "mixed"
// opening or ending has story over it, but is still the one to skip.
func (t skipTimes) segments() []Segment {
	out := []Segment{}
	for _, part := range []struct {
		kind  string
		types []string
	}{{KindRecap, []string{"recap"}}, {KindIntro, []string{"op", "mixed-op"}}, {KindCredits, []string{"ed", "mixed-ed"}}} {
		for _, r := range t.Results {
			if slices.Contains(part.types, r.Type) && r.Interval.Start >= 0 && r.Interval.End > r.Interval.Start {
				out = append(out, Segment{Kind: part.kind, Start: r.Interval.Start, End: r.Interval.End})
				break
			}
		}
	}
	return out
}
