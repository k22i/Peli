package main

import (
	"bytes"
	"os/exec"
	"strings"
	"testing"
)

// The iOS build is debrid-only (ADR-0055): torrent streaming, plugins,
// auto-update, first-mouse handling and the libmpv desktop engine must not be
// compiled into it (App Store review), and the dependency list is where that
// shows. Watch parties are in it (they send play/pause/seek/chat messages
// through Nuvio's server, no video). `go list` needs no iOS SDK, so this runs
// on macOS and Linux like the rest of the tests.

// goList runs `go list` for the main package with env added.
func goList(t *testing.T, env []string, format string, args ...string) string {
	t.Helper()
	cmd := exec.Command("go", append([]string{"list", "-f", format}, append(args, ".")...)...)
	cmd.Env = append(cmd.Environ(), env...)
	var out, errs bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errs
	if err := cmd.Run(); err != nil {
		t.Fatalf("go list %v: %v\n%s", args, err, errs.String())
	}
	return out.String()
}

var iosEnv = []string{"GOOS=ios", "GOARCH=arm64", "CGO_ENABLED=1"}

// Packages (or parts of an import path) that must not be in the iOS build.
var notOniOS = []string{
	"anacrolix",
	"dop251/goja",
	"go-llsqlite",
	"pion/",
	"/internal/torrent",
	"/internal/plugins",
	"/internal/updates",
	"/internal/firstmouse",
	// Wails' updater providers (GitHub releases and so on). The updater
	// package itself is the one exception below.
	"wails/v3/pkg/updater/providers",
}

// Wails' own application package imports pkg/updater on every platform, so
// it is in the iOS build whatever Peli does; nothing of Peli's calls it there
// (the updates service is not registered). Recorded in ADR-0055.
const wailsUpdater = "github.com/wailsapp/wails/v3/pkg/updater"

func TestIOSBuildLeavesOutTheDesktopOnlyPieces(t *testing.T) {
	deps := strings.Fields(goList(t, iosEnv, "{{.ImportPath}}", "-deps", "-tags", "ios"))
	if len(deps) < 100 {
		t.Fatalf("go list -deps gave %d packages; is the iOS listing broken?", len(deps))
	}
	have := map[string]bool{}
	for _, dep := range deps {
		have[dep] = true
		for _, bad := range notOniOS {
			if strings.Contains(dep+"/", bad) {
				t.Errorf("the iOS build imports %s (%q is desktop-only)", dep, bad)
			}
		}
	}
	for _, want := range []string{
		"github.com/k22i/Peli/internal/playback",
		"github.com/k22i/Peli/internal/player", // its iOS Service only, below
		"github.com/k22i/Peli/internal/iosplayer",
		// Watch parties (ADR-0051) are in the iOS build: the Realtime
		// channel they talk on is the websocket below.
		"github.com/k22i/Peli/internal/party",
		"github.com/coder/websocket",
		// Downloads for offline viewing (#85, ADR-0064): debrid and HTTP links
		// only, so no torrent code comes with it.
		"github.com/k22i/Peli/internal/downloads",
		// peli:// links (ADR-0070).
		"github.com/k22i/Peli/internal/links",
		"github.com/k22i/Peli/internal/store",
		"github.com/k22i/Peli/internal/secrets",
		"github.com/wailsapp/wails/v3/pkg/application",
	} {
		if !have[want] {
			t.Errorf("the iOS build should import %s", want)
		}
	}
	if !have[wailsUpdater] {
		t.Logf("Wails' application package no longer imports %s on iOS; drop the exception", wailsUpdater)
	}

	// internal/player is in, but only types.go, service_ios.go and the
	// downloaded-subtitle check (localsubtitle.go, #85): no libmpv,
	// no AppKit, no cgo.
	for _, pkg := range []string{"internal/player", "internal/secrets", "internal/iosplayer"} {
		out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/"+pkg, "ios"))
		parts := strings.Split(out, "|")
		if len(parts) != 5 {
			t.Fatalf("%s: unexpected go list output %q", pkg, out)
		}
		// internal/iosplayer is the iOS engine (ADR-0055): libmpv's client
		// API from Go, the UIKit video host, and the device and motion
		// sensor reads the iPhone's rotation uses, and nothing else with cgo.
		if pkg == "internal/iosplayer" {
			if parts[1] != "[device.go engine.go mpv.go]" || parts[2] != "[]" || parts[3] != "[host_ios.m motion_ios.m]" || parts[4] != "[host_ios.h]" {
				t.Errorf("internal/iosplayer files changed: %s; update the boundary test on purpose", out)
			}
			continue
		}
		for i, kind := range []string{"", "cgo", "C", "Objective-C", "header"} {
			// secrets has one cgo file: Peli's own Keychain items, since
			// Wails' fix the class at WhenUnlocked (ADR-0057).
			if pkg == "internal/secrets" && kind == "cgo" && parts[i] == "[keychain_ios.go]" {
				continue
			}
			if i > 0 && parts[i] != "[]" {
				t.Errorf("%s has %s files on iOS: %s", pkg, kind, parts[i])
			}
		}
		if pkg == "internal/player" && parts[0] != "[localsubtitle.go service_ios.go types.go]" {
			t.Errorf("internal/player compiles %s on iOS, want only [localsubtitle.go service_ios.go types.go]", parts[0])
		}
	}
}

// The native code the casting, link, reminder and backup packages bring to
// iOS, file by file (ADR-0068, 0069, 0070, 0072).
func TestIOSFeaturePackagesNativeFiles(t *testing.T) {
	for pkg, want := range map[string]string{
		"internal/cast":   "[airplay_apple.go chromecast_browse_darwin.go]|[chromecast_browse_darwin.c]|[airplay.m airplay_ios.m]|[airplay.h chromecast_browse_darwin.h]",
		"internal/links":  "[links_ios.go]|[]|[]|[]",
		"internal/notify": "[notify_apple.go]|[]|[notify_apple.m]|[notify_apple.h]",
		"internal/backup": "[files_ios.go]|[]|[picker_ios.m]|[picker_ios.h]",
	} {
		out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/"+pkg, "ios"))
		if _, native, _ := strings.Cut(out, "|"); native != want {
			t.Errorf("%s files changed: %s, want %s; update the boundary test on purpose", pkg, native, want)
		}
	}
}

// internal/iosauth is the in-app sign-in sheet (ADR-0059): one cgo file and
// its Objective-C, for ASWebAuthenticationSession, and nothing more.
func TestIOSAuthSheetFiles(t *testing.T) {
	out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/internal/iosauth", "ios"))
	if want := "[]|[auth_ios.go]|[]|[auth_ios.m]|[auth_ios.h]"; out != want {
		t.Errorf("internal/iosauth files changed: %s, want %s; update the boundary test on purpose", out, want)
	}
}

// internal/shell is the floating tab bar (#129), the QR scanner (#133) and
// the hardware keyboard watch (#138): one cgo file and its Objective-C, for
// the UIGlassEffect views over the webview, AVFoundation's QR reader and
// GameController's keyboard.
func TestIOSTabBarFiles(t *testing.T) {
	out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/internal/shell", "ios"))
	if want := "[shell.go]|[shell_ios.go]|[]|[focus_ios.m keyboard_ios.m scanner_ios.m tabbar_ios.m]|[scanner_ios.h tabbar_ios.h]"; out != want {
		t.Errorf("internal/shell files changed: %s, want %s; update the boundary test on purpose", out, want)
	}
}

// internal/iosshell is Peli's additions to Wails' iOS shell (#127): one cgo
// file and its Objective-C, for the webview's recovery, memory readings and
// the share sheet.
func TestIOSShellFiles(t *testing.T) {
	out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/internal/iosshell", "ios"))
	if want := "[]|[shell_ios.go]|[]|[shell_ios.m]|[shell_ios.h]"; out != want {
		t.Errorf("internal/iosshell files changed: %s, want %s; update the boundary test on purpose", out, want)
	}
}

// internal/quickactions is the Home Screen icon menu (#141): one cgo file and
// its Objective-C, for UIApplication.shortcutItems.
func TestIOSQuickActionsFiles(t *testing.T) {
	out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/internal/quickactions", "ios"))
	if want := "[quickactions.go]|[quickactions_ios.go]|[]|[quickactions_ios.m]|[quickactions_ios.h]"; out != want {
		t.Errorf("internal/quickactions files changed: %s, want %s; update the boundary test on purpose", out, want)
	}
}

// internal/downloads has one cgo file on iOS (#85): the platform's
// background time, path monitor, free space and backup exclusion. The shared
// Go files are not pinned here.
func TestIOSDownloadsCgoFiles(t *testing.T) {
	out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/internal/downloads", "ios"))
	parts := strings.Split(out, "|")
	if len(parts) != 5 {
		t.Fatalf("internal/downloads: unexpected go list output %q", out)
	}
	if parts[1] != "[platform_ios.go]" || parts[2] != "[]" || parts[3] != "[platform_ios.m]" || parts[4] != "[platform_ios.h]" {
		t.Errorf("internal/downloads cgo files changed: %s; update the boundary test on purpose", out)
	}
}

// listPackage lists one package's source files for env.
func listPackage(t *testing.T, env []string, pkg string, tags ...string) string {
	t.Helper()
	cmd := exec.Command("go", "list", "-tags", strings.Join(tags, ","), "-f",
		"{{.GoFiles}}|{{.CgoFiles}}|{{.CFiles}}|{{.MFiles}}|{{.HFiles}}", pkg)
	cmd.Env = append(cmd.Environ(), env...)
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("go list %s: %v\n%s", pkg, err, out)
	}
	return string(out)
}

// The test above could pass for the wrong reason (a broken listing, a
// renamed package), so the desktop build must still have all of it.
func TestDesktopBuildKeepsTheDesktopOnlyPieces(t *testing.T) {
	have := map[string]bool{}
	for _, dep := range strings.Fields(goList(t, nil, "{{.ImportPath}}", "-deps")) {
		have[dep] = true
	}
	for _, want := range []string{
		"github.com/anacrolix/torrent",
		"github.com/dop251/goja",
		"github.com/k22i/Peli/internal/torrent",
		"github.com/k22i/Peli/internal/plugins",
		"github.com/k22i/Peli/internal/party",
		"github.com/k22i/Peli/internal/updates",
		"github.com/k22i/Peli/internal/firstmouse",
		"github.com/k22i/Peli/internal/player",
		"github.com/k22i/Peli/internal/playback",
		wailsUpdater,
	} {
		if !have[want] {
			t.Errorf("the desktop build should import %s", want)
		}
	}
	// And the libmpv half of the player is there to leave out.
	out := listPackage(t, nil, "github.com/k22i/Peli/internal/player")
	if !strings.Contains(out, "mpv.go") {
		t.Errorf("the desktop player should compile mpv.go, got %s", out)
	}
}

// internal/backup has one cgo file on iOS (ADR-0072): the document picker a
// backup is exported and opened with.
func TestIOSBackupFiles(t *testing.T) {
	out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/internal/backup", "ios"))
	if want := "[backup.go service.go strip.go]|[files_ios.go]|[]|[picker_ios.m]|[picker_ios.h]"; out != want {
		t.Errorf("internal/backup files changed: %s, want %s; update the boundary test on purpose", out, want)
	}
}

// internal/notify is episode notifications (ADR-0069): one cgo file and its
// Objective-C, for UNUserNotificationCenter.
func TestIOSNotifyFiles(t *testing.T) {
	out := strings.TrimSpace(listPackage(t, iosEnv, "github.com/k22i/Peli/internal/notify", "ios"))
	if want := "[notify.go schedule.go]|[notify_apple.go]|[]|[notify_apple.m]|[notify_apple.h]"; out != want {
		t.Errorf("internal/notify files changed: %s, want %s; update the boundary test on purpose", out, want)
	}
}
