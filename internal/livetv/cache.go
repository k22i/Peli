package livetv

import (
	"bufio"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"os"
	"path/filepath"
	"time"
)

// What a source's cache folder holds: the parsed playlist with its stream
// URLs (hence 0600), the parsed guide, and what the last refresh made of them.
const (
	filePlaylist = "playlist.json"
	fileGuide    = "guide.json"
	fileStatus   = "status.json"

	folderMode = 0o700
	fileMode   = 0o600
)

// playlistFile is playlist.json: the header's guide URLs, the entries with
// their stream URLs, and each entry's Channel.
type playlistFile struct {
	GuideURLs []string  `json:"guideUrls"`
	Entries   []Entry   `json:"entries"`
	Channels  []Channel `json:"channels"`
	// An Xtream server's time zone, which its catch-up links are written in.
	TimeZone  string `json:"timeZone,omitempty"`
	UTCOffset int    `json:"utcOffset,omitempty"`
}

// zone is the zone catch-up links' dates are written in: the server's where
// it said, else this device's.
func (p playlistFile) zone() *time.Location {
	if p.TimeZone != "" {
		if loc, err := time.LoadLocation(p.TimeZone); err == nil {
			return loc
		}
	}
	if p.TimeZone != "" || p.UTCOffset != 0 {
		return time.FixedZone("server", p.UTCOffset)
	}
	return time.Local
}

// guideFile is guide.json: the programmes kept, by our channel id.
type guideFile struct {
	Programmes map[string][]Programme `json:"programmes"`
}

// status is what the last refreshes found, for the frontend and for deciding
// when to refresh again. Times are unix ms; lastTry is the last refresh's
// start, so a failing source is left alone for a while.
type status struct {
	PlaylistAt        int64    `json:"playlistAt"`
	GuideAt           int64    `json:"guideAt"`
	PlaylistError     string   `json:"playlistError"`
	GuideError        string   `json:"guideError"`
	Channels          int      `json:"channels"`
	GuideChannels     int      `json:"guideChannels"`
	Programmes        int      `json:"programmes"`
	GuideFromPlaylist bool     `json:"guideFromPlaylist"`
	HasGuide          bool     `json:"hasGuide"`
	LastTry           int64    `json:"lastTry"`
	GuideURLs         []string `json:"guideUrls,omitempty"`
}

// entryStream keeps only the stream fields from Entry, avoiding duplicating
// Channel's metadata strings (Name, TvgID, TvgName, Logo, Group) in memory.
type entryStream struct {
	URL       string
	Headers   map[string]string
	UserAgent string
	CatchUp   string
}

// loaded is a source kept in memory: its status and, when full is true, its
// parsed playlist and guide. The playlist's stream URLs are here, so it never
// leaves the process except through Stream.
type loaded struct {
	status   status
	full     bool
	channels []Channel
	streams  []entryStream
	index    map[string]int // channel id → index
	guide    map[string][]Programme
	zone     *time.Location // for catch-up links
}

// put replaces what was parsed of the playlist. index is how a channel id
// finds its entry, since ChannelsOf and ParsePlaylist share an order.
func (l *loaded) put(p playlistFile) {
	l.full = true
	l.channels = p.Channels
	l.streams = make([]entryStream, len(p.Entries))
	for i, e := range p.Entries {
		var hdrs map[string]string
		if len(e.Headers) > 0 {
			hdrs = e.Headers
		}
		l.streams[i] = entryStream{
			URL:       e.URL,
			Headers:   hdrs,
			UserAgent: e.UserAgent,
			CatchUp:   e.CatchUp,
		}
	}
	l.zone = p.zone()
	l.index = make(map[string]int, len(p.Channels))
	for i, channel := range p.Channels {
		l.index[channel.ID] = i
	}
}

// statusLocked returns id's status without loading playlist.json or guide.json
// from disk. s.mu must be held on entry and remains held on return.
func (s *Service) statusLocked(id string) status {
	if l, ok := s.sources[id]; ok {
		return l.status
	}
	if !s.caching() {
		l := &loaded{full: true, index: map[string]int{}, guide: map[string][]Programme{}}
		s.sources[id] = l
		return l.status
	}
	folder := s.folder(id)
	s.mu.Unlock()
	var st status
	if err := readJSON(filepath.Join(folder, fileStatus), &st); err != nil {
		warnCache(id, "status", err)
	}
	s.mu.Lock()
	if l, ok := s.sources[id]; ok {
		return l.status
	}
	s.sources[id] = &loaded{status: st}
	return st
}

// EvictCache drops in-memory playlists and guides for disk-backed sources,
// keeping only their tiny status structs so Sources() and due() stay fast.
// Channels and guides reload transparently from disk on next Live TV access.
func (s *Service) EvictCache() {
	if !s.caching() {
		return
	}
	s.mu.Lock()
	for _, l := range s.sources {
		if l.full {
			l.channels = nil
			l.streams = nil
			l.index = nil
			l.guide = nil
			l.full = false
		}
	}
	s.mu.Unlock()
}

// folder is where a source's cache lives.
func (s *Service) folder(id string) string {
	return filepath.Join(s.cfg.CacheDir, id)
}

// caching says whether a cache folder is configured. Without one the parsed
// results stay in memory only.
func (s *Service) caching() bool { return s.cfg.CacheDir != "" }

// ensureLocked returns id's fully loaded state, reading it from the disk outside
// s.mu the first time. s.mu must be held on entry and remains held on return;
// concurrent misses for the same id share one disk load.
func (s *Service) ensureLocked(id string) *loaded {
	for {
		if l, ok := s.sources[id]; ok && l.full {
			return l
		}
		if ch, ok := s.loading[id]; ok {
			s.mu.Unlock()
			<-ch
			s.mu.Lock()
			continue
		}
		ch := make(chan struct{})
		s.loading[id] = ch
		s.mu.Unlock()
		l := s.readSource(id)
		s.mu.Lock()
		if s.loading[id] == ch {
			delete(s.loading, id)
			if existing, ok := s.sources[id]; !ok || !existing.full {
				s.sources[id] = l
			}
		}
		close(ch)
		if existing, ok := s.sources[id]; ok && existing.full {
			return existing
		}
		return l
	}
}

// readSource reads id's cache folder. A missing or corrupt file counts as
// empty: the next refresh writes it again.
func (s *Service) readSource(id string) *loaded {
	l := &loaded{full: true, index: map[string]int{}, guide: map[string][]Programme{}}
	if !s.caching() {
		return l
	}
	folder := s.folder(id)
	if err := readJSON(filepath.Join(folder, fileStatus), &l.status); err != nil {
		warnCache(id, "status", err)
	}
	var playlist playlistFile
	if err := readJSON(filepath.Join(folder, filePlaylist), &playlist); err != nil {
		warnCache(id, "playlist", err)
	}
	l.put(playlist)
	var guide guideFile
	if err := readJSON(filepath.Join(folder, fileGuide), &guide); err != nil {
		warnCache(id, "guide", err)
	}
	if guide.Programmes != nil {
		l.guide = guide.Programmes
	}
	return l
}

// cachedGuideURLs reads id's cached playlist's guide URLs. A refresh that only
// needs the guide may not have parsed the playlist itself.
func (s *Service) cachedGuideURLs(id string) []string {
	if !s.caching() {
		return nil
	}
	var st status
	if err := readJSON(filepath.Join(s.folder(id), fileStatus), &st); err == nil && len(st.GuideURLs) > 0 {
		return st.GuideURLs
	}
	var playlist playlistFile
	if err := readJSON(filepath.Join(s.folder(id), filePlaylist), &playlist); err != nil {
		return nil
	}
	return playlist.GuideURLs
}

// save writes one of a source's cache files. The write goes to a temporary
// file in the same folder and is renamed into place, so a crash leaves the
// last good copy rather than half of this one.
func (s *Service) save(id, name string, v any) error {
	if !s.caching() {
		return nil
	}
	return writeJSON(filepath.Join(s.folder(id), name), v)
}

// forgetCache deletes a source's parsed playlist and guide.
func (s *Service) forgetCache(id string) {
	if !s.caching() {
		return
	}
	if err := os.RemoveAll(s.folder(id)); err != nil {
		slog.Warn("livetv: cache", "source", id, "code", CodeFailed)
	}
}

// warnCache logs a cache file that couldn't be read. One that isn't there yet
// is a source's first run, not a warning: the next refresh writes it. A
// corrupt file, or a folder we can't read, is worth saying.
func warnCache(id, part string, err error) {
	if errors.Is(err, fs.ErrNotExist) {
		return
	}
	slog.Warn("livetv: cache", "source", id, "part", part, "code", CodeFailed)
}

// readJSON streams a cache file into v without holding the raw JSON bytes and
// decoded structs in memory at the same time.
func readJSON(path string, v any) error {
	f, err := os.Open(path)
	if err != nil {
		return err
	}
	defer f.Close()
	return json.NewDecoder(bufio.NewReader(f)).Decode(v)
}

// writeJSON writes v to path atomically, readable only by the user: the file
// can hold a channel's stream URL with a username and password in it.
func writeJSON(path string, v any) error {
	folder := filepath.Dir(path)
	if err := os.MkdirAll(folder, folderMode); err != nil {
		return err
	}
	f, err := os.CreateTemp(folder, ".tmp-*")
	if err != nil {
		return err
	}
	temp := f.Name()
	// A no-op once the rename below has taken the file away.
	defer os.Remove(temp)
	if err := f.Chmod(fileMode); err != nil {
		f.Close()
		return err
	}
	bw := bufio.NewWriter(f)
	if err := json.NewEncoder(bw).Encode(v); err != nil {
		f.Close()
		return err
	}
	if err := bw.Flush(); err != nil {
		f.Close()
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	return os.Rename(temp, path)
}
