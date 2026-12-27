---
name: player-page-layout
description: "Which file in components/player owns what since player-page.tsx was split (2026-12-27, played through in the built macOS app): hooks by concern, presentational pieces, call order, lint traps; read before editing the player, especially memory files that still say player-page.tsx"
metadata:
  type: project
---

`player-page.tsx` is `PlayerPage` (session: Stop, torrent release, sleep, live channels) and `PlayerFile`, which only calls hooks and lays the pieces out. All in `components/player/`. Older memory files that say "in player-page.tsx" mean one of these:

| File | Owns |
|---|---|
| `use-player-sheets.ts` | full screen, mini player, every "is it open" state, switch/episode status and abort refs, `open*`/`toggle*` |
| `use-playback-controls.ts` | pause, seek, scrub, volume, speed, A–B loop, chapters, screenshot, `useNotice`, `skip` |
| `use-next-up.ts` | series meta, next episode, skip segments, countdown, offline fallback |
| `use-player-party.ts` | party media/shared/notices; `useDockInset` |
| `use-stream-switching.ts` | `playNext`, `switchStream`, `switchEpisode*`, `switchToDownload`/`Shared`, `switchingRef` |
| `use-file-end.ts` | `player:ended`, retry, expired link, "Still watching?" |
| `use-skips.ts` | Start over, intro/recap skip, double-tap skips |
| `use-sleep-timer.ts` | the fade and pause |
| `use-subtitle-tracks.ts` | audio and subtitle tracks, addon/saved subtitles, auto add, second line, timing |
| `use-subtitle-style.ts` | style, R/G nudge, lift above the controls, `reactionRowRem` |
| `use-picture-and-sound.ts` | picture, framing, fill, quality, sound; `sheet` is PictureSheet's four tabs |
| `use-player-keys.ts` | the keyboard handler |
| `use-touch-gestures.ts` | gestures, HUD, hold 2×, back drag, Lock |
| `video-surface.tsx` | the picture's button: click, tap, drag to pan |
| `touch-controls.tsx` / `desktop-controls.tsx` | the two chromes (desktop includes mini) |
| `control-button.tsx` | `ControlButton`, `PanelButton`, `VolumeControl` |
| `player-prompts.tsx`, `player-overlays.tsx`, `player-panels.tsx` | cards; spinner/failure/notice/gesture overlays; sheets and party dock |

**Why:** one 3,600-line component nobody could edit safely. Pure move: no behaviour change.

**How to apply:**
- Hooks are called in `PlayerFile` in dependency order: sheets → next up → party → switching → file end → transport → the rest → keys → gestures → lift. A new key goes in `use-player-keys.ts` (and `shortcuts.tsx`).
- A `<CastButton …/>` goes where the comments are: `desktop-controls.tsx` (dock, before Speed) and `touch-controls.tsx` (`TouchTopRow`'s `more` slot).
- Smaller units are now checked by the React compiler lint, which skipped the giant component. A ref passed into a hook must be named `…Ref` to be mutated; the few render-time ref writes and reload-only effect deps carry `oxlint-disable` comments saying why. Don't "fix" them by dropping `added.load`: subtitle style and panscan would stop re-applying after a reload.
- Verified with the player, party and iOS tests only (the two `picture-sheet` "on iOS" failures predate this). Not tried in the running app or on a device.
- Related: [[player-controls]], [[player-subtitles]], [[touch-player-chrome]], [[player-gestures]], [[stream-switcher]], [[next-episode]].
