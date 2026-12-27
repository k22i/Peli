//go:build darwin

package cast

/*
#include <stdlib.h>
#include "chromecast_browse_darwin.h"
*/
import "C"

import (
	"context"
	"errors"
	"net"
	"strconv"
	"sync"
	"time"

	"github.com/k22i/Peli/internal/safego"
)

var browseChromecasts browseFunc = dnssdBrowse

// dnssdBrowse browses through mDNSResponder until stopped.
func dnssdBrowse(found func(sighting), gone func(string)) (func(), error) {
	b := C.peli_cast_browse_start()
	if b == nil {
		return nil, errors.New("cast: DNS-SD browse failed")
	}
	ctx, cancel := context.WithCancel(context.Background())
	safego.Go("cast.dnssd", func() {
		defer C.peli_cast_browse_stop(b)
		var mu sync.Mutex
		// The interfaces each service is seen on: it is gone when none is.
		seen := map[string]map[uint32]bool{}
		for ctx.Err() == nil {
			n := C.peli_cast_browse_poll(b, 250)
			if n < 0 {
				return
			}
			for i := range int(n) {
				event := b.events[i]
				name, iface := C.GoString(&event.name[0]), uint32(event.iface)
				mu.Lock()
				if event.add == 0 {
					delete(seen[name], iface)
					if on, ok := seen[name]; ok && len(on) == 0 {
						delete(seen, name)
						gone(name)
					}
					mu.Unlock()
					continue
				}
				if seen[name] == nil {
					seen[name] = map[uint32]bool{}
				}
				seen[name][iface] = true
				mu.Unlock()
				safego.Go("cast.dnssd.resolve", func() {
					s, ok := resolveCast(ctx, event, name)
					mu.Lock()
					defer mu.Unlock()
					if ok && seen[name][iface] {
						found(s)
					}
				})
			}
		}
	})
	return cancel, nil
}

func resolveCast(ctx context.Context, event C.peliCastEvent, name string) (sighting, bool) {
	var out C.peliCastService
	if C.peli_cast_resolve(&event, 3000, &out) != 1 {
		return sighting{}, false
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	// The system's resolver answers .local names.
	ips, err := net.DefaultResolver.LookupNetIP(ctx, "ip4", C.GoString(&out.host[0]))
	if err != nil || len(ips) == 0 {
		return sighting{}, false
	}
	addr := net.JoinHostPort(ips[0].Unmap().String(), strconv.Itoa(int(out.port)))
	return castSighting(name, C.GoString(&out.id[0]), C.GoString(&out.fn[0]), C.GoString(&out.md[0]), addr), true
}
