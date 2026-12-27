package notify

import (
	"cmp"
	"slices"
	"strconv"
	"strings"

	"github.com/k22i/Peli/internal/links"
)

// platform is what a system does with reminders (ADR-0069).
type platform interface {
	permission() string
	request() (string, error)
	// pending lists the reminders still to be shown, every profile's.
	pending() ([]entry, error)
	// apply removes the reminders named by remove, then adds add, replacing
	// any with the same identifier.
	apply(remove []string, add []item) error
}

// entry is a pending reminder as far as choosing goes.
type entry struct {
	Ident string `json:"ident"`
	At    int64  `json:"at"`
}

// item is a reminder to hand to the system.
type item struct {
	Ident   string
	Profile uint64
	Reminder
}

// link is where a tap on the item goes.
func (i item) link() links.Link {
	return links.Link{Kind: links.KindTitle, ProfileID: i.Profile, Type: i.ContentType, ID: i.ContentID, VideoID: i.VideoID}
}

// prefix starts the identifiers of profileID's reminders.
func prefix(profileID uint64) string {
	return "episode:" + strconv.FormatUint(profileID, 10) + ":"
}

// split separates the pending reminders of profiles that exist from the
// identifiers of the rest.
func split(pending []entry, exists func(uint64) bool) (kept []entry, gone []string) {
	for _, e := range pending {
		owner, _, _ := strings.Cut(strings.TrimPrefix(e.Ident, "episode:"), ":")
		if id, err := strconv.ParseUint(owner, 10, 64); err == nil && !exists(id) {
			gone = append(gone, e.Ident)
		} else {
			kept = append(kept, e)
		}
	}
	return kept, gone
}

// plan works out what replacing profileID's reminders means: the soonest
// MaxReminders over all profiles stay, past ones are dropped, and whatever
// lost its place is removed. Another profile's evicted reminders come back
// only when that profile schedules again.
func plan(profileID uint64, reminders []Reminder, pending []entry, now int64) (remove []string, add []item) {
	own := prefix(profileID)
	byIdent := map[string]item{}
	for _, r := range reminders {
		ident := own + r.ID
		if r.At > now {
			byIdent[ident] = item{Ident: ident, Profile: profileID, Reminder: r}
		} else {
			delete(byIdent, ident)
		}
	}
	all := make([]entry, 0, len(byIdent)+len(pending))
	for ident, i := range byIdent {
		all = append(all, entry{ident, i.At})
	}
	for _, e := range pending {
		// One that is due this moment is left to show.
		if !strings.HasPrefix(e.Ident, own) && e.At > now {
			all = append(all, e)
		}
	}
	slices.SortFunc(all, func(a, b entry) int {
		return cmp.Or(cmp.Compare(a.At, b.At), strings.Compare(a.Ident, b.Ident))
	})
	kept := map[string]bool{}
	for _, e := range all[:min(len(all), MaxReminders)] {
		kept[e.Ident] = true
		if i, ok := byIdent[e.Ident]; ok {
			add = append(add, i)
		}
	}
	for _, e := range pending {
		if !kept[e.Ident] && (strings.HasPrefix(e.Ident, own) || e.At > now) {
			remove = append(remove, e.Ident)
		}
	}
	return remove, add
}
