import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import { downloadsQuery, playableQuery, statusOf, type Download } from "@/lib/downloads";
import { useLoadedAddons } from "@/lib/home";
import { t } from "@/lib/i18n";
import { skipSegments, useOnlineSegments, type Segment } from "@/lib/markers";
import { countdownFrom, nextEpisode } from "@/lib/next-episode";
import type { PlayerState, Watching } from "@/lib/player";
import { profileKnown } from "@/lib/profile";
import { useConnection } from "@/lib/sync";
import {
  cachedTitleMeta,
  episodes as episodesOf,
  isSeriesType,
  titleMetaQuery,
  type Episode,
} from "@/lib/title";
import { Connection } from "@bindings/syncer";

// The series playing and the episode after this one (#65): when its card
// counts down, and whether "Play now" or the end asked for it.
export function useNextUp({
  profileId,
  watching,
  downloaded,
  savedSegments,
  state,
  failed,
}: {
  profileId: number;
  watching: Watching | undefined;
  downloaded: boolean;
  // A downloaded file's own skip times (ADR-0064).
  savedSegments: Segment[] | null | undefined;
  state: PlayerState;
  failed: boolean;
}) {
  const queryClient = useQueryClient();
  // The series' details, as its page asked for them, for the next episode.
  const browsing = useLoadedAddons(profileId);
  const series = watching && isSeriesType(watching.contentType) ? watching : undefined;
  const meta = useQuery({
    ...titleMetaQuery(browsing.addons, series?.contentType ?? "", series?.contentId ?? ""),
    enabled: series !== undefined && !browsing.loading,
    ...(series &&
      cachedTitleMeta(queryClient, browsing.addons, series.contentType, series.contentId)),
  }).data?.meta;
  const afterThis =
    meta && series ? nextEpisode(meta, series.videoId, undefined, series) : undefined;
  // Offline, only a downloaded next episode is offered: with none there is
  // no card or countdown, and the file just ends. If cached addon metadata
  // expired offline, synthesize the next episode from Downloads.List so
  // downloaded seasons still auto-advance.
  const offline = useConnection() === Connection.Offline;
  const offlineDownloads = useQuery({
    ...downloadsQuery(profileId),
    enabled: offline && series !== undefined && !meta && profileKnown(profileId),
  }).data;
  const fallbackNext =
    !meta && series && offlineDownloads
      ? nextDownloadedEpisode(offlineDownloads, series)
      : undefined;
  const candidateNext = afterThis ?? fallbackNext;
  const afterThisSaved = useQuery({
    ...playableQuery(profileId, candidateNext?.id ?? ""),
    enabled: offline && candidateNext !== undefined && profileKnown(profileId),
  });
  const next = offline && !afterThisSaved.data ? undefined : candidateNext;
  const [cancelled, setCancelled] = useState(false);
  // A downloaded file's skip times are saved with it: IntroDB isn't asked.
  const onlineSegments = useOnlineSegments(
    watching,
    downloaded ? (savedSegments ?? []) : undefined,
  );
  const segments = skipSegments(state.chapters ?? [], onlineSegments, state.duration);
  const from = countdownFrom(
    state.duration,
    segments.find((segment) => segment.kind === "credits")?.start,
  );
  const counting =
    next !== undefined && from !== undefined && state.position >= from && !cancelled && !failed;
  // Play now, or the end: the card hands over what it found.
  const [starting, setStarting] = useState(false);
  const startNext = () => setStarting(true);
  const episodeList = meta && series ? episodesOf(meta) : [];

  return {
    series,
    meta,
    next,
    segments,
    from,
    counting,
    setCancelled,
    starting,
    startNext,
    episodeList,
  };
}

export type NextUp = ReturnType<typeof useNextUp>;

// Synthesizes the next episode of a series from finished local downloads when
// cached addon metadata is unavailable offline.
function nextDownloadedEpisode(
  downloads: readonly Download[],
  current: {
    contentId: string;
    season?: number | null | undefined;
    episode?: number | null | undefined;
  },
): Episode | undefined {
  if (current.season == null || current.episode == null) return undefined;
  const curSeason = current.season;
  const curEpisode = current.episode;
  const match = downloads
    .filter(
      (entry) =>
        entry.contentId === current.contentId &&
        statusOf(entry) === "done" &&
        entry.season > 0 &&
        (entry.season > curSeason || (entry.season === curSeason && entry.episode > curEpisode)),
    )
    .toSorted((a, b) => a.season - b.season || a.episode - b.episode)[0];
  if (!match) return undefined;
  return {
    id: match.videoId,
    title: match.episodeName || t("Episode {number}", { number: match.episode }),
    season: match.season,
    episode: match.episode,
  };
}
