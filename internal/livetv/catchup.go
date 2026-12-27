package livetv

import (
	"regexp"
	"strconv"
	"strings"
	"time"
)

// Catch-up plays a programme the provider has recorded (ADR-0071). Whatever
// kind a playlist names, it becomes one URL template with placeholders when
// the playlist is parsed, so a channel either has a template that can be
// filled in or says it keeps nothing.

const (
	// defaultCatchUpDays is used when a playlist names a kind of catch-up but
	// not how far back it goes: short, so few buttons lead nowhere.
	defaultCatchUpDays = 1
	maxCatchUpDays     = 365
	// maxGuidePastDays is how much of the past the guide keeps, whatever the
	// provider records, so a source's guide stays a bounded size.
	maxGuidePastDays = 7
	// maxProgrammeLength refuses a start and stop that are no programme's.
	maxProgrammeLength = 24 * time.Hour
)

var (
	placeholderPattern = regexp.MustCompile(`\$?\{([A-Za-z][A-Za-z_-]*)(?::([^{}]*))?\}`)
	flussonicPattern   = regexp.MustCompile(`^(https?://[^?#]+)/([^/?#]+?)(\.m3u8|/mpegts|\.ts)?(\?[^#]*)?$`)
	// An Xtream-style live link: /[live/]<user>/<password>/<id>[.ext].
	xtreamLivePattern = regexp.MustCompile(`^(https?://[^/?#]+)(?:/live)?/([^/?#]+)/([^/?#]+)/(\d+)(\.ts|\.m3u8)?$`)
)

// catchUpOf is a playlist entry's catch-up: the URL template and how many
// days it reaches back, or "" and 0 when the entry has none, or a kind that
// can't be played.
func catchUpOf(kind, source, days, streamURL string) (string, int) {
	kind = strings.ToLower(strings.TrimSpace(kind))
	source = strings.TrimSpace(source)
	if kind == "" && source != "" {
		kind = "default"
	}
	if kind == "" {
		return "", 0
	}
	n := defaultCatchUpDays
	if days = strings.TrimSpace(days); days != "" {
		parsed, err := strconv.Atoi(days)
		if err != nil {
			return "", 0
		}
		n = min(parsed, maxCatchUpDays)
	}
	if n <= 0 {
		return "", 0
	}
	template := ""
	switch kind {
	case "default":
		template = source
	case "append":
		if source != "" {
			if strings.HasPrefix(source, "?") && strings.Contains(streamURL, "?") {
				source = "&" + source[1:]
			}
			template = streamURL + source
		}
	case "shift", "timeshift":
		join := "?"
		if strings.Contains(streamURL, "?") {
			join = "&"
		}
		template = streamURL + join + "utc={utc}&lutc={lutc}"
	case "flussonic", "flussonic-hls", "flussonic-ts", "fs":
		template = flussonicTemplate(streamURL)
	case "xc":
		if m := xtreamLivePattern.FindStringSubmatch(streamURL); m != nil {
			template = xtreamTimeshift(m[1], m[2], m[3], m[4], strings.TrimPrefix(m[5], "."))
		}
	}
	lower := strings.ToLower(template)
	if !strings.HasPrefix(lower, "http://") && !strings.HasPrefix(lower, "https://") {
		return "", 0
	}
	if _, ok := fillCatchUp(template, time.Time{}, time.Time{}, time.Time{}, time.UTC); !ok {
		return "", 0
	}
	return template, n
}

// flussonicTemplate turns a Flussonic live link into its archive one: the
// MPEG-TS link has its own name, a playlist keeps its name and takes the
// start and length. "" for a link that is neither.
func flussonicTemplate(streamURL string) string {
	m := flussonicPattern.FindStringSubmatch(streamURL)
	if m == nil {
		return ""
	}
	base, name, ext, query := m[1], m[2], m[3], m[4]
	switch {
	case ext == ".m3u8":
		return base + "/" + name + "-{utc}-{duration}.m3u8" + query
	case ext == "/mpegts":
		return base + "/" + name + "/timeshift_abs-{utc}.ts" + query
	case name == "mpegts":
		return base + "/timeshift_abs-{utc}.ts" + query
	}
	return ""
}

// xtreamTimeshift is the template of an Xtream server's recording of a
// stream. user and password are already escaped for a path. The start is in
// the zone fillCatchUp is given, which for an Xtream source is the server's.
func xtreamTimeshift(server, user, password, streamID, ext string) string {
	if ext == "" {
		ext = "ts"
	}
	return server + "/timeshift/" + user + "/" + password +
		"/{duration:60}/{Y}-{m}-{d}:{H}-{M}/" + streamID + "." + ext
}

// fillCatchUp puts a programme's times into a template. ok is false when it
// holds a placeholder we don't know. {utc}, {start}, {end} and their formats
// are UTC; the bare {Y}{m}{d}{H}{M}{S} are the start in zone.
func fillCatchUp(template string, start, stop, now time.Time, zone *time.Location) (string, bool) {
	ok := true
	local := start.In(zone)
	out := placeholderPattern.ReplaceAllStringFunc(template, func(match string) string {
		parts := placeholderPattern.FindStringSubmatch(match)
		name, arg := parts[1], parts[2]
		instant := func(t time.Time) string {
			if arg != "" {
				return formatTime(arg, t.UTC())
			}
			return strconv.FormatInt(t.Unix(), 10)
		}
		// count is a number of seconds, in units of arg seconds.
		count := func(d time.Duration) string {
			unit := int64(1)
			if arg != "" {
				n, err := strconv.ParseInt(arg, 10, 64)
				if err != nil || n <= 0 {
					ok = false
					return match
				}
				unit = n
			}
			return strconv.FormatInt(int64(d/time.Second)/unit, 10)
		}
		switch name {
		case "utc", "start":
			return instant(start)
		case "utcend", "end":
			return instant(stop)
		case "lutc", "now", "timestamp":
			return instant(now)
		case "duration":
			return count(stop.Sub(start))
		case "offset":
			return count(now.Sub(start))
		case "Y", "m", "d", "H", "M", "S":
			return formatTime(name, local)
		}
		ok = false
		return match
	})
	return out, ok
}

// formatTime replaces the letters Y m d H M S in a format with t's parts.
func formatTime(format string, t time.Time) string {
	var b strings.Builder
	for _, r := range format {
		switch r {
		case 'Y':
			b.WriteString(t.Format("2006"))
		case 'm':
			b.WriteString(t.Format("01"))
		case 'd':
			b.WriteString(t.Format("02"))
		case 'H':
			b.WriteString(t.Format("15"))
		case 'M':
			b.WriteString(t.Format("04"))
		case 'S':
			b.WriteString(t.Format("05"))
		default:
			b.WriteRune(r)
		}
	}
	return b.String()
}

// catchUpAllowed says whether a programme from start to stop can still be
// played on a channel that keeps days of them: one that has started, within
// that many days.
func catchUpAllowed(days int, start, stop, now time.Time) bool {
	return days > 0 &&
		stop.After(start) && stop.Sub(start) <= maxProgrammeLength &&
		!start.After(now) &&
		!start.Before(now.Add(-time.Duration(days)*24*time.Hour))
}
