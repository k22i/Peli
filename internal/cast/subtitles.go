package cast

import (
	"bytes"
	"encoding/binary"
	"errors"
	"regexp"
	"strings"
	"unicode/utf16"
	"unicode/utf8"

	"golang.org/x/text/encoding/charmap"
)

// TVs show WebVTT only, and addons mostly serve SubRip (ADR-0068).

var (
	srtTiming = regexp.MustCompile(`^\s*(\d+:\d{2}:\d{2})[,.](\d{1,3})\s*-->\s*(\d+:\d{2}:\d{2})[,.](\d{1,3})(.*)$`)
	// assTag matches the "{\an8}" overrides some SubRip files carry, which a
	// TV would print as text.
	assTag = regexp.MustCompile(`\{\\[^}]*\}`)
)

// decodeText reads a subtitle file as UTF-8: by its byte order mark, else as
// Windows-1252 when it isn't valid UTF-8.
func decodeText(data []byte) string {
	var order binary.ByteOrder
	switch {
	case bytes.HasPrefix(data, []byte{0xFF, 0xFE}):
		order = binary.LittleEndian
	case bytes.HasPrefix(data, []byte{0xFE, 0xFF}):
		order = binary.BigEndian
	default:
		data = bytes.TrimPrefix(data, []byte{0xEF, 0xBB, 0xBF})
		if !utf8.Valid(data) {
			if decoded, err := charmap.Windows1252.NewDecoder().Bytes(data); err == nil {
				data = decoded
			}
		}
		return string(data)
	}
	units := make([]uint16, (len(data)-2)/2)
	for i := range units {
		units[i] = order.Uint16(data[2+2*i:])
	}
	return string(utf16.Decode(units))
}

// toWebVTT converts SubRip to WebVTT and passes WebVTT through. Other
// formats are refused.
func toWebVTT(data []byte) ([]byte, error) {
	text := strings.ReplaceAll(decodeText(data), "\r\n", "\n")
	if strings.HasPrefix(text, "WEBVTT") {
		return []byte(text), nil
	}
	var out strings.Builder
	out.Grow(len(text) + 8)
	out.WriteString("WEBVTT\n\n")
	cues := 0
	for line := range strings.Lines(text) {
		line = strings.TrimRight(line, "\r\n")
		if m := srtTiming.FindStringSubmatch(line); m != nil {
			cues++
			line = m[1] + "." + millis(m[2]) + " --> " + m[3] + "." + millis(m[4]) + m[5]
		} else {
			line = assTag.ReplaceAllString(line, "")
		}
		out.WriteString(line)
		out.WriteByte('\n')
	}
	if cues == 0 {
		return nil, errors.New("cast: not a SubRip or WebVTT file")
	}
	return []byte(out.String()), nil
}

// millis pads a SubRip fraction to WebVTT's three digits.
func millis(s string) string { return (s + "00")[:3] }
