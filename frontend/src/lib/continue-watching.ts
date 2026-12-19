import { queryOptions, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Progress, WatchedItem } from "@bindings/store";
import { Service as Store } from "@bindings/store";
import type { LoadedAddon, Meta } from "@/lib/addon-protocol";
import { continueWatchingQuery, episodeLabel, timeLeft } from "@/lib/library";
import { allWatchedQuery } from "@/lib/surprise";
import { cachedTitleMeta, episodes, isSeriesType, mainEpisodes, titleMetaQuery } from "@/lib/title";

// Unified Continue Watching: combines mid-episode/mid-film progress ("resume")
// with the next aired episode of series you've started watching ("up-next").
//
// When a user finishes an episode (90 %), the progress row clears and a watched
// mark is saved. Keeping the series in Continue Watching with its next aired
// episode matches how people actually watch TV—most sessions end between
// episodes, not in the middle of one.

export type ContinueWatchingEntry = Progress & {
  kind: "resume" | "up-next";
  // Timestamp used for row ordering: lastWatched for in-progress titles, or
  // max(lastWatched, nextEpisodeAirTime) when a newly aired episode brings a
  // caught-up show back to the front.
  sortAt: number;
  // True when an "up-next" episode aired after the user finished the previous
  // episode (a caught-up show with a new episode out).
  newlyAired?: boolean | undefined;
  episodeTitle?: string | undefined;
};

// How many recently watched series to inspect for an "up-next" episode. Caps
// metadata fan-out for profiles with large watch histories while covering any
// active Continue Watching row.
export const maxUpNextCandidates = 24;

// Content IDs the profile explicitly removed from Continue Watching, mapped to
// the dismissal timestamp in ms. Stored locally on this device.
export const continueDismissedQuery = (profileId: number) =>
  queryOptions({
    queryKey: ["continue-dismissed", profileId],
    queryFn: async () => (await Store.ContinueDismissed?.(profileId)) ?? {},
  });

// Finished (≥ 90 %) progress entries from the local store, most recent first.
// Keeps rewatch recency accurate without mutating synced watched marks.
export const finishedProgressQuery = (profileId: number) =>
  queryOptions({
    queryKey: ["finished-progress", profileId],
    queryFn: async () => (await Store.FinishedProgress?.(profileId)) ?? [],
  });

export type WatchedSeriesCandidate = {
  contentId: string;
  contentType: string;
  marks: WatchedItem[];
  latestWatched: WatchedItem;
};

const byWatchedOrder = (a: WatchedItem, b: WatchedItem) =>
  b.watchedAt - a.watchedAt ||
  (b.season ?? -1) - (a.season ?? -1) ||
  (b.episode ?? -1) - (a.episode ?? -1);

// Selects watched series that may have an "up-next" episode to show:
// - Skips movies and title-only marks without episode history.
// - Merges finished (≥ 90 %) progress timestamps so rewatches advance smoothly.
// - Skips series that already have a newer or equal in-progress entry.
// - Skips series the user explicitly dismissed after their latest watch.
export function watchedSeriesCandidates(
  watched: readonly WatchedItem[],
  inProgress: readonly Progress[],
  dismissed: Readonly<Record<string, number | undefined>> = {},
  finishedProgress: readonly Progress[] = [],
): WatchedSeriesCandidate[] {
  const progressById = new Map(inProgress.map((entry) => [entry.contentId, entry]));
  const grouped = new Map<string, Map<string, WatchedItem>>();
  const addMark = (item: WatchedItem) => {
    if (!isSeriesType(item.contentType) || item.season == null || item.episode == null) return;
    let byEp = grouped.get(item.contentId);
    if (!byEp) {
      byEp = new Map();
      grouped.set(item.contentId, byEp);
    }
    const key = epKey(item.season, item.episode);
    const existing = byEp.get(key);
    if (!existing || item.watchedAt > existing.watchedAt) byEp.set(key, item);
  };
  for (const item of watched) addMark(item);
  for (const entry of finishedProgress) {
    if (!isSeriesType(entry.contentType) || entry.season == null || entry.episode == null) continue;
    addMark({
      contentId: entry.contentId,
      contentType: entry.contentType,
      season: entry.season,
      episode: entry.episode,
      watchedAt: entry.lastWatched,
    });
  }

  const candidates: WatchedSeriesCandidate[] = [];
  for (const [contentId, byEp] of grouped) {
    const sorted = [...byEp.values()].toSorted(byWatchedOrder);
    const latestWatched = sorted[0];
    if (!latestWatched) continue;

    const active = progressById.get(contentId);
    if (active && active.lastWatched >= latestWatched.watchedAt) continue;

    const dismissedAt = dismissed[contentId] ?? 0;
    if (dismissedAt > 0 && latestWatched.watchedAt <= dismissedAt) continue;

    candidates.push({
      contentId,
      contentType: latestWatched.contentType,
      marks: sorted,
      latestWatched,
    });
  }

  return candidates
    .toSorted((a, b) => b.latestWatched.watchedAt - a.latestWatched.watchedAt)
    .slice(0, maxUpNextCandidates);
}

const epKey = (season: number, episode: number) => `${season}:${episode}`;

// Resolves a watched series' next aired episode outside Specials (Season 0).
//
// - Normal watching / bingeing: queues the episode right after the most
//   recently watched one, if it has aired.
// - Caught up: returns undefined once the latest aired episode is watched;
//   when a new episode airs later, it naturally becomes available again and
//   sorts to the front by its air date (`newlyAired: true`).
// - Rewatches: if the user just rewatched an earlier episode of an already-
//   watched series (`latestWatched.watchedAt > nextWatchedAt`), queues the
//   episode after it so the rewatch flows smoothly.
export function upNextEntry(
  candidate: WatchedSeriesCandidate,
  meta: Meta,
  now = Date.now(),
): ContinueWatchingEntry | undefined {
  const main = mainEpisodes(episodes(meta), now);
  if (main.length === 0) return undefined;

  const watchedAtByEp = new Map<string, number>();
  for (const mark of candidate.marks) {
    if (mark.season == null || mark.episode == null) continue;
    const key = epKey(mark.season, mark.episode);
    const prev = watchedAtByEp.get(key);
    if (prev === undefined || mark.watchedAt > prev) watchedAtByEp.set(key, mark.watchedAt);
  }

  let anchorIndex = main.findIndex(
    (ep) =>
      ep.season === candidate.latestWatched.season &&
      ep.episode === candidate.latestWatched.episode,
  );
  if (anchorIndex < 0) {
    anchorIndex = main.findLastIndex((ep) => watchedAtByEp.has(epKey(ep.season, ep.episode)));
  }
  if (anchorIndex < 0) return undefined;

  let next = main[anchorIndex + 1];
  if (!next) return undefined;

  const nextWatchedAt = watchedAtByEp.get(epKey(next.season, next.episode));
  if (nextWatchedAt !== undefined && candidate.latestWatched.watchedAt <= nextWatchedAt) {
    // The immediate next episode was watched at or after the anchor (e.g. out-
    // of-order mark): look for the first unwatched aired episode after it.
    next = main
      .slice(anchorIndex + 1)
      .find((ep) => !watchedAtByEp.has(epKey(ep.season, ep.episode)));
    if (!next) return undefined;
  }

  const airs = next.released === undefined ? Number.NaN : Date.parse(next.released);
  const newlyAired = !Number.isNaN(airs) && airs <= now && airs > candidate.latestWatched.watchedAt;
  const sortAt = newlyAired ? airs : candidate.latestWatched.watchedAt;

  return {
    kind: "up-next",
    key: `${candidate.contentId}_s${next.season}e${next.episode}`,
    contentId: candidate.contentId,
    contentType: candidate.contentType,
    videoId: next.id,
    season: next.season,
    episode: next.episode,
    position: 0,
    duration: 0,
    lastWatched: candidate.latestWatched.watchedAt,
    sortAt,
    newlyAired,
    episodeTitle: next.title || undefined,
  };
}

// Combines in-progress entries and up-next entries into one list, newest
// activity first, deduplicated by contentId and respecting local dismissals.
export function mergeContinueWatching(
  inProgress: readonly Progress[],
  upNext: readonly ContinueWatchingEntry[],
  dismissed: Readonly<Record<string, number | undefined>> = {},
): ContinueWatchingEntry[] {
  const upNextById = new Map(upNext.map((entry) => [entry.contentId, entry]));
  const combined: ContinueWatchingEntry[] = [];
  const seen = new Set<string>();

  for (const entry of inProgress) {
    const dismissedAt = dismissed[entry.contentId] ?? 0;
    if (dismissedAt > 0 && entry.lastWatched <= dismissedAt) continue;
    // If a newer watched episode superseded an older unfinished progress row,
    // let the up-next entry represent the series.
    const next = upNextById.get(entry.contentId);
    if (next && next.lastWatched > entry.lastWatched) continue;
    seen.add(entry.contentId);
    combined.push({
      ...entry,
      kind: "resume",
      sortAt: entry.lastWatched,
    });
  }

  for (const entry of upNext) {
    if (seen.has(entry.contentId)) continue;
    seen.add(entry.contentId);
    combined.push(entry);
  }

  return combined.toSorted((a, b) => b.sortAt - a.sortAt || b.lastWatched - a.lastWatched);
}

// Secondary line for a Continue Watching card or Quick Action:
// "24 min left" while resuming, "New episode" for a newly aired episode on a
// caught-up show, or "Next episode" otherwise.
export function continueWatchingMeta(entry: ContinueWatchingEntry): string | undefined {
  if (entry.kind === "resume") return timeLeft(entry);
  return entry.newlyAired ? "New episode" : "Next episode";
}

// Action label for a Continue Watching hero button.
export function continueWatchingActionLabel(entry: ContinueWatchingEntry): string {
  if (entry.kind === "resume") return "Resume";
  const label = episodeLabel(entry);
  return label ? `Play ${label}` : "Play";
}

// Unified Continue Watching hook for Home, Library, and Quick Actions.
// Reads in-progress entries immediately from the local store and enriches with
// "up-next" entries for watched series whose metadata is cached or loaded.
export function useContinueWatching(
  profileId: number,
  addons: readonly LoadedAddon[],
  addonsLoading = false,
  options?: { maxCandidates?: number; enabled?: boolean },
) {
  const enabled = options?.enabled ?? true;
  const client = useQueryClient();
  const progress = useQuery({ ...continueWatchingQuery(profileId), enabled });
  const watched = useQuery({ ...allWatchedQuery(profileId), enabled });
  const finished = useQuery({ ...finishedProgressQuery(profileId), enabled });
  const dismissed = useQuery({ ...continueDismissedQuery(profileId), enabled });

  const allCandidates = enabled
    ? watchedSeriesCandidates(
        watched.data ?? [],
        progress.data ?? [],
        dismissed.data ?? {},
        finished.data ?? [],
      )
    : [];
  const candidates =
    options?.maxCandidates !== undefined
      ? allCandidates.slice(0, options.maxCandidates)
      : allCandidates;

  const details = useQueries({
    queries: candidates.map((candidate) => ({
      ...titleMetaQuery(addons, candidate.contentType, candidate.contentId),
      enabled: enabled && !addonsLoading && addons.length > 0,
      ...cachedTitleMeta(client, addons, candidate.contentType, candidate.contentId),
    })),
  });

  const metaById = new Map<string, Meta>();
  const upNext: ContinueWatchingEntry[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const meta = details[index]?.data?.meta;
    if (!meta) continue;
    metaById.set(candidate.contentId, meta);
    const entry = upNextEntry(candidate, meta);
    if (entry) upNext.push(entry);
  }

  const entries = mergeContinueWatching(progress.data ?? [], upNext, dismissed.data ?? {});

  return {
    entries,
    metaById,
    isPending: progress.isPending,
    isError: progress.isError,
    ready: progress.data !== undefined,
  };
}
