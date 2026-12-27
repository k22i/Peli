package links

// Anyone can hand Peli a URL (a web page, another app, a message), so Parse
// takes only the exact shapes below and refuses the rest (ADR-0070).

import (
	"net/url"
	"strings"
	"unicode"
	"unicode/utf8"

	"github.com/k22i/Peli/internal/party"
)

// inviteHost is Nuvio's invite link, https://nuvio.tv/party/<code>, what
// Copy invite shares (ADR-0051).
const inviteHost = "nuvio.tv"

const (
	maxURL  = 2048
	maxType = 32
	maxID   = 512
)

// Parse reads a peli:// link or Nuvio's party invite.
func Parse(raw string) (Link, bool) {
	if len(raw) > maxURL || !printable(raw) {
		return Link{}, false
	}
	u, err := url.Parse(raw)
	if err != nil || u.Opaque != "" || u.User != nil || u.Fragment != "" {
		return Link{}, false
	}
	path, ok := segments(u.EscapedPath())
	if !ok {
		return Link{}, false
	}
	host := strings.ToLower(u.Host)
	switch u.Scheme {
	case "https":
		if host == inviteHost && len(path) == 2 && path[0] == "party" {
			return partyLink(path[1], u.RawQuery)
		}
	case Scheme:
		switch {
		case host == KindParty && len(path) == 1:
			return partyLink(path[0], u.RawQuery)
		case host == KindTitle && len(path) == 2:
			return titleLink(path[0], path[1], u.RawQuery)
		}
	}
	return Link{}, false
}

func partyLink(code, query string) (Link, bool) {
	code, ok := party.ParseCode(code)
	if !ok || query != "" {
		return Link{}, false
	}
	return Link{Kind: KindParty, Code: code}, true
}

func titleLink(typ, id, query string) (Link, bool) {
	if !validType(typ) || !validID(id) {
		return Link{}, false
	}
	values, err := url.ParseQuery(query)
	if err != nil {
		return Link{}, false
	}
	out := Link{Kind: KindTitle, Type: typ, ID: id}
	for key, v := range values {
		if key != "video" || len(v) != 1 || !validID(v[0]) {
			return Link{}, false
		}
		out.VideoID = v[0]
	}
	return out, true
}

// segments splits an escaped path and then unescapes each part, so an id with
// a slash in it arrives whole. One trailing slash is let through: Windows and
// some browsers add it.
func segments(escaped string) ([]string, bool) {
	escaped = strings.TrimPrefix(strings.TrimSuffix(escaped, "/"), "/")
	parts := strings.Split(escaped, "/")
	for i, part := range parts {
		s, err := url.PathUnescape(part)
		if err != nil || s == "" || !printable(s) {
			return nil, false
		}
		parts[i] = s
	}
	return parts, true
}

// printable refuses control characters, and the invisible ones that reorder
// text (bidirectional overrides), before or after unescaping.
func printable(s string) bool {
	return utf8.ValidString(s) && !strings.ContainsFunc(s, func(r rune) bool { return !unicode.IsPrint(r) })
}

// validType is an addon type: "movie", "series", or one an addon made up.
func validType(s string) bool {
	if len(s) > maxType || s == "." || s == ".." {
		return false
	}
	return !strings.ContainsFunc(s, func(r rune) bool {
		return r > unicode.MaxASCII || !unicode.IsLetter(r) && !unicode.IsDigit(r) && !strings.ContainsRune("._-", r)
	})
}

// validID is a title's or episode's id, which addons shape as they like. The
// dot segments would climb out of the path they're put in.
func validID(s string) bool {
	return s != "" && len(s) <= maxID && s != "." && s != ".." && printable(s)
}
