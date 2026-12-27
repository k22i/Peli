import { Events } from "@wailsio/runtime";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Service as Player, type Ended, type LoadOptions, type State } from "@bindings/player";
import type { Track, Watching } from "@bindings/playback";
import { Service as Streams, type Source } from "@bindings/streams";
import { t, tn } from "@/lib/i18n";
import {
  audioLanguagesOf,
  languageName,
  type DeviceSettings,
  type ProfileSettings,
} from "@/lib/settings";
import { isPictureSubtitle, isStyledSubtitle, wantedSubtitleLanguage } from "@/lib/subtitles";

// The player (#60, ADR-0039): libmpv in Go, under the webview, driven
// through internal/player's Service. Its state comes back as events:
// player:state (everything but the time, when it changes), player:time
// (position, duration and buffer, ~4 a second) and player:ended (played to
// the end, or failed). Events sent before a page listens arrive late, so
// usePlayerState reads a snapshot when it mounts. Times are in seconds.

export const stateEvent = "player:state";
export const timeEvent = "player:time";
export const endedEvent = "player:ended";

export { Player };
export type { Ended, LoadOptions, Track, Watching };
export type PlayerState = State;

export const idleState: PlayerState = {
  audioDelay: 0,
  volumeMax: 100,
  active: false,
  loading: false,
  paused: false,
  buffering: false,
  bufferPercent: 0,
  seeking: false,
  seekable: false,
  position: 0,
  duration: 0,
  buffered: 0,
  volume: 100,
  muted: false,
  speed: 1,
  fullscreen: false,
  mini: false,
  tracks: [],
  chapters: [],
  hwdec: "",
  hdr: false,
  subtitleDelay: 0,
  subtitleSize: "medium",
  subtitleText: "",
  secondarySubtitleText: "",
  loopA: null,
  loopB: null,
};

// The player's state: a snapshot on mount, then every event after it.
export function usePlayerState(): PlayerState {
  const [state, setState] = useState<PlayerState>(idleState);
  useEffect(() => {
    let live = true;
    // An event that lands before the snapshot is newer than it.
    let heard = false;
    const offState = Events.On(stateEvent, (event) => {
      heard = true;
      setState(event.data);
    });
    const offTime = Events.On(timeEvent, (event) => {
      setState((current) => ({ ...current, ...event.data }));
    });
    Player.Snapshot()
      .then((snapshot) => {
        if (live && !heard) setState(snapshot);
      })
      .catch(() => {});
    return () => {
      live = false;
      offState();
      offTime();
    };
  }, []);
  return state;
}

// Calls onEnded when a file ends by itself.
export function usePlayerEnded(onEnded: (ended: Ended) => void) {
  const ended = useEffectEvent(onEnded);
  useEffect(() => Events.On(endedEvent, (event) => ended(event.data)), []);
}

// Asks for an expired link again from its addon, through the redirects
// (ADR-0037), and plays the new one with options. Debrid links expire,
// sometimes mid-film. Returns the new source.
export async function reloadExpired(source: Source, options: LoadOptions): Promise<Source> {
  // A downloaded file (ADR-0064) is a path, not a link: there is nothing to
  // ask for again, and nothing may go out to the network for it.
  if (source.origin.startsWith("download:")) throw new Error("a download has no link to renew");
  const fresh = await Streams.Resolve({ url: source.origin, headers: source.headers });
  await Player.Load(fresh, options);
  return fresh;
}

// Load's options from start (#62): the profile's languages, captions and
// subtitle size, or this device's subtitles when they're always on. For the
// same file again (a retry, a fresh link), the tracks it was playing, as the
// user may have picked others: their languages, and subtitles on if a full
// track was showing. With watching, Go keeps the profile's progress in it as
// it plays (#64); every Load of it, retries too, has to pass it.
export function loadOptions(
  start: number,
  settings: ProfileSettings | undefined,
  playing: Track[] = [],
  watching?: Watching,
  device?: Pick<DeviceSettings, "subtitles">,
): LoadOptions {
  const always = device?.subtitles?.always === true;
  const options = {
    start,
    audioLanguages: audioLanguagesOf(settings),
    subtitleLanguage: settings?.subtitleLanguage ?? "",
    captions: settings?.captions ?? "system",
    subtitleSize: settings?.subtitleSize ?? "",
    ...(settings?.subtitleStyle?.font && { subtitleStyle: settings.subtitleStyle }),
    ...(watching && { watching }),
  };
  // The device's subtitles are on for every file, in its own style, and in a
  // language the profile may never have picked.
  const wanted = always
    ? {
        captions: "on" as const,
        subtitleLanguage: options.subtitleLanguage || wantedSubtitleLanguage(settings),
        ...(device?.subtitles?.style?.font && { subtitleStyle: device.subtitles.style }),
      }
    : {};
  const audio = playing.find((track) => track.type === "audio" && track.selected);
  if (!audio) return { ...options, ...wanted };
  const sub = playing.find((track) => track.type === "sub" && track.selected);
  return {
    ...options,
    ...wanted,
    audioLanguages: languageCodes(audio.lang),
    subtitleLanguage: languageCode(sub?.lang),
    captions: sub && !sub.forced ? "on" : "off",
  };
}

// Go takes ISO 639 codes only; mpv's tags may be anything.
const languageCode = (lang = "") => (/^[a-z]{2,3}$/.test(lang) ? lang : "");

// The language of the track that was playing, as a list of one, or none.
const languageCodes = (lang = ""): string[] => (languageCode(lang) ? [lang] : []);

// A track as the pickers show it: its language (or title) as the name, and
// what tells it apart: "English", "Commentary · AC3 · 5.1". A picture
// subtitle track (a Blu-ray's or a DVD's) says "Image", since no style reaches
// it, and a styled one (ASS) "Styled", since parts of its look stay; the
// player's panel shows these as badges instead (image false).
export function trackLabel(
  track: Track,
  { image = true }: { image?: boolean } = {},
): { name: string; detail: string } {
  const language = track.lang && track.lang !== "und" ? languageName(track.lang) : "";
  const name = language || track.title || t("Track {number}", { number: track.id });
  const detail = [
    language && track.title !== language ? track.title : "",
    image && isPictureSubtitle(track) ? t("Image") : "",
    image && isStyledSubtitle(track) ? t("Styled") : "",
    track.type === "audio" ? track.codec.toUpperCase() : "",
    track.type === "audio" ? channelsLabel(track.channels ?? 0) : "",
    track.forced ? t("Forced") : "",
    track.hearingImpaired ? "SDH" : "",
    track.external ? t("External") : "",
  ];
  return { name, detail: detail.filter(Boolean).join(" · ") };
}

function channelsLabel(channels: number): string {
  const layouts: Record<number, string> = { 1: t("Mono"), 2: t("Stereo"), 6: "5.1", 8: "7.1" };
  return layouts[channels] ?? (channels > 0 ? tn(channels, "{count} ch", "{count} ch") : "");
}

// The track after current in ids, back to the first after the last: 0, for
// subtitles off, leads the list when ids includes it. ids without current
// starts from the first.
export function nextTrackId(ids: number[], current: number): number {
  if (ids.length === 0) return current;
  return ids[(ids.indexOf(current) + 1) % ids.length]!;
}

// How far subtitles can move either way, in seconds: Go's MaxSubtitleDelay.
export const maxSubtitleDelay = 600;

// "0.3 s later", "1.2 s earlier", "On time".
export function subtitleDelayText(delay: number): string {
  if (Math.abs(delay) < 0.05) return t("On time");
  const seconds = Math.abs(delay).toFixed(1);
  return delay > 0 ? t("{seconds} s later", { seconds }) : t("{seconds} s earlier", { seconds });
}

// "4:05", or "1:02:03" from an hour on.
export function formatTime(seconds: number): string {
  const total = Math.max(0, Math.floor(Number.isFinite(seconds) ? seconds : 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

// Sends one value at a time, and when it's done the newest that came in
// meanwhile: a drag makes dozens of values a second, and the player only
// has to follow the last. Errors are dropped, as the state events say what
// happened.
export function latestOnly<T>(send: (value: T) => Promise<unknown>): (value: T) => void {
  let busy = false;
  let next: { value: T } | undefined;
  const run = (value: T) => {
    busy = true;
    send(value)
      .catch(() => {})
      .finally(() => {
        busy = false;
        if (!next) return;
        const queued = next.value;
        next = undefined;
        run(queued);
      });
  };
  return (value) => {
    if (busy) next = { value };
    else run(value);
  };
}

// A value the user just set, shown in place of the player's until the
// player's catches up (reached says when) or a few seconds pass. A round
// trip through mpv takes 100 ms and more on a slow machine, and controls
// that wait for it feel broken (M0, #8).
export function useAhead<T>(
  actual: T,
  reached: (actual: T, wanted: T) => boolean,
): [shown: T, set: (wanted: T) => void] {
  const [wanted, setWanted] = useState<{ value: T }>();
  if (wanted && reached(actual, wanted.value)) setWanted(undefined);
  useEffect(() => {
    if (!wanted) return undefined;
    const timer = setTimeout(() => setWanted(undefined), aheadFor);
    return () => clearTimeout(timer);
  }, [wanted]);
  return [wanted ? wanted.value : actual, (value) => setWanted({ value })];
}

const aheadFor = 3000;

// Whether the pointer and keys have been still for ms, and wake, to call
// on every move or key, and hide to go idle now.
export function useIdle(ms: number): [idle: boolean, wake: () => void, hide: () => void] {
  const [idle, setIdle] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const wake = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setIdle(true), ms);
    setIdle(false);
  };
  useEffect(() => {
    timer.current = setTimeout(() => setIdle(true), ms);
    return () => clearTimeout(timer.current);
  }, [ms]);
  // A tap on the picture while the controls show hides them at once.
  const hide = () => {
    clearTimeout(timer.current);
    setIdle(true);
  };
  return [idle, wake, hide];
}
