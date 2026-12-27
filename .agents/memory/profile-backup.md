---
name: profile-backup
description: "Profile backup files (ADR-0072): internal/backup + store/backup.go, what a .pelibackup holds and leaves out, the merge rules, the iOS document picker, what is unverified"
metadata:
  type: project
---

**Layout.** `internal/store/backup.go`: `Backup` (the explicit list of what a file holds), `ExportBackup`, `Check` (validation + tidying), `MergeBackup` (one bbolt transaction, direct puts so nothing is queued). `internal/backup`: `backup.go` (bound types, codes), `service.go` (gzip JSON, caps, the token), `strip.go` (what leaves the device), `files_desktop.go` (Wails dialogs), `files_ios.go` + `picker_ios.h/.m` (document picker). The dialogs sit behind the unexported `files` interface, which tests replace.

**Why:** Guest and local profiles exist only in peli.db. A file is shareable, so it must not carry secrets unless asked.

**Gotchas.**
- A new per-profile bucket or setting is NOT backed up until added to `Backup`, `ExportBackup` and `MergeBackup`. A new setting inside `ProfileSettings` goes in automatically: if it holds a URL or anything personal, clear it in `strip` (as `AnimePosterAddon` is) and keep the target's in `mergeSettings`.
- Addon URLs hide in artwork and `addonBaseUrl`, not only the addon list; `strip` checks them when addons are off.
- Settings are exported only if the profile saved some, so defaults never overwrite the target's.
- Errors cross to the frontend as codes; store errors can name an addon URL, so `coded` drops their text.
- Test "half way" failure by breaking the target's `addons` value: addons are merged last.

**Not verified:** the dialogs in a real window (macOS filter on an unregistered extension, Windows), the iOS picker on a device (including a swipe-dismiss reporting cancel), a real large library.

Related: [[sync-module]], [[kids-profiles]], [[live-tv]], [[downloads]].
