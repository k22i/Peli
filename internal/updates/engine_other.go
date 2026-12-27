//go:build !windows

package updates

import "github.com/wailsapp/wails/v3/pkg/updater"

// engineFor is Wails' updater as it is: its helper swaps the app.
func engineFor(u *updater.Updater) Engine { return u }
