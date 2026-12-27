---
status: accepted
date: 2026-12-27
---

# Episode notifications: the system's own schedule on macOS and iOS, a timer on Windows

Peli knows what airs when (`lib/calendar.ts`) but only says so while its page is open. Profiles can ask to be told about new episodes.

## Decisions

1. **The frontend words and sends the whole list.** `notify.Schedule(profile, reminders)` replaces that profile's pending reminders; an empty list clears them. Past ones are dropped. Over all profiles at most 60 are pending and the soonest win, since iOS keeps 64 per app. A profile whose reminders were pushed out gets them back the next time it schedules.
2. **macOS and iOS use `UNUserNotificationCenter` through cgo.** The system holds the schedule, so reminders come with Peli closed. Wails' notifications service is not started there.
3. **No bundle, no notifications.** `UNUserNotificationCenter` throws in a process without a bundle identifier (`go test`, `wails3 dev`'s bare binary), so every call checks first and answers `unsupported`. A bundle the system refuses answers the same.
4. **One delegate, set at launch.** It is set from an Objective-C `+load` observer: at `NSApplicationWillFinishLaunching` on macOS, and just after `didFinishLaunching` on iOS, where Wails sets its own delegate inside it. Whatever delegate was there gets everything that isn't a reminder. A banner shows with Peli in front.
5. **A tap is a `links.Link`** (ADR-0070) naming the profile, title and episode.
6. **Windows uses Wails' notifications service** for toasts and clicks; it writes its own registry keys, so the installer needs nothing. It can't schedule beyond the process, so reminders are kept in memory with one timer and **come only while Peli runs**. The timer wakes at least once a minute, so one that fell due during sleep shows on wake.
7. **Linux is unsupported.**
8. **A removed profile's reminders are dropped in Go.** Sign-out clears the frontend's record of them, but the pending identifiers carry the profile id. `notify.DropRemoved` removes those of profiles no longer in the store, at startup and after sign-in, sign-out, deletion and a profile refresh (`account.OnProfilesChanged`, wired in `main.go`), and every `Schedule` does the same. If the profile list can't be read, nothing is removed.

## Not done

- Reminders with Peli closed on Windows.
- Background refresh of the list: air dates that change are picked up when Peli next runs.

## Not checked

- Delivery, the permission prompt and taps (including the launch tap) on a Mac, an iPhone or iPad, or Windows. None were seen; only selection is tested, against a fake.
- Whether the ad-hoc signed macOS build is allowed to ask.
