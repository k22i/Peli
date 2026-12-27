---
status: accepted
date: 2026-12-27
---

# Casting: Chromecast and AirPlay, with a small server on the local network

People want the film on the TV. Peli casts to Chromecasts (found on the network) and to AirPlay receivers (through the system's own picker). The TV fetches the video itself; Peli sends it an address and controls playback.

Nothing here has run against a real Chromecast or Apple TV. The Chromecast side is tested against a fake receiver that speaks the protocol.

## Decisions

1. **No conversion.** Peli doesn't transcode or remux, so `Supports` says beforehand what a TV can play. Chromecast: mp4, m4v, webm, mkv and HLS with h264/hevc/vp8/vp9/av1 and aac/mp3/opus/vorbis/flac/ac3/eac3; DTS and TrueHD are refused. mkv, hevc, av1, ac3 and eac3 depend on the model, so they are allowed but not promised (`Sure` false), as is anything whose codecs aren't known. AirPlay: mp4, m4v, mov or HLS with h264/hevc and aac/ac3/eac3/alac/mp3. Torrent streams don't cast.
2. **Cast v2 is written by hand.** TLS to port 8009 with a length-prefixed protobuf of six fields, so no protobuf dependency. The device's certificate is self-signed for no host name, so it isn't verified. Peli launches Google's default media receiver (`CC1AD845`); there is no receiver app of its own to register and host.
3. **Discovery.** On macOS and iOS through mDNSResponder (dns_sd), as pairing does (ADR-0061): an app's own multicast needs an entitlement on iOS. Elsewhere a small mDNS browser that asks from its own port, so 5353 is never bound. Discovery runs only while the frontend asks, and stops by itself after a minute.
4. **A dead link** (15 s of silence, or a closed connection) gets one try back to the same receiver session, then the cast reports `lost`.
5. **A server on the local network, only while casting.** A plain link goes to the TV as it is. Downloaded files, links that need an addon's headers or User-Agent, and subtitles (SubRip converted to WebVTT) are served by Peli: on the interface that reaches the TV, a random port, a 128-bit token per item, only the registered items, never an address a client names. Peli's own User-Agent doesn't count as needing the proxy.
6. **One cast at a time.** A new one replaces the old, also while it is still connecting. How far the TV got is reported like the player's own playback (`playback.Report`, every `ReportEvery` while playing), so progress, the watched mark and trackers follow.
7. **Quitting Peli stops the TV**, so nothing keeps playing from a server that is gone.
8. **AirPlay** is AVPlayer plus the system's picker (AVRoutePickerView, pressed from code), on macOS and iOS only; the one Device is that picker. Nothing counts as casting until AVPlayer's external playback is active: when the picker closes, Peli plays muted and unseen (there is no layer) to let AVPlayer take up the route, and after 8 s with none it goes idle. Losing the route pauses and reports lost. Files and links that need headers are served as for Chromecast. On iOS the audio session is set to long-form video for the cast and then restored.

## Not done

- HLS that needs headers: the server serves registered items, not the segments a playlist names, so `Supports` refuses it.
- External subtitle files over AirPlay (AVPlayer only shows tracks inside the video or its HLS playlist).
- Queueing, and the next episode starting by itself.
- Filtering out audio-only Cast devices.

## Not checked

- A real Chromecast, Google TV or speaker group: launch, load, subtitles, volume, the mkv content type, which codecs each model takes.
- A real Apple TV or AirPlay TV.
- Discovery on a real network, on iOS (the Local Network prompt) and on Windows or Linux (firewall).
