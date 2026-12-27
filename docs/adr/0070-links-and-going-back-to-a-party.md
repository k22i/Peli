---
status: accepted
date: 2026-12-27
---

# peli:// links, and going back to a party after a quit or a crash

ADR-0051 left two gaps: an invite could not open Peli, and a party lived in memory only, so a quit or a crash in the middle of one meant asking for the code again.

## Decisions

1. **Three shapes are links, and nothing else is.** `peli://party/<code>`, `peli://title/<type>/<id>?video=<videoId>`, and Nuvio's invite `https://nuvio.tv/party/<code>`, the one Copy invite shares. `links.Parse` is strict, because anyone can hand Peli a URL: known hosts only, no user, port or fragment, no query but `video`, length limits, no control or invisible characters before or after unescaping, no dot segments, and a code of exactly the six characters codes are made of (spaces and dashes aside, unlike the forgiving field on the Join page).
2. **A link only goes somewhere.** It waits in `links.Pending` until the frontend takes it with a profile in use and unlocked. A party link opens the Join page with the code filled in; it never joins. Only the kind is logged.
3. **Delivery.** macOS gets the URL from the system through Wails' `ApplicationLaunchedWithUrl`. Windows starts a new process with it, so Windows alone turns on Wails' single instance: the second launch sends its arguments to the running Peli and exits, and the window comes forward. The plugin sandbox and the update helper are the same program, but both leave `main` before `application.New`, where the lock is taken. On iOS the scene delegate passes the URLs to `peliOpenURL`, at launch and while running.
4. **The last party is in the keychain** (`party.last`): the code, the title, when this device was last in it, and a hash of the Nuvio account and profile that joined. The code lets someone in, so it goes in neither the store nor the logs. It is written on joining, when the party moves to another title, with each heartbeat, on going to the background and on quitting.
5. **What forgets it:** Leave, End, being removed, the party ending, the backend not knowing it any more, and joining or starting another. A mistyped code does not, and neither does a network failure or switching profile.
6. **Quitting is not leaving.** `ServiceShutdown` still gives up the seat when others are there, so nobody waits on a member who is gone (a host hands the party on, and comes back as a member). Alone, it keeps the seat, as a crash does: nobody is waiting, and leaving could end the party there would be to go back to.
7. **It is offered** for 8 h, only when not already in a party, and only to the account and profile that joined, never a kids profile or a signed-out app. Going back is an ordinary `Join`.

## Not done

- Opening `https://nuvio.tv/party/<code>` from a browser in Peli: that takes Nuvio's site naming Peli (universal links). The parser takes the URL if it arrives.
- Single instance on macOS (the system already does it) and Linux (#103).

## Not checked

- A link clicked on a Mac, Windows PC or iPhone, cold and running (the running macOS app was only sent the event by a script), and whether Windows lets the running window take the focus or only flashes it in the taskbar.
- Whether Nuvio ends a party when its only member leaves (the reason for decision 6 keeping the seat).
