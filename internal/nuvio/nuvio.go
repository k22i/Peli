// Package nuvio talks to a Nuvio backend: api.nuvio.tv or a self-hosted one
// (ADR-0004). It is plain HTTP to Supabase's Auth and PostgREST endpoints, in
// Go so that tokens never reach the webview and refresh can happen in one
// place (ADR-0008). Every call to the backend goes through this package; the
// sync module (#28) builds on it.
//
// The backend's key is not a secret: it is read at runtime from
// GET /.well-known/nuvio, never built in, unless the user gives one for their
// own server (#34, server.go).
package nuvio

import (
	"bytes"
	"cmp"
	"context"
	crand "crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/rand/v2"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"time"
)

// DefaultURL is Nuvio's hosted backend.
const DefaultURL = "https://api.nuvio.tv"

var (
	// ErrInvalidCredentials means the email or password is wrong.
	ErrInvalidCredentials = errors.New("nuvio: wrong email or password")
	// ErrRateLimited means the backend answered 429 on every attempt.
	ErrRateLimited = errors.New("nuvio: too many requests")
	// ErrUnreachable means the backend couldn't be reached: no network, DNS
	// or a timeout.
	ErrUnreachable = errors.New("nuvio: backend unreachable")
	// ErrUnavailable means the backend answered with a server error.
	ErrUnavailable = errors.New("nuvio: backend unavailable")
	// ErrSignedOut means the session is missing, expired or revoked.
	ErrSignedOut = errors.New("nuvio: signed out")
	// ErrProfileNotFound means the account has no profile at that index:
	// another device deleted it.
	ErrProfileNotFound = errors.New("nuvio: profile not found")
	// ErrNotNuvio means the server answered, but not as a Nuvio backend: no
	// discovery document, or none of Nuvio's functions (#34).
	ErrNotNuvio = errors.New("nuvio: not a Nuvio backend")
	// ErrKeyRefused means the server refused the publishable key it was
	// given (#34).
	ErrKeyRefused = errors.New("nuvio: key refused")
)

// APIError is an error answer the client has no sentinel for.
type APIError struct {
	Status  int
	Code    string
	Message string
}

func (e *APIError) Error() string {
	return fmt.Sprintf("nuvio: HTTP %d %s: %s", e.Status, e.Code, e.Message)
}

// Client calls one Nuvio backend at a time: Nuvio's, or the user's own
// (UseServer). It is safe for concurrent use.
type Client struct {
	userAgent string
	http      *http.Client

	// Retries on 429 after base, 2×base, 4×base…, each with full jitter: the
	// backend sends no Retry-After.
	retries int
	backoff time.Duration
	sleep   func(context.Context, time.Duration) error

	// Spaces requests out, since the backend's rate limit is shared with
	// every other client. Nil: no limit.
	limiter *limiter
	// Sent as p_origin_client_id with every write: this install's client ID.
	originID string

	// The URL the client was made with: Nuvio's server (OwnServer).
	home string
	// The backend and its publishable key: given with UseServer, or else
	// read from its discovery document, once. Every request reads both
	// together, so a switch never sends one server's key to another.
	mu      sync.Mutex
	baseURL string
	key     string
	// One discovery at a time.
	discover sync.Mutex
}

// requestsPerSecond is the most requests a client sends. The backend allows
// 900 a second across all its clients (docs/spikes/nuvio-backend.md), so
// Peli keeps well under it; a sync needs a few calls per surface.
const requestsPerSecond = 20

// limiter is a token bucket: up to burst requests at once, then rate a
// second.
type limiter struct {
	mu     sync.Mutex
	rate   float64
	burst  float64
	tokens float64
	last   time.Time
	now    func() time.Time
}

func newLimiter(rate, burst float64) *limiter {
	return &limiter{rate: rate, burst: burst, tokens: burst, now: time.Now}
}

// reserve takes a token and returns how long to wait before using it.
func (l *limiter) reserve() time.Duration {
	l.mu.Lock()
	defer l.mu.Unlock()
	now := l.now()
	if !l.last.IsZero() {
		l.tokens = min(l.burst, l.tokens+now.Sub(l.last).Seconds()*l.rate)
	}
	l.last = now
	l.tokens--
	if l.tokens >= 0 {
		return 0
	}
	return time.Duration(-l.tokens / l.rate * float64(time.Second))
}

// New returns a client for the backend at baseURL. version is Peli's, for
// the user agent.
func New(baseURL, version string) *Client {
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.MaxIdleConns = 64
	transport.MaxIdleConnsPerHost = 16
	return &Client{
		home:      strings.TrimRight(baseURL, "/"),
		baseURL:   strings.TrimRight(baseURL, "/"),
		userAgent: fmt.Sprintf("Peli/%s (+https://github.com/k22i/Peli)", version),
		http:      &http.Client{Timeout: 15 * time.Second, Transport: transport},
		retries:   2,
		backoff:   time.Second,
		sleep:     sleep,
		limiter:   newLimiter(requestsPerSecond, requestsPerSecond),
		originID:  "peli-" + randomHex(8),
	}
}

// OriginClientID is the ID this client sends as p_origin_client_id, which
// the backend records with each change.
func (c *Client) OriginClientID() string { return c.originID }

// CloseIdleConnections drops idle pooled HTTP connections.
func (c *Client) CloseIdleConnections() {
	if c.http != nil {
		c.http.CloseIdleConnections()
	}
}

// Ping checks that the backend can be reached, with the discovery document:
// no session, no key, and nothing written. It returns ErrUnreachable or
// ErrUnavailable as any other call would.
func (c *Client) Ping(ctx context.Context) error {
	base, _ := c.server()
	return c.do(ctx, base, http.MethodGet, "/.well-known/nuvio", nil, nil, nil)
}

// server returns the backend's URL and its key, "" until it is known.
func (c *Client) server() (baseURL, key string) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.baseURL, c.key
}

func randomHex(n int) string {
	b := make([]byte, n)
	crand.Read(b)
	return hex.EncodeToString(b)
}

func sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// Session is a signed-in Supabase session.
type Session struct {
	AccessToken  string
	RefreshToken string
	// When the access token expires, and the account it belongs to, from
	// its claims. Zero if the token can't be read.
	ExpiresAt time.Time
	UserID    string
}

// SessionFromTokens rebuilds a session kept as its two tokens, reading the
// expiry and account from the access token's claims. The token isn't
// verified: the backend does that, and Peli only needs to know when to
// refresh and whose session it is.
func SessionFromTokens(accessToken, refreshToken string) Session {
	s := Session{AccessToken: accessToken, RefreshToken: refreshToken}
	parts := strings.Split(accessToken, ".")
	if len(parts) != 3 {
		return s
	}
	payload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		return s
	}
	var claims struct {
		Sub string `json:"sub"`
		Exp int64  `json:"exp"`
	}
	if json.Unmarshal(payload, &claims) != nil {
		return s
	}
	if claims.Exp > 0 {
		s.ExpiresAt = time.Unix(claims.Exp, 0)
	}
	s.UserID = claims.Sub
	return s
}

// SignInWithPassword signs in with an email and password.
func (c *Client) SignInWithPassword(ctx context.Context, email, password string) (Session, error) {
	return c.grant(ctx, "password", map[string]string{"email": email, "password": password})
}

// Refresh swaps a refresh token for a new session. Refresh tokens rotate:
// the old one stops working, so keep the new session before anything else.
// A refresh token that no longer works (signed out, revoked or already used)
// gives ErrSignedOut.
func (c *Client) Refresh(ctx context.Context, refreshToken string) (Session, error) {
	s, err := c.grant(ctx, "refresh_token", map[string]string{"refresh_token": refreshToken})
	if errors.Is(err, ErrInvalidCredentials) {
		// Older GoTrue answers a bad refresh token with invalid_grant.
		return Session{}, fmt.Errorf("%w: %v", ErrSignedOut, err)
	}
	return s, err
}

// grant asks GoTrue's token endpoint for a session.
func (c *Client) grant(ctx context.Context, grantType string, in map[string]string) (Session, error) {
	var body tokenAnswer
	err := c.call(ctx, http.MethodPost, "/auth/v1/token?grant_type="+grantType, "", in, &body)
	if err != nil {
		return Session{}, err
	}
	return newSession(body.AccessToken, body.RefreshToken, body.ExpiresIn)
}

// tokenAnswer is a new session, from GoTrue's token endpoint or the device
// login exchange.
type tokenAnswer struct {
	AccessToken  string `json:"access_token"`
	RefreshToken string `json:"refresh_token"`
	ExpiresIn    int64  `json:"expires_in"`
}

// newSession builds a session from a token answer.
func newSession(accessToken, refreshToken string, expiresIn int64) (Session, error) {
	if accessToken == "" || refreshToken == "" {
		return Session{}, errors.New("nuvio: token answer has no session")
	}
	s := SessionFromTokens(accessToken, refreshToken)
	if s.ExpiresAt.IsZero() {
		s.ExpiresAt = time.Now().Add(time.Duration(expiresIn) * time.Second)
	}
	return s, nil
}

// SignOut ends the session on the backend. Other devices stay signed in.
func (c *Client) SignOut(ctx context.Context, s Session) error {
	return c.call(ctx, http.MethodPost, "/auth/v1/logout?scope=local", s.AccessToken, nil, nil)
}

// DefaultLinkURL is Nuvio's "Link a device" page, where a signed-in phone or
// browser approves a device login.
const DefaultLinkURL = "https://nuvio.tv/link"

// ErrDeviceLoginExpired means a device login's code expired, was used, or
// is unknown to the backend: start a new one.
var ErrDeviceLoginExpired = errors.New("nuvio: device login expired")

// DeviceLogin is a sign-in that another device approves, where the account
// is already signed in: it opens URL (from a QR code) or types UserCode at
// LinkURL (#21). The device code and nonce stay on this device; the nonce
// proves the session is the one this device started.
type DeviceLogin struct {
	UserCode  string
	URL       string
	LinkURL   string
	ExpiresAt time.Time
	// How often to poll; never faster, the backend counts polls.
	PollInterval time.Duration

	deviceCode string
	nonce      string
}

// Device login statuses from PollDeviceLogin.
const (
	DeviceLoginPending  = "pending"
	DeviceLoginApproved = "approved"
	DeviceLoginExpired  = "expired"
)

// deviceLoginRow is start_device_login_session's answer.
type deviceLoginRow struct {
	DeviceCode   string    `json:"device_code"`
	UserCode     string    `json:"user_code"`
	URI          string    `json:"verification_uri"`
	URIComplete  string    `json:"verification_uri_complete"`
	ExpiresAt    time.Time `json:"expires_at"`
	PollInterval int       `json:"poll_interval_seconds"`
}

// StartDeviceLogin starts a device login. linkURL is the web page that
// approves it (DefaultLinkURL for api.nuvio.tv), and deviceName is what the
// approving device shows.
func (c *Client) StartDeviceLogin(ctx context.Context, linkURL, deviceName string) (DeviceLogin, error) {
	nonce := make([]byte, 24)
	crand.Read(nonce)
	login := DeviceLogin{nonce: hex.EncodeToString(nonce)}
	var rows []deviceLoginRow
	err := c.call(ctx, http.MethodPost, "/rest/v1/rpc/start_device_login_session", "", map[string]any{
		"p_device_nonce":      login.nonce,
		"p_redirect_base_url": linkURL,
		"p_device_name":       deviceName,
		"p_device_type":       "desktop",
	}, &rows)
	if err != nil {
		return DeviceLogin{}, err
	}
	if len(rows) == 0 || rows[0].DeviceCode == "" || rows[0].URIComplete == "" {
		return DeviceLogin{}, errors.New("nuvio: device login answer has no code")
	}
	r := rows[0]
	login.deviceCode, login.UserCode = r.DeviceCode, r.UserCode
	login.URL, login.LinkURL, login.ExpiresAt = r.URIComplete, r.URI, r.ExpiresAt
	login.PollInterval = pollInterval(r.PollInterval)
	return login, nil
}

// pollInterval is the backend's interval, or 3 s, as on live, if it gave none.
func pollInterval(seconds int) time.Duration {
	if seconds <= 0 {
		seconds = 3
	}
	return time.Duration(seconds) * time.Second
}

// devicePollRow is poll_tv_login_session's answer.
type devicePollRow struct {
	Status       string `json:"status"`
	PollInterval int    `json:"poll_interval_seconds"`
}

// PollDeviceLogin returns the login's status, DeviceLoginPending until the
// other device approves it, and the interval to poll at next. An unknown
// login gives ErrDeviceLoginExpired.
func (c *Client) PollDeviceLogin(ctx context.Context, login DeviceLogin) (status string, interval time.Duration, err error) {
	var rows []devicePollRow
	err = c.call(ctx, http.MethodPost, "/rest/v1/rpc/poll_tv_login_session", "", map[string]any{
		"p_code": login.deviceCode, "p_device_nonce": login.nonce,
	}, &rows)
	if apiErr := (*APIError)(nil); errors.As(err, &apiErr) && apiErr.Code == "P0001" {
		// "Invalid TV login session".
		return "", 0, fmt.Errorf("%w: %s", ErrDeviceLoginExpired, apiErr.Message)
	}
	if err != nil {
		return "", 0, err
	}
	if len(rows) == 0 {
		return "", 0, errors.New("nuvio: device login poll answer has no status")
	}
	return rows[0].Status, pollInterval(rows[0].PollInterval), nil
}

// ExchangeDeviceLogin swaps an approved login for a session of the account
// that approved it. It works once: a login that isn't approved, has expired
// or was exchanged already gives ErrDeviceLoginExpired.
func (c *Client) ExchangeDeviceLogin(ctx context.Context, login DeviceLogin) (Session, error) {
	var body tokenAnswer
	err := c.call(ctx, http.MethodPost, "/functions/v1/tv-logins-exchange", "", map[string]string{
		"code": login.deviceCode, "device_nonce": login.nonce,
	}, &body)
	if apiErr := (*APIError)(nil); errors.As(err, &apiErr) && apiErr.Status == http.StatusBadRequest {
		// The edge function answers 400 for every login it won't exchange.
		return Session{}, fmt.Errorf("%w: %s", ErrDeviceLoginExpired, apiErr.Code)
	}
	if err != nil {
		return Session{}, err
	}
	return newSession(body.AccessToken, body.RefreshToken, body.ExpiresIn)
}

// Profile is a Nuvio profile. Nuvio addresses profiles by index, 1–6.
type Profile struct {
	Index       int     `json:"profile_index"`
	Name        string  `json:"name"`
	AvatarColor string  `json:"avatar_color_hex"`
	AvatarID    *string `json:"avatar_id"`
	AvatarURL   *string `json:"avatar_url"`
	// Secondary profiles can use the primary profile's addons and plugins.
	UsesPrimaryAddons  bool       `json:"uses_primary_addons"`
	UsesPrimaryPlugins bool       `json:"uses_primary_plugins"`
	PinEnabled         bool       `json:"pin_enabled"`
	PinLockedUntil     *time.Time `json:"pin_locked_until"`
}

// MaxProfiles is how many profiles a Nuvio account can have.
const MaxProfiles = 6

// Profiles returns the account's profiles.
func (c *Client) Profiles(ctx context.Context, s Session) ([]Profile, error) {
	profiles := []Profile{}
	err := c.call(ctx, http.MethodPost, "/rest/v1/rpc/sync_pull_profiles", s.AccessToken,
		map[string]any{}, &profiles)
	return profiles, err
}

// ProfileLock is one profile's PIN lock, as the sync module pulls it (#25).
type ProfileLock struct {
	Index          int        `json:"profile_index"`
	PinEnabled     bool       `json:"pin_enabled"`
	PinLockedUntil *time.Time `json:"pin_locked_until"`
}

// ProfileLocks returns the account's profile PIN locks.
func (c *Client) ProfileLocks(ctx context.Context, s Session) ([]ProfileLock, error) {
	locks := []ProfileLock{}
	err := c.call(ctx, http.MethodPost, "/rest/v1/rpc/sync_pull_profile_locks", s.AccessToken,
		map[string]any{}, &locks)
	return locks, err
}

// VerifyProfilePINResult is the answer to a profile PIN check (#25).
type VerifyProfilePINResult struct {
	Unlocked          bool `json:"unlocked"`
	RetryAfterSeconds int  `json:"retry_after_seconds"`
}

// VerifyProfilePIN checks a profile's PIN. verify_profile_pin returns a table,
// so PostgREST answers with an array of rows: empty means "no PIN", otherwise
// the first row is the answer.
func (c *Client) VerifyProfilePIN(ctx context.Context, s Session, index int, pin string) (VerifyProfilePINResult, error) {
	var rows []VerifyProfilePINResult
	err := c.call(ctx, http.MethodPost, "/rest/v1/rpc/verify_profile_pin", s.AccessToken,
		map[string]any{"p_profile_id": index, "p_pin": pin}, &rows)
	if err != nil {
		return VerifyProfilePINResult{}, err
	}
	if len(rows) == 0 {
		return VerifyProfilePINResult{}, nil
	}
	return rows[0], nil
}

// SetProfilePIN sets or changes a profile's PIN (#25). currentPin is the
// profile's existing PIN when it has one; it is sent only when non-empty.
func (c *Client) SetProfilePIN(ctx context.Context, s Session, index int, pin, currentPin string) error {
	in := map[string]any{"p_profile_id": index, "p_pin": pin}
	if currentPin != "" {
		in["p_current_pin"] = currentPin
	}
	return c.call(ctx, http.MethodPost, "/rest/v1/rpc/set_profile_pin", s.AccessToken, in, nil)
}

// ClearProfilePIN removes a profile's PIN (#25). currentPin is the profile's
// existing PIN, required to remove it; it is sent only when non-empty.
func (c *Client) ClearProfilePIN(ctx context.Context, s Session, index int, currentPin string) error {
	in := map[string]any{"p_profile_id": index}
	if currentPin != "" {
		in["p_current_pin"] = currentPin
	}
	return c.call(ctx, http.MethodPost, "/rest/v1/rpc/clear_profile_pin", s.AccessToken, in, nil)
}

// ProfilePatch is a change to one profile: nil fields are kept.
type ProfilePatch struct {
	Name        *string
	AvatarColor *string
	// A stock avatar from AvatarCatalog. Setting it clears a custom avatar
	// URL. An ID that isn't in the catalog is refused with 42501, which reads
	// as ErrSignedOut, so only send IDs from the catalog.
	AvatarID *string
}

// PatchProfile changes one profile and leaves the rest of it, and the other
// profiles, as they are. It returns the profile after the change, or
// ErrProfileNotFound if there's none at index. The answer has no PIN state
// (self-host leaves it out, #33): PinEnabled and PinLockedUntil are zero, so
// keep the profile's own.
func (c *Client) PatchProfile(ctx context.Context, s Session, index int, patch ProfilePatch) (Profile, error) {
	in := map[string]any{"p_profile_id": index}
	if patch.Name != nil {
		in["p_name"] = *patch.Name
	}
	if patch.AvatarColor != nil {
		in["p_avatar_color_hex"] = *patch.AvatarColor
	}
	if patch.AvatarID != nil {
		in["p_avatar_id"] = *patch.AvatarID
		in["p_avatar_id_provided"] = true
	}
	var rows []Profile
	if err := c.call(ctx, http.MethodPost, "/rest/v1/rpc/sync_patch_profile", s.AccessToken, in, &rows); err != nil {
		return Profile{}, err
	}
	if len(rows) == 0 {
		return Profile{}, ErrProfileNotFound
	}
	return rows[0], nil
}

// PushProfiles saves profiles, adding those at a new index. Pass every
// profile, freshly pulled, with every field: live is documented to delete
// the profiles a push leaves out, and a push resets the fields it isn't sent
// (docs/spikes/nuvio-backend.md). PIN fields are never touched.
func (c *Client) PushProfiles(ctx context.Context, s Session, profiles []Profile) error {
	rows := make([]map[string]any, len(profiles))
	for i, p := range profiles {
		avatarID := p.AvatarID
		if p.AvatarURL != nil {
			// A custom URL wins over a stock avatar, as Nuvio's dashboard sends it.
			avatarID = nil
		}
		rows[i] = map[string]any{
			"profile_index":        p.Index,
			"name":                 p.Name,
			"avatar_color_hex":     p.AvatarColor,
			"uses_primary_addons":  p.UsesPrimaryAddons,
			"uses_primary_plugins": p.UsesPrimaryPlugins,
			"avatar_id":            avatarID,
			"avatar_url":           p.AvatarURL,
		}
	}
	return c.call(ctx, http.MethodPost, "/rest/v1/rpc/sync_push_profiles", s.AccessToken,
		map[string]any{"p_profiles": rows, "p_client_max_profiles": MaxProfiles}, nil)
}

// DeleteProfile deletes the profile at index and everything in it on every
// device: library, progress, watched items, addons and settings. The backend
// lets any profile go, the primary and the last one too, so callers decide
// which may.
func (c *Client) DeleteProfile(ctx context.Context, s Session, index int) error {
	return c.call(ctx, http.MethodPost, "/rest/v1/rpc/sync_delete_profile_data", s.AccessToken,
		map[string]any{"p_profile_id": index}, nil)
}

// Avatar is one of the backend's stock profile avatars: a profile's
// avatar_id names one.
type Avatar struct {
	ID    string `json:"id"`
	Name  string `json:"display_name"`
	Path  string `json:"storage_path"`
	Color string `json:"bg_color"`
}

// AvatarCatalog returns the stock avatars. It is public: it needs no session.
func (c *Client) AvatarCatalog(ctx context.Context) ([]Avatar, error) {
	avatars := []Avatar{}
	err := c.call(ctx, http.MethodPost, "/rest/v1/rpc/get_avatar_catalog", "", map[string]any{}, &avatars)
	return avatars, err
}

// AvatarImageURL returns where a stock avatar's image is: its storage path
// in the backend's public "avatars" bucket, as seen on live (#24).
func (c *Client) AvatarImageURL(a Avatar) string {
	segments := strings.Split(a.Path, "/")
	for i, segment := range segments {
		segments[i] = url.PathEscape(segment)
	}
	base, _ := c.server()
	return base + "/storage/v1/object/public/avatars/" + strings.Join(segments, "/")
}

// discovery is the backend's discovery document, GET /.well-known/nuvio.
type discovery struct {
	Service        string `json:"service"`
	PublishableKey string `json:"publishable_key"`
	// What the backend offers beyond sync; older ones leave it out.
	Capabilities *struct {
		WatchParty bool `json:"watch_party"`
	} `json:"capabilities,omitempty"`
}

// publishableKey returns the backend and its public key, reading the
// discovery document the first time it's needed.
func (c *Client) publishableKey(ctx context.Context) (baseURL, key string, err error) {
	if base, key := c.server(); key != "" {
		return base, key, nil
	}
	c.discover.Lock()
	defer c.discover.Unlock()
	base, key := c.server()
	if key != "" {
		return base, key, nil
	}
	if key, err = discoverKey(ctx, c, base); err != nil {
		return "", "", err
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	// Keep it only if the client still points there.
	if c.baseURL == base && c.key == "" {
		c.key = key
	}
	return base, key, nil
}

// discoverKey reads the publishable key from the discovery document of the
// backend at base.
func discoverKey(ctx context.Context, c *Client, base string) (string, error) {
	var doc discovery
	if err := c.do(ctx, base, http.MethodGet, "/.well-known/nuvio", nil, nil, &doc); err != nil {
		return "", err
	}
	if doc.Service != "nuvio" || doc.PublishableKey == "" {
		return "", fmt.Errorf("%w: %s", ErrNotNuvio, base)
	}
	return doc.PublishableKey, nil
}

// call makes an authenticated request: the publishable key as apikey, and
// the session's access token, if any, as the bearer.
func (c *Client) call(ctx context.Context, method, path, accessToken string, in, out any) error {
	base, key, err := c.publishableKey(ctx)
	if err != nil {
		return err
	}
	header := http.Header{"Apikey": {key}}
	if accessToken == "" {
		accessToken = key
	}
	header.Set("Authorization", "Bearer "+accessToken)
	return c.do(ctx, base, method, path, header, in, out)
}

// do sends a request to the backend at base, retrying on 429, and decodes a
// 2xx JSON answer into out.
func (c *Client) do(ctx context.Context, base, method, path string, header http.Header, in, out any) error {
	var body []byte
	if in != nil {
		var err error
		if body, err = json.Marshal(in); err != nil {
			return err
		}
	}
	for attempt := 0; ; attempt++ {
		err := c.once(ctx, base, method, path, header, body, out)
		if !errors.Is(err, ErrRateLimited) || attempt == c.retries {
			return err
		}
		wait := rand.N(c.backoff << attempt)
		if err := c.sleep(ctx, wait); err != nil {
			return err
		}
	}
}

func (c *Client) once(ctx context.Context, base, method, path string, header http.Header, body []byte, out any) error {
	if c.limiter != nil {
		if wait := c.limiter.reserve(); wait > 0 {
			if err := c.sleep(ctx, wait); err != nil {
				return err
			}
		}
	}
	req, err := http.NewRequestWithContext(ctx, method, base+path, bytes.NewReader(body))
	if err != nil {
		return err
	}
	for k, v := range header {
		req.Header[k] = v
	}
	req.Header.Set("User-Agent", c.userAgent)
	req.Header.Set("Accept", "application/json")
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	res, err := c.http.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		return fmt.Errorf("%w: %v", ErrUnreachable, err)
	}
	defer res.Body.Close()
	data, err := io.ReadAll(io.LimitReader(res.Body, 4<<20))
	if err != nil {
		return fmt.Errorf("%w: %v", ErrUnreachable, err)
	}

	if res.StatusCode >= 300 {
		return answerError(res, data)
	}
	if out == nil || len(bytes.TrimSpace(data)) == 0 {
		return nil
	}
	if err := json.Unmarshal(data, out); err != nil {
		return fmt.Errorf("nuvio: %s %s: %w", method, strings.SplitN(path, "?", 2)[0], err)
	}
	return nil
}

// answerError maps an error answer from Auth (GoTrue) or PostgREST onto the
// package's errors.
func answerError(res *http.Response, data []byte) error {
	var body struct {
		// GoTrue: error_code and msg; older GoTrue: error and
		// error_description. PostgREST: code and message.
		ErrorCode        string          `json:"error_code"`
		Msg              string          `json:"msg"`
		Error            string          `json:"error"`
		ErrorDescription string          `json:"error_description"`
		Code             json.RawMessage `json:"code"`
		Message          string          `json:"message"`
	}
	json.Unmarshal(data, &body)
	code := cmp.Or(res.Header.Get("X-Sb-Error-Code"), body.ErrorCode, body.Error)
	if code == "" {
		// PostgREST's code is a string; GoTrue's is the HTTP status.
		json.Unmarshal(body.Code, &code)
	}
	message := cmp.Or(body.Msg, body.ErrorDescription, body.Message, http.StatusText(res.StatusCode))

	switch {
	case res.StatusCode == http.StatusTooManyRequests:
		return ErrRateLimited
	case code == "invalid_credentials" || code == "invalid_grant":
		return ErrInvalidCredentials
	// sync_patch_profile raises it with HTTP 500.
	case code == "P0002":
		return fmt.Errorf("%w: %s", ErrProfileNotFound, message)
	// No session, an expired or forged token, or a revoked session. Live and
	// self-host disagree on the code, so take any of them. GoTrue's codes
	// are for a refresh token that stopped working.
	case code == "42501" || code == "28000" || code == "PGRST301" || res.StatusCode == http.StatusUnauthorized,
		code == "refresh_token_not_found" || code == "refresh_token_already_used",
		code == "session_not_found" || code == "session_expired":
		return fmt.Errorf("%w: %s", ErrSignedOut, message)
	case res.StatusCode >= 500:
		return fmt.Errorf("%w: HTTP %d", ErrUnavailable, res.StatusCode)
	}
	return &APIError{Status: res.StatusCode, Code: code, Message: message}
}
