package updates

import (
	"errors"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestWindowsWhere(t *testing.T) {
	dir := t.TempDir()
	exe := filepath.Join(dir, "peli.exe")
	if _, reason := windowsWhere(exe); reason != NotInstalled {
		t.Fatalf("no uninstaller: reason %q, want %q", reason, NotInstalled)
	}
	if err := os.WriteFile(filepath.Join(dir, uninstaller), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	if got, reason := windowsWhere(exe); got != exe || reason != "" {
		t.Fatalf("installed: %q, %q; want the executable", got, reason)
	}
	if runtime.GOOS == "windows" || os.Geteuid() == 0 {
		return // a read-only folder can't be made with permission bits
	}
	if err := os.Chmod(dir, 0o555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(dir, 0o755) })
	if _, reason := windowsWhere(exe); reason != ReadOnly {
		t.Fatalf("read-only folder: reason %q, want %q", reason, ReadOnly)
	}
}

func TestSweepStagingRemovesOnlyDownloads(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{stagingPrefix + "123", "licences"} {
		if err := os.MkdirAll(filepath.Join(dir, name), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	sweepStaging(dir)
	left, err := os.ReadDir(dir)
	if err != nil || len(left) != 1 || left[0].Name() != "licences" {
		t.Fatalf("left %v, %v; want only licences", left, err)
	}
}

func TestCheckInstaller(t *testing.T) {
	unsigned := peInfo{Product: "Peli", Version: "0.1.0"}
	release := peInfo{Product: "Peli", Version: "0.2.0"}
	signedBy := func(i peInfo, publisher string) peInfo {
		i.Signed, i.Valid, i.Publisher = true, true, publisher
		return i
	}
	broken := signedBy(release, "k22i")
	broken.Valid = false

	for name, tc := range map[string]struct {
		staged          string
		running, update peInfo
		ok              bool
	}{
		"unsigned over unsigned":         {"setup.exe", unsigned, release, true},
		"signed over unsigned":           {"setup.exe", unsigned, signedBy(release, "k22i"), true},
		"same publisher":                 {"setup.exe", signedBy(unsigned, "k22i"), signedBy(release, "k22i"), true},
		"unsigned over signed":           {"setup.exe", signedBy(unsigned, "k22i"), release, false},
		"another publisher":              {"setup.exe", signedBy(unsigned, "k22i"), signedBy(release, "other"), false},
		"publisher unreadable":           {"setup.exe", signedBy(unsigned, ""), signedBy(release, ""), false},
		"broken signature, unsigned run": {"setup.exe", unsigned, broken, false},
		"older release as the new one":   {"setup.exe", unsigned, peInfo{Product: "Peli", Version: "0.0.9"}, false},
		"another app":                    {"setup.exe", unsigned, peInfo{Product: "Other", Version: "0.2.0"}, false},
		"not an installer":               {"peli.zip", unsigned, release, false},
	} {
		t.Run(name, func(t *testing.T) {
			err := checkInstaller(tc.staged, "peli.exe", "0.2.0", func(path string) (peInfo, error) {
				if path == "peli.exe" {
					return tc.running, nil
				}
				return tc.update, nil
			})
			if tc.ok && err != nil || !tc.ok && !errors.Is(err, ErrMismatch) {
				t.Fatalf("checkInstaller = %v, want ok=%v", err, tc.ok)
			}
		})
	}
}

func TestInstallerCommandLineLeavesTheFolderUnquotedAndLast(t *testing.T) {
	got := installerCommandLine(`C:\a b\setup.exe`, `C:\Users\Jo Smith\AppData\Local\Programs\Peli`)
	want := `"C:\a b\setup.exe" /S /UPDATE /D=C:\Users\Jo Smith\AppData\Local\Programs\Peli`
	if got != want {
		t.Fatalf("got %s, want %s", got, want)
	}
}
