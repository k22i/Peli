//go:build darwin

// The bridge to airplay.m, shared by macOS and iOS; airplay_darwin.m and
// airplay_ios.m hold what differs.

package cast

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Foundation -framework AVFoundation -framework AVKit -framework CoreMedia
#cgo !ios LDFLAGS: -framework AppKit
#cgo ios LDFLAGS: -framework UIKit
#include <pthread.h>
#include <stdlib.h>
#include "airplay.h"
*/
import "C"

import (
	"sync"
	"time"
	"unsafe"
)

// Events come from the main thread for whichever player was made last; an
// older one's are dropped.
var airplayNative struct {
	sync.Mutex
	id   int64
	sink func(airplayEvent)
}

type avPlayer struct{ id C.longlong }

// newAirPlay returns the receiver that plays through AVPlayer.
func newAirPlay(string) receiver {
	return &airplay{
		open: openAVPlayer,
		serve: func(media Media) (string, func(), error) {
			// "": the TV's address isn't known, the system talks to it.
			address, _, stop, err := serve(media, "")
			return address, stop, err
		},
		after: func(d time.Duration, f func()) func() {
			t := time.AfterFunc(d, f)
			return func() { t.Stop() }
		},
		onMain: func() bool { return C.pthread_main_np() != 0 },
		level:  1,
	}
}

func openAVPlayer(address string, sink func(airplayEvent)) (airplayPlayer, error) {
	airplayNative.Lock()
	airplayNative.id++
	airplayNative.sink = sink
	p := avPlayer{C.longlong(airplayNative.id)}
	airplayNative.Unlock()
	cs := C.CString(address)
	defer C.free(unsafe.Pointer(cs))
	C.peli_airplay_load(p.id, cs)
	return p, nil
}

func (p avPlayer) play()             { C.peli_airplay_play(p.id) }
func (p avPlayer) pause()            { C.peli_airplay_pause(p.id) }
func (p avPlayer) seek(to float64)   { C.peli_airplay_seek(p.id, C.double(to)) }
func (p avPlayer) volume(to float64) { C.peli_airplay_volume(p.id, C.double(to)) }
func (p avPlayer) release()          { C.peli_airplay_release(p.id) }

func (p avPlayer) muted(on bool) {
	var v C.int
	if on {
		v = 1
	}
	C.peli_airplay_muted(p.id, v)
}

//export peliAirPlayEvent
func peliAirPlayEvent(id C.longlong, kind, external, item, control C.int, position, duration C.double, domain *C.char, code C.long) {
	airplayNative.Lock()
	sink := airplayNative.sink
	current := int64(id) == airplayNative.id
	airplayNative.Unlock()
	if !current || sink == nil {
		return
	}
	e := airplayEvent{
		kind: int(kind), external: external != 0, item: int(item), control: int(control),
		position: float64(position), duration: float64(duration), code: int(code),
	}
	if domain != nil {
		e.domain = C.GoString(domain)
	}
	sink(e)
}
