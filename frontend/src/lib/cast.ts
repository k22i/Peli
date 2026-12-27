import { queryOptions, useQuery, useQueryClient } from "@tanstack/react-query";
import { Events } from "@wailsio/runtime";
import { useEffect } from "react";

import {
  Service as Cast,
  type Device,
  type Devices,
  type Media,
  type State,
  type Support,
} from "@bindings/cast";
import type { Watching } from "@bindings/playback";
import type { Source } from "@bindings/streams";
import { toastManager } from "@/components/ui/toast";
import type { Stream } from "@/lib/addon-protocol";
import { errorCode } from "@/lib/error-code";
import { t } from "@/lib/i18n";
import { isDownloadSource } from "@/lib/playback";
import type { PlayerState } from "@/lib/player";
import {
  languageLabel,
  subtitleLanguage,
  type AddonSubtitle,
  type SubtitleTarget,
} from "@/lib/subtitles";
import { isTorrentSource } from "@/lib/torrent";

// Playing on a TV (ADR-0068): internal/cast finds Chromecasts and AirPlay,
// sends them a Media and reports what the TV does in cast:state.

export { Cast };
export type { Device, Devices, Media, Support };
export type CastState = State;

export const castStateEvent = "cast:state";
export const castDevicesEvent = "cast:devices";

export const idleCast: CastState = {
  status: "idle",
  device: null,
  title: "",
  subtitle: "",
  poster: "",
  position: 0,
  duration: 0,
  volume: 1,
  muted: false,
  error: "",
  watching: null,
};

// Both are only ever changed by their events once first read.
export const castStateQuery = queryOptions({
  queryKey: ["cast", "state"],
  queryFn: () => Cast.State(),
  staleTime: Infinity,
});

export const castDevicesQuery = queryOptions({
  queryKey: ["cast", "devices"],
  queryFn: () => Cast.Devices(),
  staleTime: Infinity,
});

// Keeps the two queries in step with Go. Mounted once, at the root.
export function useCastEvents() {
  const client = useQueryClient();
  useEffect(() => {
    const offState = Events.On(castStateEvent, (event) => {
      client.setQueryData(castStateQuery.queryKey, event.data);
    });
    const offDevices = Events.On(castDevicesEvent, (event) => {
      client.setQueryData(castDevicesQuery.queryKey, event.data);
    });
    return () => {
      offState();
      offDevices();
    };
  }, [client]);
}

// What the TV is doing: idle until Go says otherwise.
export function useCast(): CastState {
  return useQuery(castStateQuery).data ?? idleCast;
}

export function castProblem(code: string | undefined): string {
  switch (code) {
    case "unreachable":
      return t("The TV doesn’t answer. Check that it’s on and on the same Wi-Fi.");
    case "format":
      return t("This TV can’t play this file’s format.");
    case "refused":
      return t("The TV wouldn’t play this. Try another stream.");
    case "lost":
      return t("The connection to the TV dropped.");
    case "not_found":
      return t("That TV isn’t on the network any more.");
    case "torrent":
      return t("Torrent streams can’t play on a TV.");
    case "unsupported":
      return t("Playing on a TV isn’t available on this device.");
    case "invalid":
      return t("Peli couldn’t send this to the TV.");
    default:
      return t("Casting didn’t work. Try again.");
  }
}

// What was last sent, for Try again. Memory only: it holds the stream's link.
let lastCast: { deviceID: string; media: Media } | undefined;

function play(deviceID: string, media: Media): Promise<void> {
  lastCast = { deviceID, media };
  return Cast.Play(deviceID, media);
}

// A control that fails says why in a toast; the state events say the rest.
const tell = (call: Promise<unknown>) =>
  void call.catch((error: unknown) =>
    toastManager.add({ type: "error", title: castProblem(errorCode(error)) }),
  );

const actions = {
  // Rejects, so the caller can say why where the TV was picked.
  play,
  // Sends the last thing again, from where the TV got to; undefined when this
  // run of the app didn't send it.
  retry: (position: number) => {
    const last = lastCast;
    if (!last) return false;
    tell(play(last.deviceID, { ...last.media, startAt: position || last.media.startAt }));
    return true;
  },
  canRetry: () => lastCast !== undefined,
  resume: () => tell(Cast.Resume()),
  pause: () => tell(Cast.Pause()),
  seek: (to: number) => tell(Cast.Seek(to)),
  setVolume: (to: number) => tell(Cast.SetVolume(to)),
  setMuted: (on: boolean) => tell(Cast.SetMuted(on)),
  stop: () => tell(Cast.Stop()),
};

export function useCastActions() {
  return actions;
}

// A downloaded file's path as a file:// address, as internal/downloads writes
// them.
function fileURL(path: string): string {
  if (path.startsWith("file:")) return path;
  const slashed = path.replaceAll("\\", "/");
  const absolute = slashed.startsWith("/") ? slashed : `/${slashed}`;
  return `file://${encodeURI(absolute).replaceAll("#", "%23").replaceAll("?", "%3F")}`;
}

// The last part of a link or path: the file's name, "" when there is none.
function baseName(url: string, isPath: boolean): string {
  if (isPath) return url.split(/[/\\]/).at(-1) ?? "";
  try {
    return decodeURIComponent(new URL(url).pathname.split("/").at(-1) ?? "");
  } catch {
    return "";
  }
}

// What the player page knows of what it plays, as the Media a TV takes.
export function castMedia({
  source,
  stream,
  state,
  target,
  watching,
  title,
  episode,
  poster,
  subtitles = [],
  showing,
  position = state.position,
}: {
  source: Source;
  stream?: Stream | undefined;
  state: Pick<PlayerState, "position" | "tracks">;
  target?: SubtitleTarget | undefined;
  watching?: Watching | undefined;
  title: string;
  episode?: string | undefined;
  poster?: string | undefined;
  // The addon (or downloaded) subtitles, and the key of the one showing.
  subtitles?: AddonSubtitle[] | undefined;
  showing?: string | undefined;
  position?: number | undefined;
}): Media {
  const downloaded = isDownloadSource(source);
  const tracks = state.tracks ?? [];
  const selected = (type: string) => tracks.find((track) => track.type === type && track.selected);
  // The TV shows what the player does: the addon subtitle showing, or, when
  // it's one inside the file (which a TV mostly can't draw), an addon one in
  // the same language.
  const track = selected("sub");
  const language = track ? subtitleLanguage(track.lang).code : "";
  const subtitle =
    subtitles.find((each) => each.key === showing) ??
    (language ? subtitles.find((each) => each.code === language) : undefined);
  return {
    url: downloaded ? fileURL(source.url) : source.url,
    headers: source.headers,
    userAgent: source.userAgent,
    contentType: source.contentType,
    filename:
      target?.extra["filename"]?.toString() ??
      stream?.behaviorHints?.filename ??
      baseName(source.url, downloaded),
    videoCodec: selected("video")?.codec ?? "",
    audioCodec: selected("audio")?.codec ?? "",
    torrent: isTorrentSource(source),
    title,
    subtitle: episode ?? "",
    poster: poster ?? "",
    startAt: Math.max(0, position),
    subtitles: subtitle
      ? [
          {
            url: subtitle.url,
            language: subtitle.code || subtitle.language,
            label: languageLabel(subtitle.language),
            on: true,
          },
        ]
      : [],
    watching: watching ?? null,
  };
}
