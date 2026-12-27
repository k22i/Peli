# Architecture decision records

Decisions that are hard to reverse, surprising without context, and the result of a real trade-off. One file per decision, numbered in order. A changed decision gets a new ADR that supersedes the old one.

| ADR | Decision | Date |
|---|---|---|
| [0001](0001-libmpv-in-process-on-every-os.md) | libmpv in-process on every OS, not an mpv child process | 2026-10-12 |
| [0002](0002-video-host-per-os.md) | How video reaches the window, per OS | 2026-10-12 |
| [0003](0003-mit-app-with-our-own-lgpl-libmpv.md) | The app stays MIT; we build and bundle our own LGPL libmpv | 2026-10-12 |
| [0004](0004-nuvio-hosted-backend-go.md) | Use Nuvio's hosted backend; ask Nuvio early | 2026-10-12 |
| [0005](0005-nfr-targets-after-m0.md) | Non-functional targets after M0 | 2026-10-12 |
| [0006](0006-local-store-bbolt.md) | Local storage is a bbolt key-value file, not SQLite | 2026-10-19 |
| [0007](0007-secrets-in-os-keychain.md) | Secrets live in the OS keychain through go-keyring, with no file fallback | 2026-10-19 |
| [0008](0008-nuvio-client-in-go.md) | The Nuvio client is Go over plain HTTP, not supabase-js | 2026-10-19 |
| [0009](0009-session-lifecycle.md) | The Nuvio session: restored offline, refreshed at launch and halfway, and signing out removes the account's profiles | 2026-10-19 |
| [0010](0010-guest-data-stays-apart.md) | The Guest profile stays apart: signing in never merges guest data into the account | 2026-10-20 |
| [0011](0011-profile-avatars-and-picker.md) | Profile avatars load from Nuvio's storage by URL, and the picker asks at launch when there's more than one profile | 2026-10-20 |
| [0012](0012-profile-changes-go-to-nuvio-first.md) | Profile changes go to Nuvio first, one profile at a time, and are refused offline rather than queued | 2026-10-20 |
| [0013](0013-qr-sign-in-via-nuvio-link.md) | QR sign-in uses Nuvio's device login: a QR code to nuvio.tv/link and a short code, polled in Go | 2026-10-20 |
| [0014](0014-kids-profiles.md) | Kids profiles: a local flag and an allow-list of addons, left with the profile's own PIN | 2026-10-21 |
| [0015](0015-sync-module-backend-interface.md) | The sync module: a data interface and an account interface over one Nuvio client, with an import boundary | 2026-10-21 |
| [0016](0016-delta-pull.md) | The delta pull: Go decides when (launch, focus, interval, profile change), the store decides who wins (latest progress timestamp) | 2026-10-21 |
| [0017](0017-push-loop.md) | The push loop: the store wakes it, progress goes every 30 s, a flush on pause/exit/sign-out, backoff on failure, watched items left to the server | 2026-10-21 |
| [0018](0018-offline-and-reconnect.md) | Offline and reconnect: the connection is learnt from sync traffic, probed only while offline; on reconnect the outbox goes first, then a pull | 2026-10-27 |
| [0019](0019-addon-list-sync.md) | Addon list sync: the whole list on every pull, pushes merged three ways with the server's list, sharing profiles use the primary's | 2026-10-27 |
| [0020](0020-nuvio-contract-tests.md) | Nuvio contract tests: one table of endpoints and answer types, run against the fake on every push and against pinned self-host daily | 2026-10-27 |
| [0021](0021-custom-server.md) | A custom server: one client pointed at it, the URL in the store, the key in the keychain, and switching signs out | 2026-10-27 |
| [0022](0022-home-layout-and-collections.md) | Home layout and collections: pulled from Nuvio's apps, kept as their blobs, pushed only to a custom server | 2026-10-27 |
| [0023](0023-addon-protocol-client.md) | The addon protocol client: TypeScript in the webview, lenient parsing, Go only as a fetch fallback | 2026-10-29 |
| [0024](0024-addon-manager.md) | The addon manager: one Go edit per action, shown at once, reconfigure in place keeping a kids allow-list | 2026-10-29 |
| [0025](0025-virtualized-rows-and-grids.md) | Virtualized rows and grids: TanStack Virtual, roving focus by index, WebKit's image cache | 2026-10-29 |
| [0026](0026-home.md) | Home: a fixed hero from the first catalog, rows in the layout's order, and one seam for playback | 2026-10-29 |
| [0027](0027-browse-pages.md) | Browse pages: one catalog at a time, filters from its own extras, anime by type and addon | 2026-10-29 |
| [0028](0028-search.md) | Search: every search catalog at once, merged in addon order as each answers | 2026-10-29 |
| [0029](0029-title-page.md) | Title page: details from the first addon that has them, watched state as Nuvio's apps keep it | 2026-10-29 |
| [0030](0030-library-page.md) | Library page: the whole library from the local store, sorted and filtered in the page | 2026-10-29 |
| [0031](0031-optional-tmdb-key.md) | An optional TMDB key: the user's own, in the keychain, adding art over the addon's | 2026-10-30 |
| [0032](0032-upcoming-episodes.md) | Upcoming episodes: a Library tab built from each show's details | 2026-10-30 |
| [0033](0033-collection-folders.md) | Collection folders: a folder's catalogs taken in turn, in one grid that only grows | 2026-10-30 |
| [0034](0034-parallel-stream-requests.md) | Streams: every stream addon at once, each with its own state, fed on in slices | 2026-10-30 |
| [0035](0035-stream-ranking-engine.md) | Stream ranking: our own parser and ranker, in a Web Worker, fed slice by slice | 2026-10-30 |
| [0036](0036-stream-picker.md) | The stream picker: one highlighted top pick played with P, groups by quality, badges instead of file names | 2026-10-30 |
| [0037](0037-resolving-streams.md) | Resolving a picked stream: one ranged request through Go, the pick and then its copies, notices read by name | 2026-10-30 |
| [0038](0038-debrid-keys-stay-with-addons.md) | Debrid keys stay with the addons: Peli holds no debrid account of its own | 2026-10-30 |
| [0039](0039-player-service.md) | The player service: one mpv session per playback, three events, a host per OS; progress reported from Go, resume from the store (#64); skip intro and credits from chapters or IntroDB (#69); mini player (#70) | 2026-10-30 |
| [0040](0040-torrent-streaming.md) | Torrent streaming: anacrolix/torrent in-process, a loopback link for mpv, our own capped cache, off until turned on | 2026-10-30 |
| [0041](0041-our-libmpv-build.md) | Our libmpv build: one self-contained library per target, every decoder kept, built and cached in CI | 2026-10-31 |
| [0042](0042-simkl-and-anilist.md) | SIMKL and AniList: connected per profile from Go, scrobbles from the player's reports, imports that only add | 2026-10-31 |
| [0043](0043-plugin-sandbox.md) | Nuvio plugins: one goja runtime per call in a child process, a host API written from how plugins behave, streams ranked with the addons' | 2026-11-04 |
| [0044](0044-remembered-stream-source.md) | Remembered stream source: a fingerprint per profile and show, matched by the ranking engine, replaced by whatever plays | 2026-11-05 |
| [0045](0045-anime-from-anilist.md) | Anime from AniList: a built-in addon, kept on the device, and anime out of Movies and Shows | 2026-11-05 |
| [0046](0046-redesign-glass-and-floating-chrome.md) | Redesign: four glass tiers in CSS, floating chrome, Apple TV × Music layout with Peli's own identity | 2026-11-05 |
| [0047](0047-plugin-management.md) | Plugin management: off by default per profile, repositories synced like addons, everything else on the device, never on a kids profile | 2026-11-06 |
| [0048](0048-stream-preferences.md) | Stream preferences: device settings for resolution cap, HDR and Dolby Vision, and an ordered audio language list on the profile | 2026-11-06 |
| [0049](0049-title-matching-with-tmdb-titles.md) | Title matching: TMDB's alternative and translated titles feed the ranking, report only until measured with a key | 2026-11-06 |
| [0050](0050-anime-episode-map.md) | Anime episode map: the Kitsu addon's season and absolute numbers, asked beside the details, judged in the fake checks | 2026-11-06 |
| [0051](0051-watch-party.md) | Watch party: Nuvio's own parties, run from Go, the player kept in step through a gate | 2026-11-11 |
| [0052](0052-rename-to-peli.md) | Rename to Peli: a pelican mark, and an existing install moves across on first run | 2026-11-11 |
| [0053](0053-macos-packaging.md) | macOS packaging: a drag-to-Applications DMG per architecture, signed with the hardened runtime and notarized | 2026-11-12 |
| [0054](0054-signed-auto-update.md) | Signed auto-update: Wails' updater, a signed feed on GitHub Releases, macOS first | 2026-11-12 |
| [0055](0055-ios-on-wails.md) | iOS and iPadOS on Wails' experimental iOS target, debrid only: tags not forks, a shared playback package, a boundary test — superseded in part by [0063](0063-watch-parties-on-ios.md) | 2026-11-12 |
| [0056](0056-uiscene-on-wails-ios.md) | The UIScene life cycle on Wails' iOS target: a scene delegate in Peli's own main.m, no Wails patch, no SDK stamp | 2026-11-13 |
| [0057](0057-ios-sign-in-and-keychain.md) | Signing in on iOS: email, or Nuvio's page in Safari; the session in Peli's own AfterFirstUnlock Keychain class | 2026-11-13 |
| [0058](0058-ios-playback-engine.md) | The iOS playback engine: libmpv in a GLES view under the webview, hardware decoding chosen per file, a shared rules package — superseded in part by [0063](0063-watch-parties-on-ios.md) | 2026-11-13 |
| [0059](0059-ios-suspension-offline-and-sign-in-sheet.md) | Suspension, interruptions and offline on iOS: UIKit lifecycle, a fixed order on the way out, GL parked, AniList sign-in in a sheet | 2026-11-13 |
| [0060](0060-pre-resolve-top-pick.md) | Pre-resolving the top pick: an opt-in device setting, off by default, that resolves a cached debrid top pick before it's picked | 2026-11-17 |
| [0061](0061-device-pairing.md) | Device pairing: copying SIMKL, AniList and the TMDB key to another device by QR code, end to end encrypted | 2026-11-17 |
| [0062](0062-anime-tab-follows-poster-addon.md) | The Anime tab follows the poster addon: one card per IMDb title, opening that title | 2026-11-20 |
| [0063](0063-watch-parties-on-ios.md) | Watch parties on iOS: the party joins the build, suspension closes its socket and not its seat | 2026-11-21 |
| [0064](0064-downloads-for-offline-viewing.md) | Downloads for offline viewing: Go downloads the picked stream into a per-device folder, and a downloaded copy always plays first | 2026-11-22 |
| [0065](0065-subtitle-autosync.md) | Subtitle AutoSync: addon subtitles lined up with the video's own subtitle timing from its Matroska index | 2026-11-24 |
| [0066](0066-live-tv.md) | Live TV: IPTV channels from M3U playlists with an XMLTV guide, parsed and kept in Go per profile, URLs in the keychain, its own live player | 2026-11-25 |
| [0067](0067-party-announcement-in-synced-data.md) | Announcing a live watch party in the account's synced data: a small row under a platform key Peli owns, listed on the Join page and confirmed by the code's preview | 2026-11-26 |
| [0068](0068-casting.md) | Casting: Chromecast and AirPlay, with a small server on the local network for files and links that need headers | 2026-12-27 |
| [0069](0069-episode-notifications.md) | Episode notifications: the system's own schedule on macOS and iOS, a timer on Windows | 2026-12-27 |
| [0070](0070-links-and-going-back-to-a-party.md) | peli:// links that never act by themselves, and going back to a party after a quit or a crash, its code kept in the keychain | 2026-12-27 |
| [0071](0071-xtream-catch-up-and-addon-channels.md) | Live TV: Xtream logins, catch-up and addons' channels | 2026-12-27 |
| [0072](0072-profile-backup.md) | Backup: a profile saved to a file, with no keys in it unless asked, and merged back into a local profile | 2026-12-27 |
| [0073](0073-windows-packaging.md) | Windows packaging: a per-user NSIS installer, and updates that run it silently | 2026-12-27 |
| [0074](0074-translations.md) | Translations: a small runtime, English as the key, a reload to change language | 2026-12-27 |

0001–0005 came out of the M0 gate review ([`../m0-gate-review.md`](../m0-gate-review.md), #8).
