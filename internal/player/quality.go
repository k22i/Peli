//go:build !ios

package player

import (
	"fmt"
	"log/slog"
	"strconv"

	"github.com/k22i/Peli/internal/playback"
	"github.com/k22i/Peli/internal/store"
)

// qualityProps are the mpv properties for q but the shaders (playback.ShadersFor):
// the scalers and debanding, motion smoothing, deinterlacing, then tone
// mapping (tone-mapping and target-peak come last: showHDR sets just those
// two).
func qualityProps(q store.Quality, hdrOut bool) [][2]string {
	props := playback.ScalingProps(q)
	if q.MotionSmoothing {
		props = append(props, [2]string{"video-sync", "display-resample"},
			[2]string{"interpolation", "yes"}, [2]string{"tscale", "oversample"})
	} else {
		props = append(props, [2]string{"video-sync", "audio"}, [2]string{"interpolation", "no"})
	}
	deint := map[string]string{"auto": "auto", "on": "yes", "off": "no"}[q.Deinterlace]
	props = append(props, [2]string{"deinterlace", deint})
	return append(props, playback.ToneProps(q, hdrOut)...)
}

// shadersFor delegates to the shared playback.ShadersFor.
func shadersFor(q store.Quality) []string {
	return playback.ShadersFor(q)
}

// qualityFor is the quality a file plays with: the one opts names, else
// the title's own, else this device's.
func (s *Service) qualityFor(opts LoadOptions) store.Quality {
	if opts.Quality != nil {
		return *opts.Quality
	}
	title, _ := s.adjustmentsFor(opts)
	return playback.QualityOf(nil, title, s.thisDevice())
}

// applyQuality sets q on the session: the properties, the shaders and the
// host's draw loop for motion smoothing.
func (s *Service) applyQuality(ses *session, q store.Quality) error {
	s.mu.Lock()
	s.quality = q
	hdr := s.state.HDR
	s.mu.Unlock()
	for _, p := range qualityProps(q, hdr) {
		if err := ses.m.setProperty(p[0], p[1]); err != nil {
			return fmt.Errorf("%s: %w", p[0], err)
		}
	}
	if err := ses.m.setStringList("glsl-shaders", shadersFor(q)); err != nil {
		return fmt.Errorf("glsl-shaders: %w", err)
	}
	fps := ses.host.smooth(q.MotionSmoothing)
	override := "0" // mpv's own guess
	if q.MotionSmoothing && fps > 0 {
		override = strconv.FormatFloat(fps, 'f', 3, 64)
	}
	if err := ses.m.setProperty("display-fps-override", override); err != nil {
		slog.Warn("player: display fps not set", "error", err)
	}
	return nil
}

// SetQuality renders the picture with quality from now on: the Picture &
// sound sheet's Quality tab calls it.
func (s *Service) SetQuality(quality store.Quality) error {
	if !quality.Valid() {
		return ErrInvalid
	}
	ses := s.current()
	if ses == nil {
		return ErrNotPlaying
	}
	return s.applyQuality(ses, quality)
}
