import { skipToken, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import type { Source } from "@bindings/streams";
import { toastManager } from "@/components/ui/toast";
import {
  addonsFor,
  manifestQuery,
  streamsQuery,
  type CatalogSource,
  type ContentType,
  type LoadedAddon,
  type Stream,
} from "@/lib/addon-protocol";
import { addonsQuery } from "@/lib/addons";
import { feature } from "@/lib/features";
import { useLoadedAddons } from "@/lib/home";
import { t } from "@/lib/i18n";
import { loadOptions, Player } from "@/lib/player";
import { currentProfileQuery } from "@/lib/profile";
import { wailsResolver } from "@/lib/resolve";
import { deviceSettingsQuery, profileSettingsQuery } from "@/lib/settings";
import { isTorrentSource, torrentRequest, Torrents, wailsTorrentOpener } from "@/lib/torrent";

// Addons' live channels on Live TV (ADR-0071): their catalogs of type "tv",
// and playing one of their channels in the live player, with no progress,
// watched marks or scrobbles (ADR-0066). Stream URLs can embed the user's
// keys: never log them.

export type ChannelCatalog = CatalogSource & { ref: string; title: string };

// The "tv" catalogs that can be shown as they are. One that requires a search
// is a search catalog, and one that requires anything else can't be asked.
export function channelCatalogs(addons: readonly LoadedAddon[]): ChannelCatalog[] {
  return addons.flatMap((addon) =>
    addon.manifest.behaviorHints.configurationRequired
      ? []
      : addon.manifest.catalogs
          .filter(
            (catalog) =>
              catalog.type === "tv" &&
              catalog.extra.every(
                (extra) =>
                  !extra.isRequired || (extra.name === "genre" && (extra.options?.length ?? 0) > 0),
              ),
          )
          .map((catalog) => ({
            addon,
            catalog,
            ref: `${addon.url}|${catalog.id}`,
            title: `${addon.manifest.name} · ${catalog.name || t("TV")}`,
          })),
  );
}

// A profile's channel catalogs, from its visible addons. None for a kids
// profile (ADR-0066). The nav asks through this, so it only reads the current
// profile the app already has and never asks the store for it: on the welcome
// screen that would make a Guest.
export function useChannelCatalogs(profileId: number): ChannelCatalog[] {
  const profile = useQuery({ ...currentProfileQuery, enabled: false }).data;
  const known = profile !== undefined && profile.id === profileId && profile.kids !== true;
  const { addons } = useLoadedAddons(known ? profileId : 0);
  return known ? channelCatalogs(addons) : [];
}

export const useHasAddonChannels = (profileId: number) => useChannelCatalogs(profileId).length > 0;

// --- Streams ------------------------------------------------------------------

// Whether a channel's stream can play here: a link, or a torrent where the
// app has torrents. YouTube ids and web links can't.
export const isPlayableStream = (stream: Stream) =>
  Boolean(stream.url) || (feature("torrent") && Boolean(stream.infoHash));

export const streamKey = (stream: Stream) =>
  stream.url ?? `${stream.infoHash}:${stream.fileIdx ?? ""}`;

function openStream(stream: Stream, signal: AbortSignal): Promise<Source> {
  return stream.url
    ? wailsResolver(stream.url, stream.behaviorHints?.proxyHeaders?.request ?? {}, signal)
    : wailsTorrentOpener(torrentRequest(stream), signal);
}

// Torrents tried at most: a dead one takes 45 s to give up on.
const maxTorrents = 2;

// The first of the channel's streams that resolves: every enabled stream
// addon is asked at once and their answers are tried in the user's order,
// links before torrents.
async function firstStream(
  client: QueryClient,
  profileId: number,
  type: ContentType,
  id: string,
  signal: AbortSignal,
): Promise<{ source: Source; stream: Stream } | undefined> {
  const installed = (await client.ensureQueryData(addonsQuery(profileId))) ?? [];
  const loaded = await Promise.all(
    installed
      .filter((addon) => addon.enabled)
      .map(async ({ url }) => {
        const manifest = await client.ensureQueryData(manifestQuery(url)).catch(() => undefined);
        return manifest && { url, manifest };
      }),
  );
  // Asked afresh: a live link from minutes ago has likely expired.
  const answers = addonsFor(
    loaded.filter((addon) => addon !== undefined),
    "stream",
    type,
    id,
  ).map((addon) =>
    client
      .fetchQuery({ ...streamsQuery(addon.url, type, id), staleTime: 0 })
      .then((answer) => answer.streams.filter(isPlayableStream))
      .catch((): Stream[] => []),
  );
  const tryOpen = async (stream: Stream) => {
    signal.throwIfAborted();
    try {
      return { source: await openStream(stream, signal), stream };
    } catch {
      signal.throwIfAborted();
      return undefined;
    }
  };
  const torrents: Stream[] = [];
  for (const answer of answers) {
    // One at a time: each resolve can make a debrid service start a download.
    // oxlint-disable-next-line no-await-in-loop
    for (const stream of await answer) {
      if (!stream.url) {
        torrents.push(stream);
        continue;
      }
      // oxlint-disable-next-line no-await-in-loop
      const opened = await tryOpen(stream);
      if (opened) return opened;
    }
  }
  for (const stream of torrents.slice(0, maxTorrents)) {
    // oxlint-disable-next-line no-await-in-loop
    const opened = await tryOpen(stream);
    if (opened) return opened;
  }
  return undefined;
}

// --- Playing ------------------------------------------------------------------

export type AddonChannel = { type: ContentType; id: string; name: string };

// The addon channel in the player and the stream it plays, for the player's
// stream menu. In memory only.
export type NowPlayingChannel = AddonChannel & { profileId: number; stream: Stream };

const nowPlayingKey = ["addon-live-channel"] as const;

export const useNowPlayingChannel = () =>
  useQuery<NowPlayingChannel>({
    queryKey: nowPlayingKey,
    queryFn: skipToken,
    gcTime: Number.POSITIVE_INFINITY,
  }).data;

// Loads an opened source with no Watching, so nothing is recorded, and shows
// the live player.
function useLoadChannel() {
  const client = useQueryClient();
  const navigate = useNavigate();
  return async (
    channel: NowPlayingChannel,
    source: Source,
    signal: AbortSignal,
    replace = false,
  ) => {
    const [settings, device] = await Promise.all([
      client.fetchQuery(profileSettingsQuery(channel.profileId)).catch(() => undefined),
      client.fetchQuery(deviceSettingsQuery).catch(() => undefined),
    ]);
    signal.throwIfAborted();
    await Player.Load(source, loadOptions(0, settings, [], undefined, device));
    client.setQueryData(nowPlayingKey, channel);
    await navigate({
      to: "/player",
      replace,
      state: (state) => ({
        ...state,
        player: { title: channel.name, source, live: { channelId: "", group: "", addon: true } },
      }),
    });
  };
}

// One opening at a time: a newer pick, or leaving, drops the one before.
function useLatestSignal() {
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  return () => {
    current.current?.abort();
    current.current = new AbortController();
    return current.current.signal;
  };
}

// Worded as a playlist channel's failure is (lib/livetv.ts, which imports this
// module).
const unavailable = (name: string) =>
  toastManager.add({ type: "error", title: t("Channel unavailable"), description: name });

// Playing an addon's channel; `opening` is the id of the one being opened.
export type AddonChannelPlayer = {
  play: (channel: AddonChannel) => Promise<void>;
  opening: string | undefined;
};

export function usePlayAddonChannel(profileId: number): AddonChannelPlayer {
  const client = useQueryClient();
  const load = useLoadChannel();
  const next = useLatestSignal();
  const [opening, setOpening] = useState<string>();
  const play = async ({ type, id, name }: AddonChannel) => {
    const signal = next();
    setOpening(id);
    try {
      const found = await firstStream(client, profileId, type, id, signal);
      if (!found) unavailable(name);
      else await load({ profileId, type, id, name, stream: found.stream }, found.source, signal);
    } catch {
      if (!signal.aborted) unavailable(name);
    }
    if (!signal.aborted) setOpening(undefined);
  };
  return { play, opening };
}

// Changes the playing channel to another of its streams.
export function useSwitchStream(channel: NowPlayingChannel, playing: Source | undefined) {
  const load = useLoadChannel();
  const next = useLatestSignal();
  return async (stream: Stream) => {
    const signal = next();
    try {
      const source = await openStream(stream, signal);
      await load({ ...channel, stream }, source, signal, true);
      if (isTorrentSource(playing) && !isTorrentSource(source)) {
        Torrents.Release().catch(() => {});
      }
    } catch {
      if (!signal.aborted) unavailable(channel.name);
    }
  };
}
