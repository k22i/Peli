package party

// Going back to a party (ADR-0070). Parties live in memory, so a quit or a
// crash in the middle of one used to lose it. While this device is in a party
// it keeps the code in the keychain, and forgets it once the user leaves or
// the party is over. The code is what lets someone in, so it goes nowhere
// else: not the store, not a log, not an error.

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"log/slog"
	"strconv"
	"sync"
	"time"

	"github.com/k22i/Peli/internal/backend"
	"github.com/k22i/Peli/internal/secrets"
)

const (
	lastKey = "party.last"
	// How long after this device was last in a party it's still offered.
	lastFor = 8 * time.Hour
	// The title is only for showing; a long one mustn't outgrow what a
	// keychain item holds (secrets.MaxSize).
	lastTitleMax = 200
)

// Keychain is where the last party is kept: secrets.Keychain in the app.
type Keychain interface {
	Get(key string) (string, error)
	Set(key, value string) error
	Delete(key string) error
}

// UseKeychain has s remember its party in k. It isn't a method, so Wails
// doesn't bind it.
func UseKeychain(s *Service, k Keychain) {
	s.last.mu.Lock()
	s.last.k = k
	s.last.mu.Unlock()
}

// saved is the keychain item.
type saved struct {
	Code  string `json:"code"`
	Title string `json:"title"`
	// At is when this device was last in the party, unix ms.
	At int64 `json:"at"`
	// Who is a hash of the account and profile that joined: only they are
	// offered it.
	Who string `json:"who"`
}

// lastStore reaches the keychain off Service.mu: on macOS a call starts a
// process, and the player's gate waits on that lock. Changes queue and run
// one at a time, in the order they were made.
type lastStore struct {
	mu    sync.Mutex // guards k and queue
	k     Keychain
	queue []func(Keychain)
	io    sync.Mutex // held around keychain calls
}

func (l *lastStore) do(change func(Keychain)) {
	l.mu.Lock()
	defer l.mu.Unlock()
	if l.k == nil {
		return
	}
	l.queue = append(l.queue, change)
	go l.flush()
}

// flush returns once every change queued before it has been made.
func (l *lastStore) flush() {
	l.io.Lock()
	defer l.io.Unlock()
	l.mu.Lock()
	k, queue := l.k, l.queue
	l.queue = nil
	l.mu.Unlock()
	for _, change := range queue {
		change(k)
	}
}

// read is the party kept now, after the changes still queued.
func (l *lastStore) read() (saved, bool) {
	l.flush()
	l.io.Lock()
	defer l.io.Unlock()
	l.mu.Lock()
	k := l.k
	l.mu.Unlock()
	if k == nil {
		return saved{}, false
	}
	return readSaved(k)
}

func readSaved(k Keychain) (saved, bool) {
	raw, err := k.Get(lastKey)
	if err != nil {
		if !errors.Is(err, secrets.ErrNotFound) {
			slog.Debug("reading the last watch party failed", "err", err)
		}
		return saved{}, false
	}
	var out saved
	if json.Unmarshal([]byte(raw), &out) != nil || len(out.Code) != codeLength {
		return saved{}, false
	}
	return out, true
}

func deleteSaved(k Keychain) {
	if err := k.Delete(lastKey); err != nil {
		slog.Warn("forgetting the last watch party failed", "err", err)
	}
}

// ownerOf names who is in a party without keeping the account's id, or ""
// when the account isn't known.
func ownerOf(me Me) string {
	if me.Account == "" {
		return ""
	}
	sum := sha256.Sum256([]byte(me.Account + "\x00" + strconv.FormatUint(me.ProfileID, 10)))
	return hex.EncodeToString(sum[:])
}

// remember keeps sess as the party to go back to, last seen now. s.mu is
// held.
func (s *Service) remember(sess *session) {
	if s.cur != sess || sess.owner == "" {
		return
	}
	title := []rune(mediaTitle(sess.media))
	item := saved{
		Code: sess.code, Title: string(title[:min(len(title), lastTitleMax)]),
		At: s.now().UnixMilli(), Who: sess.owner,
	}
	s.last.do(func(k Keychain) {
		raw, err := json.Marshal(item)
		if err == nil {
			err = k.Set(lastKey, string(raw))
		}
		if err != nil {
			slog.Warn("remembering the watch party failed", "err", err)
		}
	})
}

// forget drops the remembered party if it's the one with code: a wrong code
// typed by hand mustn't take away the party the user was in.
func (s *Service) forget(code string) {
	s.last.do(func(k Keychain) {
		if item, ok := readSaved(k); ok && item.Code == code {
			deleteSaved(k)
		}
	})
}

// gone is true for a refusal that means there's no going back.
func gone(code string) bool {
	switch code {
	case backend.PartyEnded, backend.PartyRemoved, backend.PartyNotFound:
		return true
	}
	return false
}

// LastParty returns the party to offer going back to, nil for none: the one
// this device was in when Peli stopped without leaving it, while it's fresh,
// for the account and profile that joined it, and never for a kids profile.
func (s *Service) LastParty() *LastParty {
	item, ok := s.last.read()
	if !ok {
		return nil
	}
	if s.now().Sub(time.UnixMilli(item.At)) > lastFor {
		s.forget(item.Code)
		return nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cur != nil || s.unavailable() != "" {
		return nil
	}
	if me, err := s.who(); err != nil || ownerOf(me) != item.Who {
		return nil
	}
	return &LastParty{Code: item.Code, Title: item.Title, At: item.At}
}

// ForgetLastParty drops it: the user said no.
func (s *Service) ForgetLastParty() {
	s.last.do(deleteSaved)
	s.last.flush()
}
