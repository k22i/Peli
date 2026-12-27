//go:build !ios

package backup

import (
	"errors"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// dialogs are the system's save and open panels.
type dialogs struct{}

func newFiles() files { return dialogs{} }

var errNotRunning = errors.New("backup: the app isn't running")

func (dialogs) save(name string, data []byte) (bool, error) {
	app := application.Get()
	if app == nil {
		return false, errNotRunning
	}
	path, err := app.Dialog.SaveFile().
		SetFilename(name).
		CanCreateDirectories(true).
		PromptForSingleSelection()
	if err != nil || path == "" {
		// Wails reports a cancelled dialog as an empty path.
		return false, nil
	}
	if err := writeFile(path, data); err != nil {
		return false, err
	}
	return true, nil
}

func (dialogs) open() (string, func(), error) {
	app := application.Get()
	if app == nil {
		return "", nil, errNotRunning
	}
	path, err := app.Dialog.OpenFile().
		SetTitle("Choose a Peli backup").
		AddFilter("Peli backup", "*."+extension).
		PromptForSingleSelection()
	if err != nil {
		path = "" // cancelled
	}
	return path, func() {}, nil
}
