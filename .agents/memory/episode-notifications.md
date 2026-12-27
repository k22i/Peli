---
name: episode-notifications
description: "New-episode notifications (ADR-0069): internal/notify (UNUserNotificationCenter, Windows timer) and lib/reminders.ts"
metadata:
  type: project
---

**Layout, Go (`internal/notify`):** `notify.go` bound API; `schedule.go` pure `plan` (cap 60, soonest win, per-profile replace) behind the `platform` interface; `notify_apple.{go,h,m}` (`darwin`, so macOS and iOS share it); `notify_windows.go` (Wails toasts + in-memory timer); `notify_other.go`. Taps go through `links.Fire`. Identifiers are `episode:<profile>:<reminder id>`.

**Layout, frontend:** `lib/reminders.ts` (`ReminderSync`, `buildReminders`, `reminderTime`, `notifyPermissionQuery`), `components/settings/notification-rows.tsx`.

**Why the frontend builds the list:** only it knows air times and names.

**Rules:**
- `scheduleByDay` over 28 days (today..+27); watched and finished episodes out. Date-only or midnight-UTC means 9:00 local on the UTC date.
- Id `<contentId>:<local day of at>`; body "S2 E4 · Name" or "N new episodes"; `hideSpoilers` and "TBA" drop the name; a locked profile gets title "Peli", body "A new episode is out".
- Turning it off schedules `[]`; without permission nothing is sent.
- Sync runs after each render (library, setting, cached addon meta, hourly); an identical list is skipped for the session.
- Only cached metas build the list; missing or older than 12 h ones are fetched one at a time (10 s delay, 2 s gap, not offline).
- `localStorage` `peli.reminders.<profileId>` keeps the last list and checked times, so a show whose meta is gone (offline, or evicted: the persisted cache keeps 60 details) keeps its reminders. An empty list with never-seen shows isn't sent.
- Only the profile in use is refreshed; a PIN profile only after unlock.

**Removed profiles:** dropped in Go, not the frontend (sign-out clears its record). `notify.DropRemoved` compares pending `episode:<id>:` with the store's profiles; `account.OnProfilesChanged` (startup, sign-in, sign-out, delete, refresh) calls it from `main.go`, and `Schedule` does the same. An unreadable list removes nothing. A new path that removes profiles must call `changedProfiles`.

**Gotchas:**
- `UNUserNotificationCenter` throws without a bundle identifier; keep the `available()` check in every C entry point.
- Wails sets its own center delegate in iOS `didFinishLaunching` (and again if its `ios_post_notification` is ever called, which would replace ours). Ours is set from `+load` after it and forwards non-reminders.
- A time-interval trigger's `nextTriggerDate` counts from now, so `at` is kept in `userInfo`.
- Windows can't schedule with Peli closed; importing Wails' notifications needs `git.sr.ht/~jackmordaunt/go-toast/v2` in `go.mod`.

**Not verified:** permission prompt, delivery, banner in front, taps and launch taps on macOS, iOS and Windows; whether ad-hoc signed builds may notify.
