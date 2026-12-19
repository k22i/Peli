//go:build ios

package iosplayer

import (
	"errors"
	"fmt"
	"image"
	"image/png"
	"math"
	"os"
	"path/filepath"
	"strings"
	"unicode"

	"github.com/k22i/Peli/internal/iosshell"
	"github.com/k22i/Peli/internal/playback"
)

// Screenshots on iOS are written as PNGs in a dedicated folder inside TMPDIR
// and shared via the native iOS share sheet (iosshell.Platform.Share), so the
// user can Save Image to Photos, AirDrop, or Save to Files without requiring a
// Photos library permission prompt.

var screenshotDir = func() (string, error) {
	return filepath.Join(os.TempDir(), "peli-screenshots"), nil
}

// Screenshot saves the frame showing as a PNG, at the video's own size, with
// the subtitles mpv draws on it or without, and returns its path.
func (e *Engine) Screenshot(subtitles bool) (string, error) {
	ses := e.current()
	if ses == nil {
		return "", playback.ErrNotPlaying
	}
	flags := "video"
	if subtitles {
		flags = "subtitles"
	}
	v, err := ses.m.commandResult("screenshot-raw", flags, "bgr0")
	if err != nil {
		return "", notPlaying(err)
	}
	img, err := rawImage(v)
	v = nil
	if err != nil {
		return "", err
	}
	dir, err := screenshotDir()
	if err != nil {
		return "", fmt.Errorf("iosplayer: no folder for screenshots: %w", err)
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("iosplayer: screenshot folder: %w", err)
	}
	e.mu.Lock()
	name := screenshotName(e.nowPlaying, e.state.Position)
	e.mu.Unlock()
	return writePNG(dir, name, img)
}

// ShowScreenshot opens the iOS share sheet for a screenshot saved by
// Screenshot. Only paths directly inside the screenshots folder are shared.
func (e *Engine) ShowScreenshot(path string) error {
	dir, err := screenshotDir()
	if err != nil {
		return err
	}
	rel, err := filepath.Rel(dir, filepath.Clean(path))
	if err != nil || rel == "." || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) || filepath.Dir(rel) != "." {
		return playback.ErrInvalid
	}
	if _, err := os.Stat(path); err != nil {
		return playback.ErrInvalid
	}
	return iosshell.Platform{}.Share([]string{path})
}

func rawImage(v any) (*image.NRGBA, error) {
	m, _ := v.(map[string]any)
	data, _ := m["data"].([]byte)
	w, _ := m["w"].(int64)
	h, _ := m["h"].(int64)
	stride, _ := m["stride"].(int64)
	if w <= 0 || h <= 0 || stride < w*4 || int64(len(data)) < stride*h {
		return nil, errors.New("iosplayer: no frame to take")
	}
	// Swizzle BGR0 -> RGBA in-place to avoid allocating a second 33 MiB buffer on 4K frames.
	for y := range int(h) {
		row := data[int64(y)*stride:]
		for x := range int(w) {
			i := x * 4
			row[i], row[i+2], row[i+3] = row[i+2], row[i], 0xff
		}
	}
	return &image.NRGBA{
		Pix:    data[:int64(h)*stride],
		Stride: int(stride),
		Rect:   image.Rect(0, 0, int(w), int(h)),
	}, nil
}

func screenshotName(playing playback.NowPlaying, position float64) string {
	parts := []string{}
	for _, part := range []string{playing.Title, playing.Subtitle} {
		if part = cleanName(part); part != "" {
			parts = append(parts, part)
		}
	}
	title := strings.Join(parts, " – ")
	if title == "" {
		title = "Peli"
	}
	if r := []rune(title); len(r) > 120 {
		title = strings.TrimSpace(string(r[:120]))
	}
	t := int(math.Max(0, position))
	return fmt.Sprintf("%s %d.%02d.%02d", title, t/3600, t/60%60, t%60)
}

func cleanName(s string) string {
	s = strings.Map(func(r rune) rune {
		if strings.ContainsRune(`/\:*?"<>|`, r) || unicode.IsControl(r) {
			return ' '
		}
		return r
	}, s)
	return strings.Trim(strings.Join(strings.Fields(s), " "), ". ")
}

func writePNG(dir, name string, img image.Image) (string, error) {
	tmp, err := os.CreateTemp(dir, ".peli-shot-*.png")
	if err != nil {
		return "", fmt.Errorf("iosplayer: screenshot: %w", err)
	}
	defer os.Remove(tmp.Name())
	enc := png.Encoder{CompressionLevel: png.BestSpeed}
	if err := enc.Encode(tmp, img); err != nil {
		tmp.Close()
		return "", fmt.Errorf("iosplayer: screenshot: %w", err)
	}
	if err := tmp.Close(); err != nil {
		return "", fmt.Errorf("iosplayer: screenshot: %w", err)
	}
	for n := 1; n < 1000; n++ {
		path := filepath.Join(dir, name+".png")
		if n > 1 {
			path = filepath.Join(dir, fmt.Sprintf("%s %d.png", name, n))
		}
		if err := os.Link(tmp.Name(), path); err == nil {
			return path, nil
		} else if !errors.Is(err, os.ErrExist) {
			return "", fmt.Errorf("iosplayer: screenshot: %w", err)
		}
	}
	return "", errors.New("iosplayer: screenshot: no free name")
}
