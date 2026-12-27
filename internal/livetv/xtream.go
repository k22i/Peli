package livetv

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"math"
	"net"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// An Xtream Codes source (ADR-0071) is a server, a username and a password.
// Its player_api.php says whether the account works and lists the live
// channels; xmltv.php is its guide. All of it carries the password, so only
// codes leave this file.

const (
	accountLimit   = 1 << 20
	accountTimeout = 30 * time.Second
)

// xtreamLogin is what the keychain keeps for an Xtream source, as JSON.
type xtreamLogin struct {
	// Server is "http://host:port", with any path in front of the API.
	Server   string `json:"server"`
	Username string `json:"username"`
	Password string `json:"password"`
}

// xtreamAccount is what player_api.php says about an account that works.
type xtreamAccount struct {
	// ext is the stream format to ask for: "ts" unless only m3u8 is allowed.
	ext string
	// zone is the server's time zone name, and offset its seconds ahead of
	// UTC for where the name can't be loaded. Catch-up links are in it.
	zone   string
	offset int
}

// xtreamText takes what panels send for a text or a number field: a string, a
// number, a boolean or null.
type xtreamText string

func (t *xtreamText) UnmarshalJSON(data []byte) error {
	switch {
	case len(data) == 0 || data[0] == '{' || data[0] == '[' || string(data) == "null":
		*t = ""
	case data[0] == '"':
		var s string
		if err := json.Unmarshal(data, &s); err != nil {
			return err
		}
		*t = xtreamText(strings.TrimSpace(s))
	default:
		*t = xtreamText(data)
	}
	return nil
}

// number is the field as a whole number, 0 when it isn't one.
func (t xtreamText) number() int64 {
	n, err := strconv.ParseInt(string(t), 10, 64)
	if err != nil {
		return 0
	}
	return n
}

// checkLogin tidies what was typed into a server and username; a password is
// kept as it is, since it may begin or end with a space. A
// server without a scheme is taken as http, and a pasted get.php or
// player_api.php link is cut back to the server.
func checkLogin(server, username, password string) (xtreamLogin, error) {
	server = strings.TrimSpace(server)
	username = strings.TrimSpace(username)
	if server == "" || username == "" || password == "" {
		return xtreamLogin{}, fail(CodeInvalid)
	}
	if !strings.Contains(server, "://") {
		server = "http://" + server
	}
	u, err := url.Parse(server)
	if err != nil || u.Host == "" || u.User != nil {
		return xtreamLogin{}, fail(CodeInvalid)
	}
	if u.Scheme != "http" && u.Scheme != "https" {
		return xtreamLogin{}, fail(CodeInvalid)
	}
	path := strings.TrimRight(u.EscapedPath(), "/")
	for _, script := range []string{"/get.php", "/player_api.php", "/xmltv.php"} {
		path = strings.TrimSuffix(path, script)
	}
	return xtreamLogin{Server: u.Scheme + "://" + u.Host + path, Username: username, Password: password}, nil
}

// endpoint is one of the server's scripts with the login, and action when
// there is one.
func (l xtreamLogin) endpoint(script, action string) string {
	q := url.Values{"username": {l.Username}, "password": {l.Password}}
	if action != "" {
		q.Set("action", action)
	}
	return l.Server + "/" + script + "?" + q.Encode()
}

// xtreamGet asks player_api.php, telling a refusal from a server that isn't
// an Xtream one.
func (s *Service) xtreamGet(ctx context.Context, login xtreamLogin, action string, limit int64) (io.ReadCloser, error) {
	resp, err := s.request(ctx, login.endpoint("player_api.php", action))
	if err != nil {
		return nil, err
	}
	switch status := resp.StatusCode; {
	case status == http.StatusUnauthorized || status == http.StatusForbidden:
		err = fail(CodeDenied)
	case status == http.StatusNotFound:
		err = ErrNotPlaylist
	case status >= http.StatusBadRequest:
		err = fail(CodeUnreachable)
	case resp.ContentLength > limit:
		err = fail(CodeTooLarge)
	default:
		return &limitBody{reader: &limitReader{r: resp.Body, left: limit}, closer: resp.Body}, nil
	}
	resp.Body.Close()
	return nil, err
}

// decodeError keeps a failure to read the answer (too large, timed out) and
// calls anything else an answer that isn't an Xtream server's.
func decodeError(err error) error {
	var coded *Error
	var netErr net.Error
	if errors.As(err, &coded) || errors.As(err, &netErr) || errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return ErrNotPlaylist
}

// xtreamAccount signs in: CodeDenied for a refused, banned or expired account,
// ErrNotPlaylist for a server that doesn't answer like an Xtream one.
func (s *Service) xtreamAccount(login xtreamLogin) (xtreamAccount, error) {
	ctx, cancel := context.WithTimeout(s.ctx, accountTimeout)
	defer cancel()
	body, err := s.xtreamGet(ctx, login, "", accountLimit)
	if err != nil {
		return xtreamAccount{}, err
	}
	defer body.Close()
	var answer struct {
		User *struct {
			Auth    xtreamText   `json:"auth"`
			Status  xtreamText   `json:"status"`
			Expires xtreamText   `json:"exp_date"`
			Formats []xtreamText `json:"allowed_output_formats"`
		} `json:"user_info"`
		Server struct {
			Zone  xtreamText `json:"timezone"`
			Clock xtreamText `json:"time_now"`
			Stamp xtreamText `json:"timestamp_now"`
		} `json:"server_info"`
	}
	if err := json.NewDecoder(body).Decode(&answer); err != nil {
		return xtreamAccount{}, decodeError(err)
	}
	user := answer.User
	if user == nil || (user.Auth == "" && user.Status == "") {
		return xtreamAccount{}, ErrNotPlaylist
	}
	refused := user.Auth == "0" || user.Auth == "false" ||
		(user.Status != "" && !strings.EqualFold(string(user.Status), "active"))
	if expires := user.Expires.number(); refused || (expires > 0 && expires <= s.now().Unix()) {
		return xtreamAccount{}, fail(CodeDenied)
	}

	account := xtreamAccount{ext: "ts", zone: string(answer.Server.Zone)}
	allows := map[xtreamText]bool{}
	for _, format := range user.Formats {
		allows[format] = true
	}
	if !allows["ts"] && allows["m3u8"] {
		account.ext = "m3u8"
	}
	clock, err := time.Parse(time.DateTime, string(answer.Server.Clock))
	if stamp := answer.Server.Stamp.number(); err == nil && stamp > 0 {
		// To the quarter hour: the two readings are not the same instant.
		account.offset = int(math.Round(float64(clock.Unix()-stamp)/900)) * 900
	}
	return account, nil
}

// eachItem reads one of player_api.php's lists an item at a time, so a big one
// is never held whole.
func eachItem[T any](s *Service, ctx context.Context, login xtreamLogin, action string, keep func(T)) error {
	body, err := s.xtreamGet(ctx, login, action, playlistLimit)
	if err != nil {
		return err
	}
	defer body.Close()
	decoder := json.NewDecoder(body)
	token, err := decoder.Token()
	if err != nil {
		return decodeError(err)
	}
	if token != json.Delim('[') {
		return ErrNotPlaylist
	}
	for decoder.More() {
		var item T
		if err := decoder.Decode(&item); err != nil {
			return decodeError(err)
		}
		keep(item)
	}
	if _, err := decoder.Token(); err != nil {
		return decodeError(err)
	}
	return nil
}

// xtreamPlaylist signs in and lists the live channels as the same entries and
// channels an M3U playlist gives.
func (s *Service) xtreamPlaylist(sourceID string, login xtreamLogin) (playlistFile, error) {
	account, err := s.xtreamAccount(login)
	if err != nil {
		return playlistFile{}, err
	}
	ctx, cancel := context.WithTimeout(s.ctx, playlistTimeout)
	defer cancel()

	type category struct {
		ID   xtreamText `json:"category_id"`
		Name xtreamText `json:"category_name"`
	}
	groups := map[xtreamText]string{}
	err = eachItem(s, ctx, login, "get_live_categories", func(c category) {
		groups[c.ID] = string(c.Name)
	})
	if err != nil {
		return playlistFile{}, err
	}

	type stream struct {
		ID       xtreamText `json:"stream_id"`
		Name     xtreamText `json:"name"`
		Icon     xtreamText `json:"stream_icon"`
		EPG      xtreamText `json:"epg_channel_id"`
		Category xtreamText `json:"category_id"`
		Archive  xtreamText `json:"tv_archive"`
		Days     xtreamText `json:"tv_archive_duration"`
	}
	file := playlistFile{TimeZone: account.zone, UTCOffset: account.offset}
	user, password := url.PathEscape(login.Username), url.PathEscape(login.Password)
	taken := map[string]struct{}{}
	err = eachItem(s, ctx, login, "get_live_streams", func(st stream) {
		// The id goes into a URL path: a number is all it can be.
		if st.ID.number() <= 0 {
			return
		}
		streamID := string(st.ID)
		entry := Entry{
			Name:  string(st.Name),
			TvgID: string(st.EPG),
			Logo:  string(st.Icon),
			Group: groups[st.Category],
			URL:   login.Server + "/live/" + user + "/" + password + "/" + streamID + "." + account.ext,
		}
		if days := st.Days.number(); st.Archive == "1" && days > 0 {
			entry.CatchUpDays = int(min(days, maxCatchUpDays))
			entry.CatchUp = xtreamTimeshift(login.Server, user, password, streamID, account.ext)
		}
		if entry.Name == "" {
			entry.Name = "Channel " + streamID
		}
		file.Entries = append(file.Entries, entry)
		// stream_id, not the name, is what stays when a provider renames or
		// regroups a channel.
		file.Channels = append(file.Channels, channelFor(
			uniqueID(taken, channelID(sourceID, "xtream", streamID, "")),
			sourceID, len(file.Entries), entry))
	})
	if err != nil {
		return playlistFile{}, err
	}
	if len(file.Entries) == 0 {
		return playlistFile{}, ErrNotPlaylist
	}
	return file, nil
}

// login reads an Xtream source's login from the keychain.
func (s *Service) login(id string) (xtreamLogin, error) {
	raw, err := s.stored(xtreamKey(id))
	if err != nil {
		return xtreamLogin{}, err
	}
	var login xtreamLogin
	if err := json.Unmarshal([]byte(raw), &login); err != nil {
		return xtreamLogin{}, fail(CodeKeychain)
	}
	return login, nil
}

func xtreamKey(id string) string { return "livetv." + id + ".xtream" }
