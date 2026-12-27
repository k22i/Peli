package backup

import (
	"bytes"
	"encoding/json"
	"maps"
	"net/url"
	"slices"
	"strings"

	"github.com/k22i/Peli/internal/store"
)

// strip takes out of b what mustn't leave the device (ADR-0072). Built-in
// addons never go. Without options.Addons neither do the others, nor any
// address that is an addon's or looks like it carries a key: a configured
// addon's URL can hold a debrid key, and it turns up in artwork too.
func strip(b *store.Backup, options SaveOptions) error {
	if options.Addons {
		b.Addons = slices.DeleteFunc(b.Addons, func(a store.Addon) bool { return store.IsBuiltinAddon(a.URL) })
		return nil
	}
	var hosts []string
	for _, addon := range b.Addons {
		if u, err := url.Parse(addon.URL); err == nil && !store.IsBuiltinAddon(addon.URL) && u.Host != "" {
			hosts = append(hosts, strings.ToLower(u.Host))
		}
	}
	b.Addons = nil
	secret := func(s string) bool { return private(s, hosts) }

	for i := range b.Library {
		item := &b.Library[i]
		item.AddonBaseURL = ""
		for _, art := range []*string{&item.Poster, &item.Background, &item.Description} {
			if secret(*art) {
				*art = ""
			}
		}
	}
	// A record whose id is such an address can't be kept without it.
	b.Library = slices.DeleteFunc(b.Library, func(v store.LibraryItem) bool { return secret(v.ContentID) })
	b.Progress = slices.DeleteFunc(b.Progress, func(v store.Progress) bool { return secret(v.ContentID) || secret(v.VideoID) })
	b.Watched = slices.DeleteFunc(b.Watched, func(v store.WatchedItem) bool { return secret(v.ContentID) })
	maps.DeleteFunc(b.TitleAdjustments, func(id string, _ store.TitleAdjustments) bool { return secret(id) })
	maps.DeleteFunc(b.ContinueDismissed, func(id string, _ int64) bool { return secret(id) })

	if b.Settings != nil {
		var settings store.ProfileSettings
		if err := json.Unmarshal(b.Settings, &settings); err != nil {
			return err
		}
		if !store.IsBuiltinAddon(settings.AnimePosterAddon) {
			settings.AnimePosterAddon = ""
		}
		data, err := json.Marshal(settings)
		if err != nil {
			return err
		}
		b.Settings = data
	}
	// Nuvio's blobs hold more than Peli reads, so every string is checked.
	for _, blob := range []*json.RawMessage{&b.HomeLayout, &b.Collections} {
		if *blob == nil {
			continue
		}
		dec := json.NewDecoder(bytes.NewReader(*blob))
		dec.UseNumber()
		var v any
		if err := dec.Decode(&v); err != nil {
			return err
		}
		data, err := json.Marshal(blank(v, secret))
		if err != nil {
			return err
		}
		*blob = data
	}
	return nil
}

// blank returns v, decoded JSON, with every secret string emptied.
func blank(v any, secret func(string) bool) any {
	switch v := v.(type) {
	case string:
		if secret(v) {
			return ""
		}
	case []any:
		for i := range v {
			v[i] = blank(v[i], secret)
		}
	case map[string]any:
		for k := range v {
			v[k] = blank(v[k], secret)
		}
	}
	return v
}

// private reports whether s holds an address that mustn't be saved: one of
// the addons' hosts, one with a user name or a key in it, or RPDB's posters,
// whose path is the user's key.
func private(s string, hosts []string) bool {
	if !strings.Contains(s, "://") {
		return false
	}
	lower := strings.ToLower(s)
	if strings.Contains(lower, "ratingposterdb.com") ||
		slices.ContainsFunc(hosts, func(host string) bool { return strings.Contains(lower, host) }) {
		return true
	}
	u, err := url.Parse(s)
	if err != nil || u.User != nil {
		return true
	}
	for name := range u.Query() {
		name = strings.ToLower(name)
		for _, word := range []string{"key", "token", "auth", "pass", "secret", "sig"} {
			if strings.Contains(name, word) {
				return true
			}
		}
	}
	return false
}
