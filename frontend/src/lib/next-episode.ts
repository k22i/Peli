import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import type { ProfileSettings } from "@bindings/store";
import { Connection } from "@bindings/syncer";
import { streamsQuery, type Meta } from "@/lib/addon-protocol";
import { chosenSourceQuery, remembered } from "@/lib/chosen-source";
import { playableQuery, type Playable } from "@/lib/downloads";
import { useEpisodeMap } from "@/lib/episode-map";
import { useLoadedAddons } from "@/lib/home";
import { titleContext, type Candidate } from "@/lib/ranking";
import { attempts, resolvePick, type Resolved } from "@/lib/resolve";
import { deviceSettingsQuery } from "@/lib/settings";
import { useConnection } from "@/lib/sync";
import { rankingPrefs, useRankedStreams, useStreamAddons, useStreams } from "@/lib/streams";
import { episodeNumbersFromId, episodes, mainEpisodes, type Episode } from "@/lib/title";
import { tmdbRef, useTmdbAliases } from "@/lib/tmdb";

// The next episode (#65, F22): once the episode playing counts as watched
// (90 %, as Go marks it, #64), a card offers the next one and counts down
// to the end of the file, when it plays. Its streams are asked for and
// ranked as the card shows, and the top pick's link resolved, so Play now
// starts at once. Torrents wait until it plays: opening one stops the torrent
// playing (internal/torrent plays one at a time), and starts peer traffic
// for an episode the user may cancel.

// The episode after videoId: the next one out, in order, outside Specials
// (as Play on the title page goes). None after the last, for a special, or
// for a film.
export function nextEpisode(
  meta: Meta,
  videoId: string,
  now = Date.now(),
  known?: { season?: number | null | undefined; episode?: number | null | undefined },
): Episode | undefined {
  const list = mainEpisodes(episodes(meta), now);
  let index = list.findIndex((episode) => episode.id === videoId);
  if (index < 0) {
    const numbers =
      episodeNumbersFromId(videoId, meta.id) ??
      (known?.season != null && known?.episode != null
        ? { season: known.season, episode: known.episode }
        : undefined);
    if (numbers) {
      index = list.findIndex(
        (episode) => episode.season === numbers.season && episode.episode === numbers.episode,
      );
    }
  }
  return index < 0 ? undefined : list[index + 1];
}

// Where the countdown starts, in seconds: where the file counts as watched,
// 90 % of at least a minute (internal/watching), or where its credits start
// when that's later (#69), so the card doesn't cover the last scene. Never
// before the watched mark: Play now would leave the episode unwatched. None
// for a shorter file or one of unknown length.
export function countdownFrom(duration: number, credits?: number): number | undefined {
  if (duration < 60) return undefined;
  const watched = duration * 0.9;
  return credits !== undefined && credits > watched && credits < duration ? credits : watched;
}

// Asking, ranked and ready to play, or no stream to play. A ready one
// without `resolved` is a torrent, resolved when it plays. `names` are the
// stream addons' names, by URL. A downloaded episode (ADR-0064) is ready at
// once, with nothing asked, ranked or resolved.
export type PreparedNext =
  | { status: "finding" }
  | { status: "downloaded"; playable: Playable }
  | {
      status: "ready";
      candidate: Candidate;
      resolved?: Resolved;
      names: ReadonlyMap<string, string>;
    }
  | { status: "none" };

// How long the ranking stays the same, once every addon has answered,
// before its top pick is taken.
const settleAfter = 500;

// Gets the next episode ready while mounted: its streams from every stream
// addon, ranked as the picker ranks them, and the top pick resolved. Leaving
// aborts what's still out. The top pick is the closest match to the source
// the show last played from (#58), as in the picker, so the pick waits for
// the store to say what that was.
export function usePreparedNext(
  profileId: number,
  meta: Meta,
  next: Episode,
  settings: ProfileSettings | undefined,
): PreparedNext {
  const client = useQueryClient();
  const { addons, loading } = useStreamAddons(profileId);
  // A downloaded copy plays before anything is asked (ADR-0064), and offline
  // there is nobody to ask: no addon is.
  const local = useQuery(playableQuery(profileId, next.id));
  const offline = useConnection() === Connection.Offline;
  const asking = !local.isPending && !local.data && !offline;
  const sources = useStreams(asking ? addons : [], meta.type, next.id);
  const chosen = useQuery(chosenSourceQuery(profileId, meta.id));
  const device = useQuery(deviceSettingsQuery).data;
  const browsing = useLoadedAddons(profileId);
  const { map, pending: mapPending } = useEpisodeMap(
    browsing.addons,
    browsing.loading,
    meta.type,
    meta.id,
    next.id,
  );
  const aliases = useTmdbAliases(tmdbRef(meta.type, meta.id, meta));
  const ctx = titleContext(meta.type, next.id, meta, meta.name, { map, aliases });
  const { view } = useRankedStreams(
    sources,
    ctx,
    rankingPrefs(settings, device, remembered(chosen.data)),
  );
  const answered =
    !loading &&
    !chosen.isPending &&
    !mapPending &&
    sources.every((source) => source.status !== "pending");

  // Up to 3 ranked candidates once the ranking settles: if #1 fails to
  // resolve (e.g. uncached/expired), try the next linked candidate before
  // dropping the viewer out of fullscreen into the picker.
  const [candidates, setCandidates] = useState<readonly Candidate[]>();
  useEffect(() => {
    if (!answered || candidates !== undefined) return undefined;
    const timer = setTimeout(() => {
      if (!view.top) {
        setCandidates([]);
        return;
      }
      const list: Candidate[] = [view.top];
      for (const group of view.groups) {
        if (group.tier === "Low quality" || group.tier === "Likely fake") continue;
        for (const item of group.items) {
          if (list.length >= 3) break;
          if (item.key === view.top.key) continue;
          if (item.parsed.cached === true || item.stream.url) list.push(item);
        }
        if (list.length >= 3) break;
      }
      setCandidates(list);
    }, settleAfter);
    return () => clearTimeout(timer);
  }, [answered, view, candidates]);

  const [outcome, setOutcome] = useState<{
    candidate?: Candidate;
    resolved?: Resolved;
    failed?: boolean;
  }>();
  useEffect(() => {
    if (!candidates || candidates.length === 0) return undefined;
    const controller = new AbortController();
    void (async () => {
      for (const candidate of candidates) {
        const hasLink = attempts(candidate).some(({ stream }) => stream.url);
        const hasTorrent = attempts(candidate).some(({ stream }) => !stream.url && stream.infoHash);
        if (!hasLink) {
          setOutcome({ candidate });
          return;
        }
        try {
          // oxlint-disable-next-line no-await-in-loop
          const resolved = await resolvePick(candidate, {
            refresh: async (source) =>
              (
                await client.fetchQuery({
                  ...streamsQuery(source, meta.type, next.id),
                  staleTime: 0,
                })
              ).streams,
            // Copies without a link wait, as the pick would.
            openTorrent: () => Promise.reject(new Error("later")),
            signal: controller.signal,
          });
          setOutcome({ candidate, resolved });
          return;
        } catch {
          if (controller.signal.aborted) return;
          if (hasTorrent) {
            setOutcome({ candidate });
            return;
          }
        }
      }
      if (!controller.signal.aborted) setOutcome({ failed: true });
    })();
    return () => controller.abort();
  }, [candidates, client, meta.type, next.id]);

  if (local.data) return { status: "downloaded", playable: local.data };
  if (local.isPending) return { status: "finding" };
  if (!asking) return { status: "none" };
  if (candidates?.length === 0 || outcome?.failed) return { status: "none" };
  if (!candidates || !outcome?.candidate) return { status: "finding" };
  return {
    status: "ready",
    candidate: outcome.candidate,
    ...(outcome.resolved && { resolved: outcome.resolved }),
    names: new Map(addons.map((addon) => [addon.url, addon.manifest.name])),
  };
}
