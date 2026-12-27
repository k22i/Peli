---
name: links-and-party-return
description: "ADR-0070: internal/links (Parse/Open/Fire, three URL shapes, strict), how URLs arrive per OS (Wails event, Windows single instance, iOS main.m -> peliOpenURL), and the last party in the keychain (party.last) with what forgets it"
metadata:
  type: project
---

Layout: `internal/links` (`parse.go`, `Open`, `Fire`/`TakePending`, `links_ios.go` export), `main_desktop.go` (`singleInstance`, `bringForward`), `build/ios/main.m` (`peliOpenURLContexts`), `internal/party/last.go` (`UseKeychain`, `LastParty`, `ForgetLastParty`, `remember`/`forget`), `party.ParseCode`.

**Why:** a party link is untrusted input and a party code is a credential, so the parser refuses anything off-shape and the code lives only in the keychain (never the store or a log).

**Gotchas:**
- Keychain calls start a process on macOS, so `lastStore` queues them off `Service.mu`, in order; `flush`/`read` wait for the queue. Don't call the keychain under `s.mu`.
- `forget(code)` deletes only if the stored code matches (a mistyped Join must not drop it).
- A new way out of a party has to call `s.forget` if the party is really gone (`gone()`); `finish` alone keeps it (signed out, network failure).
- The account id comes from `Store.NuvioAccount()` into `party.Me.Account`; empty means nothing is remembered. Test rigs set it (`lastRig`).
- `ServiceShutdown` leaves only when others are in the party; alone it keeps the seat.
- Windows single instance takes its lock in `application.New`, after `plugins.ServeChild` and `updater.HandleHelperMode`; keep that order in `main`.
- Wails 3.1.0 on Windows emits the URL event only when `os.Args` has exactly one argument containing `://`.

**Checked (2026-12-27):** a `kAEGetURL` event sent to the running built macOS app opened the party page (signed out).

**Not verified:** a cold launch or a click in a browser on macOS, any link on Windows or iOS, focus stealing on Windows, whether Nuvio ends a party when its only member leaves. The Windows installer's protocol registration is in `build/windows/nsis` (check it lists `peli`).

Related: [[watch-party]], [[quick-actions]].
