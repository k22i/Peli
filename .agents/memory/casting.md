---
name: casting
description: "ADR-0068 casting: internal/cast (Chromecast by hand, AirPlay via AVPlayer), LAN media server, session/report rules, cast UI, gotchas; nothing run on a real TV"
metadata:
  type: project
---

Casting (ADR-0068, built 2026-12-27).

**Why:** no transcoding, so `Supports` decides up front; the TV fetches the video itself.

**Layout (`internal/cast`):** `service.go` (one session, reports, discovery timer), `supports.go`, `server.go` (`serve(media, host) → url, subtitles, stop`, used by both receivers; host "" for AirPlay), `subtitles.go` (SubRip → WebVTT), `chromecast.go` + `chromecast_wire.go`, discovery `chromecast_browse_darwin.{go,c,h}` (dns_sd, macOS and iOS) / `chromecast_mdns.go` (elsewhere), `airplay*`.

**Gotchas:**
- Receiver `Stop` must not be called from inside `onState` (it waits for that call): the service ends finished sessions in a goroutine.
- A replaced session is stopped before the new one loads (`session.prev`), else its app STOP kills the new cast on the same TV.
- Every resolved link carries `Peli/…` as User-Agent; only headers or another agent make the server proxy it.
- After another sender takes the TV (INTERRUPTED, app gone), `Stop` doesn't stop their app.
- A position jump over 5 s between playing/paused states counts as a seek made on the TV.
- Fake TV tests: it must keep PLAYING/PAUSED, since the receiver polls GET_STATUS while playing.
- macOS and iOS need `NSBonjourServices` `_googlecast._tcp` and a local network usage string in the Info.plists.

**UI:**
- `lib/cast.ts`: `castStateQuery`/`castDevicesQuery` (staleTime ∞, patched by `useCastEvents` in root), `useCastActions` (play rejects; other controls toast `castProblem`; retry resends the last Media, held in memory only, from `State.position`), `castMedia` (download path → file:// URL; only the subtitle matching what the player shows is sent, On=true, else none).
- `components/cast/cast-button.tsx`: popover / compact BottomSheet; Look on while the list is up; watch party and torrent show the reason instead of devices; the player stops (`onStarted`) right after Play for Chromecast, for AirPlay only once State says loading/playing/buffering on an airplay device (Play returns while the picker is up; dismiss → idle).
- `components/cast/cast-bar.tsx`: its own `<style>` lifts toasts above it and pads `#content` (`data-cast-bar`, `--cast-bar-h`), so index.css has nothing for it.
- Tests: `lib/cast.test.ts`, `components/cast/*.test.tsx`.

**Not verified:** any real Chromecast or AirPlay TV; discovery on a real network, iOS device, Windows/Linux; the bar's layout. The popover was seen in the built macOS app (2026-12-27).
