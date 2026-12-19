//go:build ios

package main

import (
	"context"
	"log"
	"log/slog"
	"net/http"
	"path/filepath"
	"runtime/debug"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"github.com/k22i/Peli/internal/appinfo"
	"github.com/k22i/Peli/internal/diagnostics"
	"github.com/k22i/Peli/internal/iosplayer"
	"github.com/k22i/Peli/internal/iosshell"
	"github.com/k22i/Peli/internal/party"
	"github.com/k22i/Peli/internal/player"
	"github.com/k22i/Peli/internal/safego"
	"github.com/k22i/Peli/internal/shell"
	"github.com/k22i/Peli/internal/store"
	"github.com/k22i/Peli/internal/syncer"
	"github.com/k22i/Peli/internal/tracking"
)

// backgroundFlush is how long going to the background gets to send what is
// queued. iOS suspends the app about thirty seconds after
// ApplicationDidEnterBackground at the latest, and less when the system is
// busy.
const backgroundFlush = 20 * time.Second

// main is the iOS app (ADR-0055): Wails' UIKit target runs it from its
// bootstrap (build/ios), in the same process as the webview. Everything the
// App Store build must not contain is left out of this file and of the
// packages it imports: no torrent streaming, plugins, auto-update or
// first-mouse handling (watch parties are in: they send only play, pause,
// seek and chat messages through Nuvio's server, never video); the
// player is internal/iosplayer (libmpv in a UIKit view under the webview,
// Phase 5).
// The frontend's bindings for the left-out services stay generated, and a
// call to one fails with "unknown bound method" (see docs/adr/0055).
func main() {
	// Keep Go's GC aggressive under iOS jetsam limits so transient Go spikes
	// don't push the process over the limit alongside libmpv and WebKit.
	debug.SetMemoryLimit(80 << 20)

	// Logs to stderr and the ring first, so everything below is in what
	// Settings › About › Diagnostics shares (#127); Go's crash output goes to
	// this run's crash file.
	ring := diagnostics.Install()
	dbPath := store.DefaultPath()
	diag := diagnostics.New(diagnostics.Options{
		Dir:      filepath.Dir(dbPath),
		Ring:     ring,
		Platform: iosshell.Platform{},
		Emit: func(name string) {
			if app := application.Get(); app != nil {
				app.Event.Emit(name)
			}
		},
	})
	diagnostics.Start(diag, time.Now())

	p := newPeli(dbPath)
	p.diag = diag

	app := application.New(application.Options{
		Name:        "Peli",
		Description: description,
		Services:    p.services(extras{}),
		Assets: application.AssetOptions{
			Handler: devAssets(imageProxy(application.AssetFileServerFS(assets))),
		},
		// The signal handler is a no-op on iOS whatever this says (Wails'
		// signal_handler_ios.go); it is set, as in Wails' own iOS template,
		// so a future Wails that honours it doesn't install one.
		DisableDefaultSignalHandler: true,
		// Wails' own log lines go into the ring too.
		Logger: slog.Default(),
		// A panic Wails recovers outside a bound method (an event handler,
		// a main-thread callback) is fatal by default: log it and keep the
		// app. Panics in bound methods already reject the call (Wails
		// 3.1.0's BoundMethod.Call) and land here as well.
		PanicHandler: func(d *application.PanicDetails) {
			slog.Error("panic recovered by Wails", "error", d.Error, "stack", d.FullStackTrace)
			diagnostics.Flush(diag)
		},
		IOS: application.IOSOptions{
			// The page scrolls inside its own panes (#content, rows), so the
			// webview itself must not rubber-band or show an indicator.
			DisableBounce:           true,
			DisableScrollIndicators: true,
			// A long press opens a title's menu (Base UI's context menu); the
			// system's link preview would cover it. No Next/Previous/Done bar
			// above the keyboard either.
			DisableLinkPreview:        true,
			DisableInputAccessoryView: true,
			// The player's video plays inline, under the page (Phase 5).
			EnableInlineMediaPlayback: true,
			// The frontend finds out it is the iOS app from this token
			// (lib/platform.ts): Wails doesn't inject its environment on iOS.
			ApplicationNameForUserAgent: "PeliIOS",
			BackgroundColour:            windowColourDark,
		},
	})

	window := app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "Peli",
		BackgroundColour: windowColourDark,
		URL:              "/",
	})

	// libmpv in a view under the transparent webview (ADR-0055). The video
	// host finds the view controller through the window's native handle.
	engine := iosplayer.New(window.NativeWindow, player.SinkOf(p.players), p.db, appinfo.Version)
	// An iPhone stays upright except in the player (rotation_ios.go).
	player.UseEngine(p.players, rotatingEngine(engine))
	// If PiP closes while Peli is in the background, close the party socket
	// cleanly before iOS suspends the process.
	engine.OnPiPStop(func() { party.Away(p.parties) })
	recoverWebview(diag, func() { p.trimMemory(engine, true) })

	// The floating tab bar goes over the webview in the same controller.
	shell.UseWindow(window.NativeWindow)

	devStart(app, window, p, engine)

	// Pull from Nuvio once the app is up, so the cached UI never waits for it.
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		syncer.PullerOf(p.sync).Background(context.Background())
		p.importTracked()
	})

	// UIKit's lifecycle notifications, through the engine (ADR-0059): Wails'
	// application events are queued to a goroutine, so they can't hold the
	// app until the last report is saved, and none was seen to arrive.
	//   - WillResignActive (a call, the app switcher, a swipe home) is the
	//     earliest warning and the last point where the GPU may still be used
	//     safely: Suspend runs to the end inside the notification.
	//   - DidEnterBackground pushes inside a background task.
	//   - DidBecomeActive is the desktop's window focus: pull, retry, import.
	iosplayer.OnLifecycle(iosplayer.Lifecycle{
		WillResign: func() {
			log.Printf("lifecycle: will resign active")
			diagnostics.SetActive(false)
			diagnostics.Flush(diag)
			engine.Suspend()
		},
		DidBackground: func() { p.enterBackground(engine) },
		DidActive: func() {
			diagnostics.SetActive(true)
			p.becomeActive(engine)
		},
	})
	diagnostics.Breadcrumbs(diag)

	// The webview can stop painting with everything alive (the iPad black
	// screen): the watchdog samples it while the app browses and recovers
	// it by the same actions as a content-process kill. Making the webview
	// see-through once, here, also takes the player's mid-session opacity
	// flip away: the moment the compositor was most often lost.
	plat := iosshell.Platform{}
	diagnostics.Watch(diag, diagnostics.WatchOptions{
		Sample: plat.ProbeWebview,
		Busy:   func() bool { return engine.Snapshot().Active },
	})

	// The panic gesture goes on the window as soon as there is one: it is
	// the only handle on the black screen a probe cannot see (the watchdog
	// comment), because a two-finger triple tap still reaches the app when
	// nothing else about the webview works.
	safego.Go("panic gesture", func() {
		for !plat.InstallPanicGesture() {
			time.Sleep(time.Second)
		}
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// becomeActive is the app coming to the front, or back from suspension: the
// renderer restarts (the player stays paused where it was), Nuvio is pulled
// and pushed, and what the clocks that stopped while suspended were waiting
// for is done now: an offline probe (Monitor.Wake) and the tracking queue.
func (p *peli) becomeActive(engine *iosplayer.Engine) {
	log.Printf("lifecycle: became active")
	engine.Resume()
	p.pullAndPush()
	syncer.WakeOf(p.sync)
	tracking.Kick(p.trackers)
	// The websocket died with the suspension: rejoin the party and catch up
	// to it, off the lifecycle callback (it makes network calls).
	safego.Go("party back", func() { party.Back(p.parties) })
}

// enterBackground is the last thing the app does before iOS suspends it. It
// runs inside a background task and in this order, each step finished before
// the next:
//
//  1. Suspend: GL parked, playback paused, the final report (position,
//     paused) delivered through the sink, which saves it to the store.
//  2. FlushProgress pushes the store's outbox, so the report is in it. The
//     scrobbler sends the pause to SIMKL meanwhile (Drain).
//
// A push that doesn't finish stays in the store's outbox and goes out at the
// next launch or return (the watched mark included).
func (p *peli) enterBackground(engine *iosplayer.Engine) {
	log.Printf("lifecycle: entered the background")
	application.IOS.BeginBackgroundTask(int(backgroundFlush / time.Second))
	go func() {
		defer application.IOS.EndBackgroundTask()
		engine.Suspend()
		// Close the party's socket on purpose, keeping the seat, so
		// the reconnect loop doesn't spin while suspended. While native PiP is
		// active the process stays alive, so keep the party socket open for
		// live pause/seek sync until PiP stops.
		if !engine.PiPActive() {
			party.Away(p.parties)
		}
		ctx, cancel := context.WithTimeout(context.Background(), backgroundFlush-2*time.Second)
		defer cancel()
		var wg sync.WaitGroup
		wg.Go(func() { tracking.Drain(p.trackers, backgroundFlush-4*time.Second) })
		if err := syncer.PusherOf(p.sync).FlushProgress(ctx); err != nil {
			log.Printf("flushing progress on the way to the background: %v", err)
		}
		wg.Wait()
		if !engine.PiPActive() {
			p.trimMemory(engine, false)
		}
	}()
}

// trimMemory releases reclaimable caches, idle decoders, and idle pooled HTTP
// connections on iOS memory warnings (aggressive=true) and before suspension
// (aggressive=false).
func (p *peli) trimMemory(engine *iosplayer.Engine, aggressive bool) {
	if engine != nil {
		engine.TrimMemory()
	}
	if p.previews != nil {
		p.previews.Trim(aggressive)
	}
	if p.liveTV != nil {
		p.liveTV.EvictCache()
		p.liveTV.CloseIdleConnections()
	}
	if p.anilistAddon != nil {
		p.anilistAddon.ClearCache()
		p.anilistAddon.CloseIdleConnections()
	}
	if p.animeList != nil {
		p.animeList.Unload()
		p.animeList.CloseIdleConnections()
	}
	if p.trackers != nil {
		p.trackers.ClearCaches()
	}
	if p.addonFetcher != nil {
		p.addonFetcher.CloseIdleConnections()
	}
	if p.client != nil {
		p.client.CloseIdleConnections()
	}
	if p.downloads != nil {
		p.downloads.CloseIdleConnections()
	}
	closeImageProxyIdle()
	http.DefaultClient.CloseIdleConnections()
	debug.FreeOSMemory()
}

// recoverWebview connects the native shell's handlers (internal/iosshell)
// to diagnostics: a content-process kill reloads the page by the loop
// guard's rules, failed loads and memory warnings are logged, and the
// panic gesture (the iPad black screen) reloads the page by hand.
func recoverWebview(diag *diagnostics.Service, onMemoryWarning func()) {
	iosshell.Handle(iosshell.Handlers{
		Terminated: func(current string) (int, string) {
			action, url := diagnostics.Terminated(diag, current, time.Now())
			return int(action), url
		},
		NavigationFailed: diagnostics.NavigationFailed,
		MemoryWarning: func() {
			if onMemoryWarning != nil {
				onMemoryWarning()
			}
			diagnostics.MemoryWarning(diag)
		},
		PanicGesture: func() { diagnostics.RecoverWebview(diag, "panic") },
	})
}

// animeListDownloads is when the anime list (5.9 MB) may download in the
// background: not on mobile data (#128). Opening a title that needs it
// still downloads it.
var animeListDownloads = func() bool { return !iosshell.Cellular() }

// openPreview is the seek-bar thumbnails' decoder (docs/spikes/seek-previews.md).
var openPreview = iosplayer.OpenPreview
