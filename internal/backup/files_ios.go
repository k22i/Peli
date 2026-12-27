//go:build ios

package backup

/*
#cgo CFLAGS: -fobjc-arc
#cgo LDFLAGS: -framework UIKit -framework Foundation -framework UniformTypeIdentifiers
#include <stdlib.h>
#include "picker_ios.h"
*/
import "C"

import (
	"errors"
	"os"
	"path/filepath"
	"sync"
	"unsafe"
)

// documents is the system's document picker: a backup is exported from a
// temporary file, and opened as a temporary copy.
type documents struct{}

func newFiles() files { return documents{} }

var (
	// picking lets one picker up at a time; picked is its answer, "" for
	// cancelled.
	picking sync.Mutex
	picked  = make(chan string, 1)

	errNoScreen = errors.New("backup: nothing to show the picker over")
)

func (documents) save(name string, data []byte) (bool, error) {
	dir, err := os.MkdirTemp("", "peli-backup-*")
	if err != nil {
		return false, err
	}
	defer os.RemoveAll(dir)
	path := filepath.Join(dir, name)
	if err := writeFile(path, data); err != nil {
		return false, err
	}
	picking.Lock()
	defer picking.Unlock()
	cpath := C.CString(path)
	defer C.free(unsafe.Pointer(cpath))
	if C.peli_backup_export(cpath) != 0 {
		return false, errNoScreen
	}
	return <-picked != "", nil
}

func (documents) open() (string, func(), error) {
	picking.Lock()
	defer picking.Unlock()
	if C.peli_backup_import() != 0 {
		return "", nil, errNoScreen
	}
	path := <-picked
	// The picker hands over a copy in the app's own temporary folder.
	return path, func() { _ = os.Remove(path) }, nil
}

//export peliBackupPicked
func peliBackupPicked(path *C.char) {
	select {
	case picked <- C.GoString(path):
	default: // nobody is waiting
	}
}
