// Package anilistaddon is Peli's AniList addon (#108, ADR-0045): a Stremio
// addon that runs inside the app at peli://anilist/manifest.json and serves
// AniList's lists and details for anime. internal/addons answers the
// webview's requests for it with Handler.
//
// Stream addons only take Kitsu and IMDb ids for anime, so titles carry the
// Kitsu id internal/animelist maps them to, and an anilist: id only when
// there's none. Episode titles and thumbnails come from Kitsu's public API.
package anilistaddon

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"net/url"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/time/rate"

	"github.com/k22i/Peli/internal/anilist"
	"github.com/k22i/Peli/internal/animelist"
)

// Name is the addon's host: peli://anilist/….
const Name = "anilist"

// KitsuURL is Kitsu's public API.
const KitsuURL = "https://kitsu.app/api/edge"

// How long answers are kept. Lists move slowly, and AniList allows about 90
// requests a minute (30 while degraded).
const (
	catalogTTL = 30 * time.Minute
	metaTTL    = 6 * time.Hour
	cacheCap   = 1000
	// A list answered before the anime list was there (#128).
	unmappedTTL = time.Minute
)

// waitForList is whether a catalog waits for the anime list's first
// download to map AniList ids to Kitsu's: on the desktop, not on a phone,
// where the first visit to the Anime tab may be on mobile data (#128).
var waitForList = runtime.GOOS != "ios"

// cacheMaxBytes caps total marshaled JSON bytes held in the in-memory cache.
var cacheMaxBytes = map[bool]int{false: 24 << 20, true: 6 << 20}[runtime.GOOS == "ios"]

// burst is how many AniList requests go at once before the limiter spaces
// them: a Home page's rows on the desktop. A phone asks fewer at a time
// (#128), so a burst of tab switches doesn't use up AniList's minute.
var burst = map[bool]int{false: 10, true: 4}[runtime.GOOS == "ios"]

// Addon answers the addon's requests.
type Addon struct {
	anilist *anilist.Client
	list    *animelist.List
	kitsu   string
	http    *http.Client
	version string
	now     func() time.Time

	limit *rate.Limiter

	mu         sync.Mutex
	cache      map[string]cached
	cacheBytes int
	inflight   map[string]*inflightCall
	blocked    time.Time // AniList said to wait until then
}

type cached struct {
	body    []byte
	expires time.Time
}

type inflightCall struct {
	done chan struct{}
	body []byte
	err  error
}

// New returns the addon, asking AniList through client, mapping ids with
// list and reading episodes from Kitsu's API at kitsu.
func New(client *anilist.Client, list *animelist.List, kitsu, version string) *Addon {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = 32
	transport.MaxIdleConnsPerHost = 8
	return &Addon{
		anilist: client, list: list, kitsu: strings.TrimRight(kitsu, "/"),
		http: &http.Client{Timeout: 20 * time.Second, Transport: transport}, version: version, now: time.Now,
		// About 85 a minute at most, in bursts (burst).
		limit:    rate.NewLimiter(rate.Every(700*time.Millisecond), burst),
		cache:    map[string]cached{},
		inflight: map[string]*inflightCall{},
	}
}

var (
	errNotFound = errors.New("anilistaddon: not found")
	errBusy     = errors.New("anilistaddon: AniList asked to wait")
)

// ServeHTTP answers manifest, catalog and meta requests.
func (a *Addon) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	parts := strings.Split(strings.Trim(r.URL.EscapedPath(), "/"), "/")
	for i, p := range parts {
		if u, err := url.PathUnescape(p); err == nil {
			parts[i] = u
		}
	}
	last := len(parts) - 1
	parts[last] = strings.TrimSuffix(parts[last], ".json")

	switch {
	case len(parts) == 1 && parts[0] == "manifest":
		writeJSON(w, http.StatusOK, a.manifest())
	case parts[0] == "catalog" && (len(parts) == 3 || len(parts) == 4):
		extra := url.Values{}
		if len(parts) == 4 {
			extra, _ = url.ParseQuery(parts[3])
		}
		ttl := catalogTTL
		if a.list != nil && !waitForList && !a.list.Peek() {
			// Ids made without the anime list: ask again soon, for Kitsu's.
			ttl = unmappedTTL
		}
		a.serveCached(w, r.Context(), r.URL.EscapedPath(), ttl, func(ctx context.Context) (any, error) {
			return a.catalog(ctx, parts[1], parts[2], extra)
		})
	case parts[0] == "meta" && len(parts) == 3:
		a.serveCached(w, r.Context(), r.URL.EscapedPath(), metaTTL, func(ctx context.Context) (any, error) {
			return a.meta(ctx, parts[1], parts[2])
		})
	default:
		http.NotFound(w, r)
	}
}

// serveCached answers from the cache, or from answer, keeping what it gives.
// Concurrent misses for the same key share one in-flight call.
func (a *Addon) serveCached(w http.ResponseWriter, ctx context.Context, key string, ttl time.Duration, answer func(context.Context) (any, error)) {
	now := a.now()
	a.mu.Lock()
	if hit, ok := a.cache[key]; ok && now.Before(hit.expires) {
		a.mu.Unlock()
		writeRaw(w, http.StatusOK, hit.body)
		return
	}
	if a.inflight == nil {
		a.inflight = map[string]*inflightCall{}
	}
	if call, ok := a.inflight[key]; ok {
		a.mu.Unlock()
		select {
		case <-call.done:
			if call.err != nil {
				writeAddonError(w, ctx, call.err)
				return
			}
			writeRaw(w, http.StatusOK, call.body)
		case <-ctx.Done():
			writeAddonError(w, ctx, ctx.Err())
		}
		return
	}
	call := &inflightCall{done: make(chan struct{})}
	a.inflight[key] = call
	a.mu.Unlock()

	v, err := answer(ctx)
	var body []byte
	if err == nil {
		body, err = json.Marshal(v)
	}
	call.body = body
	call.err = err

	a.mu.Lock()
	delete(a.inflight, key)
	if err == nil {
		if prev, ok := a.cache[key]; ok {
			a.cacheBytes -= len(prev.body)
		}
		if len(a.cache) >= cacheCap || a.cacheBytes+len(body) > cacheMaxBytes {
			for k, c := range a.cache {
				if !now.Before(c.expires) {
					a.cacheBytes -= len(c.body)
					delete(a.cache, k)
				}
			}
			if len(a.cache) >= cacheCap || a.cacheBytes+len(body) > cacheMaxBytes {
				type entry struct {
					key     string
					expires time.Time
					size    int
				}
				entries := make([]entry, 0, len(a.cache))
				for k, c := range a.cache {
					entries = append(entries, entry{key: k, expires: c.expires, size: len(c.body)})
				}
				sort.Slice(entries, func(i, j int) bool {
					return entries[i].expires.Before(entries[j].expires)
				})
				targetCount := cacheCap - max(1, cacheCap/4)
				targetBytes := cacheMaxBytes - max(len(body), cacheMaxBytes/4)
				for _, e := range entries {
					if len(a.cache) <= targetCount && a.cacheBytes <= targetBytes {
						break
					}
					a.cacheBytes -= e.size
					delete(a.cache, e.key)
				}
			}
		}
		a.cache[key] = cached{body: body, expires: now.Add(ttl)}
		a.cacheBytes += len(body)
	}
	close(call.done)
	a.mu.Unlock()

	if err != nil {
		writeAddonError(w, ctx, err)
		return
	}
	writeRaw(w, http.StatusOK, body)
}

// ClearCache drops cached responses under memory pressure.
func (a *Addon) ClearCache() {
	a.mu.Lock()
	clear(a.cache)
	a.cacheBytes = 0
	a.mu.Unlock()
}

// CloseIdleConnections drops idle pooled HTTP connections.
func (a *Addon) CloseIdleConnections() {
	if a.http != nil {
		a.http.CloseIdleConnections()
	}
}

func writeAddonError(w http.ResponseWriter, ctx context.Context, err error) {
	var limited *anilist.RateLimited
	switch {
	case errors.Is(err, errNotFound), errors.Is(err, anilist.ErrNotFound):
		writeJSON(w, http.StatusNotFound, map[string]string{"error": "not found"})
	case errors.As(err, &limited), errors.Is(err, errBusy):
		writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "AniList asked Peli to wait"})
	default:
		if ctx.Err() == nil {
			slog.Warn("anilistaddon: request failed", "error", err)
		}
		writeJSON(w, http.StatusBadGateway, map[string]string{"error": "AniList didn't answer"})
	}
}

// query asks AniList, within the rate limit, and waits out a 429 by
// answering busy until AniList's Retry-After has passed.
func (a *Addon) query(ctx context.Context, query string, variables map[string]any, out any) error {
	a.mu.Lock()
	blocked := a.now().Before(a.blocked)
	a.mu.Unlock()
	if blocked {
		return errBusy
	}
	if err := a.limit.Wait(ctx); err != nil {
		return err
	}
	err := a.anilist.Public(ctx, query, variables, out)
	var limited *anilist.RateLimited
	if errors.As(err, &limited) {
		a.mu.Lock()
		a.blocked = a.now().Add(limited.RetryAfter)
		a.mu.Unlock()
	}
	return err
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	body, _ := json.Marshal(v)
	writeRaw(w, status, body)
}

func writeRaw(w http.ResponseWriter, status int, body []byte) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_, _ = w.Write(body)
}
