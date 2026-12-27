---
status: accepted
date: 2026-12-27
---

# Live TV: Xtream logins, catch-up and addon channels

ADR-0066 left out Xtream Codes logins, catch-up TV and Stremio addons' `tv` and `channel` catalogs. Many providers hand out a server, a username and a password rather than a playlist link, and many record their channels for a few days.

## Decisions

1. **An Xtream account is a second kind of source.** It takes a server, a username and a password; a guide URL of your own still overrides the server's. A server typed without a scheme is taken as `http`.
2. **The login is checked before anything is saved.** `player_api.php` answers: a refused, banned or expired account is `denied`, and an answer that isn't an Xtream one is `not_playlist`.
3. **The login lives only in the keychain,** as one JSON item (`livetv.<id>.xtream`). The store's record gains `kind` and nothing else; older records have none and read as M3U, so there is no migration. The `xmltv.php` URL is built from the keychain at each fetch and never written down.
4. **A refresh gives the same channels a playlist would.** `get_live_categories` and `get_live_streams` become entries (group, logo, `epg_channel_id` as `tvg-id`), read an item at a time under the playlist's size cap. Numbers that arrive as strings are accepted. Streams are `.ts`, or `.m3u8` when the account allows only that.
5. **An Xtream channel's id is made from its `stream_id`,** so a provider renaming or regrouping it keeps favourites and recents. The `<source>:<12 hex>` shape is unchanged.
6. **Every kind of catch-up becomes one URL template** when the playlist is parsed: M3U's `default`, `append`, `shift`, `flussonic`/`fs` and `xc` (from `catchup`, `catchup-type`, `catchup-source`, `catchup-days` or `tvg-rec`, per entry or in the header), and Xtream's `timeshift` link. A kind we don't know, a placeholder we don't know or a link the kind can't be built from gives `CatchUpDays` 0, so there is no button that fails. A kind with no number of days gets one day.
7. **Times in links.** `{utc}`, `{start}`, `{end}` and their formats are UTC. The bare `{Y}{m}{d}{H}{M}{S}` are the server's time zone for an Xtream account (`server_info`), and this device's for an M3U playlist, which names none.
8. **`CatchUp` plays only what can still be there:** a programme that has started, no more than `CatchUpDays` ago. Anything else, another profile's channel or a kids profile is `no_catch_up`.
9. **The guide keeps the past only where it can be played.** Channels with catch-up keep programmes back to the longest reach among their source's channels, at most 7 days; the others keep 2 hours, as before.

## Addons' live channels

10. **Catalogs of type `tv` from visible, enabled addons show on `/live`,** one rail per catalog, titled addon · catalog, with the catalog's genre and search extras. A catalog that pages opens as a grid with Show all. A search-only `tv` catalog is not listed.
11. **Kids profiles get none.** Such an addon also makes Live TV appear in the nav.
12. **Picking a channel asks every enabled stream addon afresh** and plays the first stream that resolves (addon order, links before torrents, torrents only where on) in the live player, with no progress, watched marks or scrobbles. The player offers the other streams in a Streams menu; when none resolves it says "Channel unavailable".

## Not done

- `channel`-type addon catalogs: their title pages treat them as films, so their videos aren't listed.
- Guides from addons, and favourites for addon channels.
- Stalker portal logins.
- Recording.
- Films and series from an Xtream account (`get_vod_streams`, `get_series`).
- Catch-up for programmes older than the 7 days the guide keeps.

## Not checked

- No real Xtream server or provider playlist: the link formats follow what players commonly send, tested against a fake panel and sample playlists.
- Playback and seeking of a catch-up stream in mpv and on iOS.
