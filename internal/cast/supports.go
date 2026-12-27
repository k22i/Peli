package cast

import (
	"net/url"
	"path"
	"slices"
	"strings"
)

// Peli doesn't convert video (ADR-0068), so what a TV can play is decided
// from the container and the codecs the player knows of.

// containerOf names media's container, or "" when nothing says. The file's
// extension is believed before the server's content type, which debrid hosts
// often get wrong.
func containerOf(media Media) string {
	urlExt := ""
	if u, err := url.Parse(media.URL); err == nil {
		urlExt = strings.ToLower(path.Ext(u.Path))
	}
	contentType, _, _ := strings.Cut(strings.ToLower(media.ContentType), ";")
	contentType = strings.TrimSpace(contentType)
	if strings.Contains(contentType, "mpegurl") || urlExt == ".m3u8" {
		return "hls"
	}
	for _, ext := range []string{strings.ToLower(path.Ext(media.Filename)), urlExt} {
		switch ext {
		case ".m3u8":
			return "hls"
		case ".mp4", ".m4v", ".mkv", ".webm", ".mov", ".avi", ".ts", ".m2ts", ".wmv", ".flv", ".mpg", ".mpeg", ".iso":
			return ext[1:]
		}
	}
	switch contentType {
	case "video/mp4":
		return "mp4"
	case "video/x-m4v":
		return "m4v"
	case "video/webm":
		return "webm"
	case "video/x-matroska", "video/matroska":
		return "mkv"
	case "video/quicktime":
		return "mov"
	case "video/x-msvideo":
		return "avi"
	case "video/mp2t":
		return "ts"
	}
	return ""
}

func videoCodec(name string) string {
	switch name = strings.ToLower(strings.TrimSpace(name)); name {
	case "avc", "avc1", "x264", "h.264":
		return "h264"
	case "h265", "hvc1", "hev1", "x265", "h.265":
		return "hevc"
	case "av01":
		return "av1"
	}
	return name
}

func audioCodec(name string) string {
	switch name = strings.ToLower(strings.TrimSpace(name)); name {
	case "mp3float":
		return "mp3"
	case "ac-3", "a52":
		return "ac3"
	case "e-ac-3", "ec-3", "ec3":
		return "eac3"
	case "dca", "dts-hd":
		return "dts"
	case "mlp":
		return "truehd"
	}
	return name
}

// profile is what one kind of TV plays. maybe lists what only some models do.
type profile struct {
	containers, video, audio, maybe []string
}

var profiles = map[string]profile{
	KindChromecast: {
		containers: []string{"mp4", "m4v", "webm", "mkv", "hls"},
		video:      []string{"h264", "hevc", "vp8", "vp9", "av1"},
		audio:      []string{"aac", "mp3", "opus", "vorbis", "flac", "ac3", "eac3"},
		maybe:      []string{"mkv", "hevc", "av1", "ac3", "eac3"},
	},
	KindAirPlay: {
		containers: []string{"mp4", "m4v", "mov", "hls"},
		video:      []string{"h264", "hevc"},
		audio:      []string{"aac", "ac3", "eac3", "alac", "mp3"},
	},
}

// Supports says whether kind can play media.
func (s *Service) Supports(kind string, media Media) Support {
	p, ok := profiles[kind]
	switch {
	case !ok:
		return Support{Reason: CodeUnsupported, Sure: true}
	case media.Torrent:
		return Support{Reason: CodeTorrent, Sure: true}
	}
	container, video, audio := containerOf(media), videoCodec(media.VideoCodec), audioCodec(media.AudioCodec)
	no := Support{Reason: CodeFormat, Sure: true}
	if container != "" && !slices.Contains(p.containers, container) ||
		video != "" && !slices.Contains(p.video, video) ||
		audio != "" && !slices.Contains(p.audio, audio) {
		return no
	}
	// A playlist that needs headers can't go through Peli's server, which
	// serves one registered item and not the segments a playlist names.
	if container == "hls" && needsProxy(media) {
		return no
	}
	sure := container != "" && video != "" && audio != "" &&
		!slices.Contains(p.maybe, container) && !slices.Contains(p.maybe, video) && !slices.Contains(p.maybe, audio)
	return Support{OK: true, Sure: sure}
}
