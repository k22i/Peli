package diagnostics

import (
	"bufio"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
)

// RingLines is how many log lines the ring keeps: about the last few minutes
// of a busy session, a few hundred KB.
const RingLines = 2000

// Ring is the last log lines in memory (#127), so a device can share what
// happened without a Mac on its console. It is an io.Writer: each Write is
// one line (a slog text record), split again on newlines to be safe.
type Ring struct {
	mu      sync.Mutex
	lines   []string
	next    int
	full    bool
	seq     uint64
	flushed uint64
}

// NewRing keeps the last n lines.
func NewRing(n int) *Ring {
	if n < 1 {
		n = 1
	}
	return &Ring{lines: make([]string, n)}
}

func (r *Ring) Write(p []byte) (int, error) {
	text := strings.TrimRight(string(p), "\n")
	r.mu.Lock()
	for line := range strings.SplitSeq(text, "\n") {
		r.lines[r.next] = line
		r.next = (r.next + 1) % len(r.lines)
		if r.next == 0 {
			r.full = true
		}
		r.seq++
	}
	r.mu.Unlock()
	return len(p), nil
}

// Lines is what the ring holds, oldest first.
func (r *Ring) Lines() []string {
	r.mu.Lock()
	defer r.mu.Unlock()
	if !r.full {
		return append([]string(nil), r.lines[:r.next]...)
	}
	out := make([]string, 0, len(r.lines))
	out = append(out, r.lines[r.next:]...)
	return append(out, r.lines[:r.next]...)
}

// WriteFile writes the ring to path, replacing it whole (a temporary file,
// then a rename, so a crash mid-write leaves the old file). Skips writing if
// no new lines arrived since the last flush to path.
func (r *Ring) WriteFile(path string) error {
	r.mu.Lock()
	seq := r.seq
	if seq == r.flushed {
		if _, err := os.Stat(path); err == nil {
			r.mu.Unlock()
			return nil
		}
	}
	var lines []string
	if !r.full {
		lines = append([]string(nil), r.lines[:r.next]...)
	} else {
		lines = make([]string, 0, len(r.lines))
		lines = append(lines, r.lines[r.next:]...)
		lines = append(lines, r.lines[:r.next]...)
	}
	r.mu.Unlock()

	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	tmp := path + ".tmp"
	f, err := os.OpenFile(tmp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o644)
	if err != nil {
		return err
	}
	bw := bufio.NewWriterSize(f, 16<<10)
	for _, line := range lines {
		if _, err := bw.WriteString(line); err != nil {
			f.Close()
			_ = os.Remove(tmp)
			return err
		}
		if err := bw.WriteByte('\n'); err != nil {
			f.Close()
			_ = os.Remove(tmp)
			return err
		}
	}
	if err := bw.Flush(); err != nil {
		f.Close()
		_ = os.Remove(tmp)
		return err
	}
	if err := f.Close(); err != nil {
		_ = os.Remove(tmp)
		return err
	}
	if err := os.Rename(tmp, path); err != nil {
		return err
	}
	r.mu.Lock()
	if seq > r.flushed {
		r.flushed = seq
	}
	r.mu.Unlock()
	return nil
}

// NewHandler is slog's text handler writing to both out (stderr, for the
// console) and the ring.
func NewHandler(out io.Writer, ring *Ring) slog.Handler {
	return slog.NewTextHandler(io.MultiWriter(out, ring), &slog.HandlerOptions{Level: slog.LevelInfo})
}
