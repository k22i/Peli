package updates

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// Windows' rules for updating (ADR-0073), with no Windows API in them, so
// they're tested on every OS. installed_windows.go reads the files.

// uninstaller is what the NSIS installer leaves beside peli.exe. A copy
// without it (a build folder, a copied .exe) wasn't installed, and running
// the installer wouldn't update it.
const uninstaller = "uninstall.exe"

// stagingPrefix names the folder Wails downloads an update into, beside the
// running executable.
const stagingPrefix = "wails-update-"

// windowsWhere is exe itself, if the installer can replace it without asking
// for administrator rights.
func windowsWhere(exe string) (string, Reason) {
	dir := filepath.Dir(exe)
	if _, err := os.Stat(filepath.Join(dir, uninstaller)); err != nil {
		return "", NotInstalled
	}
	// Windows' permission bits say nothing: only writing tells.
	probe, err := os.CreateTemp(dir, ".peli-write-*")
	if err != nil {
		return "", ReadOnly
	}
	_ = probe.Close()
	_ = os.Remove(probe.Name())
	return exe, ""
}

// sweepStaging removes earlier updates' downloads from dir. The installer
// runs from one, so it can't remove its own.
func sweepStaging(dir string) {
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	for _, e := range entries {
		if e.IsDir() && strings.HasPrefix(e.Name(), stagingPrefix) {
			_ = os.RemoveAll(filepath.Join(dir, e.Name()))
		}
	}
}

// peInfo is what Peli reads from a Windows executable before trusting it.
type peInfo struct {
	// Product and Version are the version resource's ProductName and
	// ProductVersion.
	Product, Version string
	// Signed: the file carries an Authenticode signature. Valid: Windows
	// accepts it. Publisher is the signing certificate's subject.
	Signed, Valid bool
	Publisher     string
}

// checkInstaller is whether staged, a downloaded installer, may replace the
// copy at target: the release the feed named, of the same app, from the same
// publisher.
func checkInstaller(staged, target, version string, inspect func(string) (peInfo, error)) error {
	if !strings.EqualFold(filepath.Ext(staged), ".exe") {
		return fmt.Errorf("%w: %s isn't an installer", ErrMismatch, filepath.Base(staged))
	}
	got, err := inspect(staged)
	if err != nil {
		return fmt.Errorf("%w: reading %s: %v", ErrMismatch, filepath.Base(staged), err)
	}
	// The feed's version isn't signed, the file is: an old release offered
	// under a new version number stops here.
	if got.Version != version {
		return fmt.Errorf("%w: the feed said %s, the installer is %q", ErrMismatch, version, got.Version)
	}
	running, err := inspect(target)
	if err != nil {
		return fmt.Errorf("updates: reading %s: %w", filepath.Base(target), err)
	}
	if got.Product == "" || got.Product != running.Product {
		return fmt.Errorf("%w: it's %q, not %q", ErrMismatch, got.Product, running.Product)
	}
	// A signature that is there must hold. An unsigned copy needs none: the
	// feed's signature already covers the download, as for ad-hoc macOS.
	if got.Signed && !got.Valid {
		return fmt.Errorf("%w: the installer's signature isn't valid", ErrMismatch)
	}
	if running.Signed && (!got.Signed || running.Publisher == "" || got.Publisher != running.Publisher) {
		return fmt.Errorf("%w: not signed by the same publisher", ErrMismatch)
	}
	return nil
}

// installerCommandLine runs setup silently over the copy in dir and has it
// open Peli again. NSIS takes /D= only as the last argument and unquoted,
// spaces and all, so os/exec's quoting can't be used.
func installerCommandLine(setup, dir string) string {
	return `"` + setup + `" /S /UPDATE /D=` + dir
}
