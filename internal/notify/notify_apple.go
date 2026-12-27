//go:build darwin

package notify

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework Foundation -framework UserNotifications
#cgo !ios LDFLAGS: -framework AppKit
#cgo ios LDFLAGS: -framework UIKit
#include <stdlib.h>
#include "notify_apple.h"
*/
import "C"

import (
	"encoding/json"
	"errors"
	"strconv"
	"unsafe"

	"github.com/k22i/Peli/internal/links"
)

// apple is UNUserNotificationCenter, on macOS and iOS: the system keeps the
// schedule, so reminders come with Peli closed. Every call answers
// unsupported, and does nothing, in a binary with no bundle identifier.
type apple struct{}

func newPlatform() platform { return apple{} }

var permissions = map[C.int]string{
	C.PELI_NOTIFY_GRANTED:      PermissionGranted,
	C.PELI_NOTIFY_DENIED:       PermissionDenied,
	C.PELI_NOTIFY_UNDETERMINED: PermissionUndetermined,
	C.PELI_NOTIFY_UNSUPPORTED:  PermissionUnsupported,
}

func (apple) permission() string { return permissions[C.peli_notify_permission()] }

func (apple) request() (string, error) { return permissions[C.peli_notify_request()], nil }

func (apple) pending() ([]entry, error) {
	raw := C.peli_notify_pending()
	if raw == nil {
		return nil, errors.New("notify: no pending list")
	}
	defer C.free(unsafe.Pointer(raw))
	var entries []entry
	err := json.Unmarshal([]byte(C.GoString(raw)), &entries)
	return entries, err
}

// request is an item as notify_apple.m reads it.
type request struct {
	Ident   string `json:"ident"`
	Title   string `json:"title"`
	Body    string `json:"body"`
	At      int64  `json:"at"`
	Profile string `json:"profile"`
	Type    string `json:"type"`
	ID      string `json:"id"`
	VideoID string `json:"videoId"`
}

func (apple) apply(remove []string, add []item) error {
	requests := make([]request, len(add))
	for n, i := range add {
		requests[n] = request{
			Ident: i.Ident, Title: i.Title, Body: i.Body, At: i.At,
			Profile: strconv.FormatUint(i.Profile, 10), Type: i.ContentType, ID: i.ContentID, VideoID: i.VideoID,
		}
	}
	removeJSON, err := json.Marshal(append([]string{}, remove...))
	if err != nil {
		return err
	}
	addJSON, err := json.Marshal(requests)
	if err != nil {
		return err
	}
	cr, ca := C.CString(string(removeJSON)), C.CString(string(addJSON))
	defer C.free(unsafe.Pointer(cr))
	defer C.free(unsafe.Pointer(ca))
	if C.peli_notify_apply(cr, ca) != 0 {
		return errors.New("notify: the system refused a reminder")
	}
	return nil
}

// peliNotifyTapped is a tap on a reminder, from a running app or the one the
// tap launched.
//
//export peliNotifyTapped
func peliNotifyTapped(profile, contentType, id, videoID *C.char) {
	profileID, _ := strconv.ParseUint(C.GoString(profile), 10, 64)
	i := item{Profile: profileID, Reminder: Reminder{
		ContentType: C.GoString(contentType), ContentID: C.GoString(id), VideoID: C.GoString(videoID),
	}}
	if i.ContentType == "" || i.ContentID == "" {
		return
	}
	links.Fire(i.link())
}
