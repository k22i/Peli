package store

import (
	"bytes"
	"encoding/json"
	"fmt"

	bolt "go.etcd.io/bbolt"
)

// Change is one item from a backend's delta feed, to apply to the local store
// without queuing a push (ApplyChanges).
type Change struct {
	Surface Surface `json:"surface"`
	Op      Op      `json:"op"`
	// The item's key as a push names it. ApplyChanges works the key out from
	// Item again, so it only has to be right for a reader.
	Key string `json:"key"`
	// The item as the backend has it, or as it was before a delete. For the
	// addons and plugins surfaces, the whole list: they have no delta feed. For the
	// home layout and collections, Nuvio's whole blob, and a delete means
	// the backend has none.
	Item json.RawMessage `json:"item"`
}

// ApplyChanges writes changes from a backend's feed to profile id, in one
// transaction, and returns how many of them changed anything. Unlike the
// write methods it queues no push: the change came from the backend.
//
// It is meant to be applied again and again. The feed echoes our own writes
// back, without the origin to tell them apart, so a change that matches what
// is stored does nothing. A change to an item with a push still queued is
// skipped: the user changed it here since, and the push will overwrite the
// backend's copy. (An echo of an earlier write must not undo that newer one.)
// The exception is a watched upsert meeting a queued watched upsert, which
// drops the push: the backend already has the item.
//
// Conflicts. Library and watched items have no timestamp worth comparing, so
// the backend's copy wins, unless a push is queued as above. Progress is the
// one that is edited from several devices at once, and the backend drops
// pushes that come too soon after the last (a 200 all the same), so a pull
// can bring back an older position than ours that we thought was saved. Its
// rule is latest lastWatched wins for upserts: one older than the stored
// entry is skipped. Equal times take the backend's copy. A delete always
// applies (unless a push is queued): it carries the row as the backend last
// stored it, which is often a few seconds older than ours because the
// backend dropped our last small update, and comparing times kept entries
// the user had removed elsewhere. Watching it again here since would
// have queued a push, or, once sent, comes back as an upsert after the
// delete.
func (s *Store) ApplyChanges(id uint64, changes []Change) (applied int, err error) {
	err = s.update(id, func(p *bolt.Bucket) error {
		applied = 0
		for _, c := range changes {
			ok, err := applyChange(p, c)
			if err != nil {
				return fmt.Errorf("%w: %s %s: %v", ErrInvalidItem, c.Surface, c.Op, err)
			}
			if ok {
				applied++
			}
		}
		return nil
	})
	return applied, err
}

// target is where a change goes: a bucket (nil: the profile bucket itself),
// the key in it and the key of its push.
type target struct {
	bucket  []byte
	key     []byte
	pushKey string
	// The value to store; nil for a delete.
	value any
	// For progress, when the item was last watched: the later of two copies
	// wins, whatever order they arrive in.
	watchedAt *int64
}

func applyChange(p *bolt.Bucket, c Change) (bool, error) {
	if c.Op != OpUpsert && c.Op != OpDelete {
		return false, fmt.Errorf("unknown operation")
	}
	t, err := targetOf(c)
	if err != nil {
		return false, err
	}
	return applyTarget(p, c, t)
}

func applyTarget(p *bolt.Bucket, c Change, t target) (bool, error) {
	if c.Op != OpUpsert && c.Op != OpDelete {
		return false, fmt.Errorf("unknown operation")
	}
	outbox := p.Bucket(bucketOutbox)
	if queued := outbox.Get(joinKey(string(c.Surface), t.pushKey)); queued != nil {
		// A watched upsert says only that the item is watched, so one from
		// the backend settles a queued upsert of the same item: the backend
		// has it, whoever put it there (it makes one itself when progress
		// passes 90 %, and the push would only repeat it).
		var push Push
		if c.Surface != SurfaceWatched || c.Op != OpUpsert || json.Unmarshal(queued, &push) != nil || push.Op != OpUpsert {
			return false, nil
		}
		if err := outbox.Delete(joinKey(string(c.Surface), t.pushKey)); err != nil {
			return false, err
		}
	}
	dest := p
	if t.bucket != nil {
		dest = p.Bucket(t.bucket)
	}
	have := dest.Get(t.key)
	if have == nil && (c.Surface == SurfaceAddons || c.Surface == SurfacePlugins) {
		have = []byte("[]") // a profile never given a list has none
	}
	if c.Surface == SurfaceAddons {
		// Built-in addons stay where they were (#107).
		var mine []Addon
		if err := json.Unmarshal(have, &mine); err != nil {
			return false, err
		}
		t.value = keepBuiltins(mine, t.value.([]Addon))
	}
	if t.watchedAt != nil && have != nil && c.Op == OpUpsert {
		var stored Progress
		if err := json.Unmarshal(have, &stored); err != nil {
			return false, err
		}
		if stored.LastWatched > *t.watchedAt {
			return false, nil
		}
	}
	if c.Op == OpDelete {
		if have == nil {
			return false, nil
		}
		return true, dest.Delete(t.key)
	}
	want, err := json.Marshal(t.value)
	if err != nil {
		return false, err
	}
	if bytes.Equal(have, want) {
		return false, nil
	}
	if err := dest.Put(t.key, want); err != nil {
		return false, err
	}
	if c.Surface == SurfacePlugins {
		// A repository another device removed takes its plugins with it.
		return true, prunePluginCaches(p, t.value.([]PluginRepo))
	}
	return true, nil
}

// Reconcile makes profile id's surface (library, progress or watched) match
// snapshot, the backend's whole current list of it as upserts, in one
// transaction. Each item is applied as ApplyChanges would; then every local
// item the snapshot doesn't have is deleted, unless a push of it is queued
// (it was made here and isn't sent yet). It returns how many items changed.
//
// The delta feeds keep the store up to date between snapshots; a snapshot
// repairs what a feed can't: a change the store once skipped and the cursor
// has since gone past.
func (s *Store) Reconcile(id uint64, surface Surface, snapshot []Change) (changed int, err error) {
	var bucket []byte
	switch surface {
	case SurfaceLibrary:
		bucket = bucketLibrary
	case SurfaceProgress:
		bucket = bucketProgress
	case SurfaceWatched:
		bucket = bucketWatched
	default:
		return 0, fmt.Errorf("%w: no snapshot for %s", ErrInvalidItem, surface)
	}
	err = s.update(id, func(p *bolt.Bucket) error {
		changed = 0
		keep := map[string]bool{}
		for _, c := range snapshot {
			c.Surface, c.Op = surface, OpUpsert
			t, err := targetOf(c)
			if err != nil {
				return fmt.Errorf("%w: %s snapshot: %v", ErrInvalidItem, surface, err)
			}
			keep[string(t.key)] = true
			ok, err := applyTarget(p, c, t)
			if err != nil {
				return fmt.Errorf("%w: %s snapshot: %v", ErrInvalidItem, surface, err)
			}
			if ok {
				changed++
			}
		}
		dest, outbox := p.Bucket(bucket), p.Bucket(bucketOutbox)
		var gone [][]byte
		err := dest.ForEach(func(k, v []byte) error {
			if keep[string(k)] {
				return nil
			}
			var pushKey string
			if surface == SurfaceLibrary || surface == SurfaceProgress {
				pushKey = string(k)
			} else {
				t, err := targetOf(Change{Surface: surface, Op: OpDelete, Item: v})
				if err != nil {
					return nil // unreadable: leave it for the feed
				}
				pushKey = t.pushKey
			}
			if outbox.Get(joinKey(string(surface), pushKey)) != nil {
				return nil
			}
			gone = append(gone, bytes.Clone(k))
			return nil
		})
		if err != nil {
			return err
		}
		for _, k := range gone {
			if err := dest.Delete(k); err != nil {
				return err
			}
			changed++
		}
		return nil
	})
	return changed, err
}

// targetOf decodes c's item and works out where it lives.
func targetOf(c Change) (target, error) {
	switch c.Surface {
	case SurfaceLibrary:
		var item LibraryItem
		if err := json.Unmarshal(c.Item, &item); err != nil {
			return target{}, err
		}
		if item.ContentID == "" || item.ContentType == "" {
			return target{}, fmt.Errorf("library item needs a content ID and type")
		}
		key := libraryKey(item.ContentID, item.ContentType)
		return target{bucketLibrary, []byte(key), key, item, nil}, nil
	case SurfaceProgress:
		var entry Progress
		if err := json.Unmarshal(c.Item, &entry); err != nil {
			return target{}, err
		}
		if entry.ContentID == "" || entry.ContentType == "" {
			return target{}, fmt.Errorf("progress needs a content ID and type")
		}
		if entry.VideoID == "" {
			entry.VideoID = entry.ContentID
		}
		if entry.Key == "" {
			entry.Key = ProgressKey(entry.ContentID, entry.Season, entry.Episode)
		}
		return target{bucketProgress, []byte(entry.Key), entry.Key, entry, &entry.LastWatched}, nil
	case SurfaceWatched:
		var item WatchedItem
		if err := json.Unmarshal(c.Item, &item); err != nil {
			return target{}, err
		}
		if item.ContentID == "" || item.ContentType == "" {
			return target{}, fmt.Errorf("watched item needs a content ID and type")
		}
		return target{bucketWatched, watchedKey(item.ContentID, item.Season, item.Episode),
			watchedPushKey(item.ContentID, item.Season, item.Episode), item, nil}, nil
	case SurfaceAddons:
		addons := []Addon{}
		if err := json.Unmarshal(c.Item, &addons); err != nil {
			return target{}, err
		}
		if addons == nil {
			addons = []Addon{}
		}
		return target{nil, keyAddons, "", addons, nil}, nil
	case SurfacePlugins:
		repos := []PluginRepo{}
		if err := json.Unmarshal(c.Item, &repos); err != nil {
			return target{}, err
		}
		if repos == nil {
			repos = []PluginRepo{}
		}
		return target{nil, keyPluginRepos, "", repos, nil}, nil
	case SurfaceHomeLayout, SurfaceCollections:
		// Whole blobs, like addons; a delete is the backend having none.
		key, want := keyHomeLayout, byte('{')
		if c.Surface == SurfaceCollections {
			key, want = keyCollections, '['
		}
		if c.Op == OpDelete {
			return target{nil, key, "", nil, nil}, nil
		}
		blob, err := canonicalJSON(c.Item)
		if err != nil {
			return target{}, err
		}
		if blob[0] != want {
			return target{}, fmt.Errorf("%s isn't a JSON %s", c.Surface, map[byte]string{'{': "object", '[': "array"}[want])
		}
		return target{nil, key, "", json.RawMessage(blob), nil}, nil
	}
	return target{}, fmt.Errorf("unknown surface")
}

// PushKey returns the key a push of item on surface has in the outbox: what
// Push.Key and Change.Key hold.
func PushKey(surface Surface, item json.RawMessage) (string, error) {
	t, err := targetOf(Change{Surface: surface, Item: item})
	return t.pushKey, err
}
