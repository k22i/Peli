import { queryOptions, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";

import type { Progress, WatchedItem } from "@bindings/store";
import { Service as Store } from "@bindings/store";
import type { LoadedAddon, Meta } from "@/lib/addon-protocol";
import { t } from "@/lib/i18n";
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

const isStandardTitleId = (id: string) => /^(?:tt\d+|(?:tmdb|tvdb):\d+)$/i.test(id);
const isImdbId = (id: string) => /^tt\d+$/i.test(id);

function normalizeTitleId(id: string): string {
  return isStandardTitleId(id) ? id.toLowerCase() : id;
}

function imdbIdOf(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const match = /^(tt\d+)(?::|$)/i.exec(value.trim());
  return match?.[1]?.toLowerCase();
}

function prefixedId(prefix: "tmdb" | "tvdb", value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value) && value > 0) {
    return `${prefix}:${value}`;
  }
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) return `${prefix}:${trimmed}`;
  const match = new RegExp(`^(${prefix}:\\d+)(?::|$)`, "i").exec(trimmed);
  return match?.[1]?.toLowerCase();
}

function videoTitleId(videoId: string | undefined): string | undefined {
  if (!videoId) return undefined;
  return imdbIdOf(videoId) ?? prefixedId("tmdb", videoId) ?? prefixedId("tvdb", videoId);
}

function metaTitleIds(contentId: string, meta: Meta): string[] {
  if (!isStandardTitleId(contentId)) return [];
  const ids: string[] = [normalizeTitleId(contentId)];
  const add = (value: string | undefined) => {
    if (value) ids.push(normalizeTitleId(value));
  };
  if (isStandardTitleId(meta.id)) add(meta.id);
  add(imdbIdOf(meta["imdb_id"]));
  add(prefixedId("tmdb", meta["moviedb_id"]));
  add(prefixedId("tvdb", meta["tvdb_id"]));
  if (meta.videos) {
    for (const video of meta.videos) {
      const fromVideo = videoTitleId(video.id);
      if (fromVideo) {
        add(fromVideo);
        break;
      }
    }
  }
  return ids;
}

// Disjoint-set equivalence map for standard catalog title IDs (IMDb, TMDB,
// TVDB). Anime namespaces (kitsu:, anilist:) are never cross-bridged because
// their season/episode numbering can differ from IMDb's.
class TitleAliases {
  private readonly parent = new Map<string, string>();

  private find(id: string): string {
    const p = this.parent.get(id);
    if (!p || p === id) return id;
    const root = this.find(p);
    this.parent.set(id, root);
    return root;
  }

  link(ids: readonly (string | undefined)[]): void {
    const standard: string[] = [];
    for (const raw of ids) {
      if (raw && isStandardTitleId(raw)) standard.push(normalizeTitleId(raw));
    }
    if (standard.length < 2) return;
    let root = this.find(standard[0]!);
    if (!this.parent.has(root)) this.parent.set(root, root);
    for (let i = 1; i < standard.length; i++) {
      const next = this.find(standard[i]!);
      if (!this.parent.has(next)) this.parent.set(next, next);
      if (root === next) continue;
      // Prefer IMDb IDs as the canonical root, else lexicographical order.
      const keepRoot = isImdbId(root) !== isImdbId(next) ? isImdbId(root) : root < next;
      if (keepRoot) {
        this.parent.set(next, root);
      } else {
        this.parent.set(root, next);
        root = next;
      }
    }
  }

  canonical(id: string): string {
    if (!isStandardTitleId(id)) return id;
    return this.find(normalizeTitleId(id));
  }

  // All known IDs in the same equivalence group as id (including id itself).
  groupIds(id: string): string[] {
    if (!isStandardTitleId(id)) return [id];
    const target = this.canonical(id);
    const members = new Set<string>([id, target]);
    for (const key of this.parent.keys()) {
      if (this.find(key) === target) members.add(key);
    }
    return [...members];
  }
}

function buildTitleAliases(sources: {
  inProgress?: readonly Progress[];
  finishedProgress?: readonly Progress[];
  upNext?: readonly ContinueWatchingEntry[];
  metaById?: ReadonlyMap<string, Meta> | undefined;
}): TitleAliases {
  const aliases = new TitleAliases();
  const linkProgress = (list: readonly Progress[] | undefined) => {
    if (!list) return;
    for (const entry of list) {
      if (isStandardTitleId(entry.contentId)) {
        aliases.link([entry.contentId, videoTitleId(entry.videoId)]);
      }
    }
  };
  linkProgress(sources.inProgress);
  linkProgress(sources.finishedProgress);
  linkProgress(sources.upNext);
  if (sources.metaById) {
    for (const [contentId, meta] of sources.metaById) {
      aliases.link(metaTitleIds(contentId, meta));
    }
  }
  return aliases;
}

function dismissedMapByGroup(
  dismissed: Readonly<Record<string, number | undefined>>,
  aliases: TitleAliases,
): Map<string, number> {
  const byGroup = new Map<string, number>();
  for (const [id, at] of Object.entries(dismissed)) {
    if (at === undefined || at <= 0) continue;
    const group = aliases.canonical(id);
    const prev = byGroup.get(group) ?? 0;
    if (at > prev) byGroup.set(group, at);
  }
  return byGroup;
}

function preferredUpNext(
  a: ContinueWatchingEntry,
  b: ContinueWatchingEntry,
): ContinueWatchingEntry {
  const sameEpisode = a.season === b.season && a.episode === b.episode;
  if (sameEpisode) {
    const pick =
      isImdbId(a.contentId) !== isImdbId(b.contentId)
        ? isImdbId(a.contentId)
          ? a
          : b
        : a.lastWatched >= b.lastWatched
          ? a
          : b;
    return {
      ...pick,
      lastWatched: Math.max(a.lastWatched, b.lastWatched),
      sortAt: Math.max(a.sortAt, b.sortAt),
      newlyAired: Boolean(a.newlyAired || b.newlyAired),
    };
  }
  if (b.lastWatched !== a.lastWatched) return b.lastWatched > a.lastWatched ? b : a;
  if (b.sortAt !== a.sortAt) return b.sortAt > a.sortAt ? b : a;
  if ((b.season ?? -1) !== (a.season ?? -1)) return (b.season ?? -1) > (a.season ?? -1) ? b : a;
  if ((b.episode ?? -1) !== (a.episode ?? -1)) {
    return (b.episode ?? -1) > (a.episode ?? -1) ? b : a;
  }
  return isImdbId(b.contentId) && !isImdbId(a.contentId) ? b : a;
}

// Selects watched series that may have an "up-next" episode to show:
// - Skips movies and title-only marks without episode history.
// - Merges finished (≥ 90 %) progress timestamps so rewatches advance smoothly.
// - Merges equivalent standard catalog IDs (e.g. tmdb: and tt… for the same show).
// - Skips series that already have a newer or equal in-progress entry.
// - Skips series the user explicitly dismissed after their latest watch.
export function watchedSeriesCandidates(
  watched: readonly WatchedItem[],
  inProgress: readonly Progress[],
  dismissed: Readonly<Record<string, number | undefined>> = {},
  finishedProgress: readonly Progress[] = [],
  metaById?: ReadonlyMap<string, Meta>,
): WatchedSeriesCandidate[] {
  const aliases = buildTitleAliases({ inProgress, finishedProgress, metaById });
  const progressByGroup = new Map<string, Progress>();
  for (const entry of inProgress) {
    const group = aliases.canonical(entry.contentId);
    const prev = progressByGroup.get(group);
    if (!prev || entry.lastWatched > prev.lastWatched) progressByGroup.set(group, entry);
  }
  const dismissedByGroup = dismissedMapByGroup(dismissed, aliases);

  const grouped = new Map<string, { contentId: string; byEp: Map<string, WatchedItem> }>();
  const addMark = (item: WatchedItem) => {
    if (!isSeriesType(item.contentType) || item.season == null || item.episode == null) return;
    const group = aliases.canonical(item.contentId);
    let bucket = grouped.get(group);
    if (!bucket) {
      bucket = { contentId: item.contentId, byEp: new Map() };
      grouped.set(group, bucket);
    } else if (isImdbId(item.contentId) && !isImdbId(bucket.contentId)) {
      bucket.contentId = item.contentId;
    }
    const key = epKey(item.season, item.episode);
    const existing = bucket.byEp.get(key);
    if (!existing || item.watchedAt > existing.watchedAt) bucket.byEp.set(key, item);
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
  for (const [group, { contentId, byEp }] of grouped) {
    const sorted = [...byEp.values()].toSorted(byWatchedOrder);
    const latestWatched = sorted[0];
    if (!latestWatched) continue;

    const active = progressByGroup.get(group);
    if (active && active.lastWatched >= latestWatched.watchedAt) continue;

    const dismissedAt = dismissedByGroup.get(group) ?? 0;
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
// activity first, deduplicated across equivalent standard catalog IDs and
// respecting local dismissals.
export function mergeContinueWatching(
  inProgress: readonly Progress[],
  upNext: readonly ContinueWatchingEntry[],
  dismissed: Readonly<Record<string, number | undefined>> = {},
  metaById?: ReadonlyMap<string, Meta>,
): ContinueWatchingEntry[] {
  const aliases = buildTitleAliases({ inProgress, upNext, metaById });
  const dismissedByGroup = dismissedMapByGroup(dismissed, aliases);
  const upNextByGroup = new Map<string, ContinueWatchingEntry>();
  for (const entry of upNext) {
    const group = aliases.canonical(entry.contentId);
    const prev = upNextByGroup.get(group);
    upNextByGroup.set(group, prev ? preferredUpNext(prev, entry) : entry);
  }

  const combined: ContinueWatchingEntry[] = [];
  const seen = new Set<string>();

  const sortedProgress = inProgress.toSorted((a, b) => b.lastWatched - a.lastWatched);
  for (const entry of sortedProgress) {
    const group = aliases.canonical(entry.contentId);
    if (seen.has(group)) continue;
    const dismissedAt = dismissedByGroup.get(group) ?? 0;
    if (dismissedAt > 0 && entry.lastWatched <= dismissedAt) continue;
    // If a newer watched episode superseded an older unfinished progress row,
    // let the up-next entry represent the series.
    const next = upNextByGroup.get(group);
    if (next && next.lastWatched > entry.lastWatched) continue;
    seen.add(group);
    combined.push({
      ...entry,
      kind: "resume",
      sortAt: entry.lastWatched,
    });
  }

  for (const [group, entry] of upNextByGroup) {
    if (seen.has(group)) continue;
    const dismissedAt = dismissedByGroup.get(group) ?? 0;
    if (dismissedAt > 0 && entry.lastWatched <= dismissedAt) continue;
    seen.add(group);
    combined.push(entry);
  }

  return combined.toSorted((a, b) => b.sortAt - a.sortAt || b.lastWatched - a.lastWatched);
}

// Secondary line for a Continue Watching card or Quick Action:
// "24 min left" while resuming, "New episode" for a newly aired episode on a
// caught-up show, or "Next episode" otherwise.
export function continueWatchingMeta(entry: ContinueWatchingEntry): string | undefined {
  if (entry.kind === "resume") return timeLeft(entry);
  return entry.newlyAired ? t("New episode") : t("Next episode");
}

// Action label for a Continue Watching hero button.
export function continueWatchingActionLabel(entry: ContinueWatchingEntry): string {
  if (entry.kind === "resume") return t("Resume");
  const label = episodeLabel(entry);
  return label ? t("Play {episode}", { episode: label }) : t("Play");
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

  const cachedMetas = new Map<string, Meta>();
  if (enabled && addons.length > 0) {
    for (const entry of progress.data ?? []) {
      const cached = cachedTitleMeta(client, addons, entry.contentType, entry.contentId).initialData
        ?.meta;
      if (cached) cachedMetas.set(entry.contentId, cached);
    }
  }

  const allCandidates = enabled
    ? watchedSeriesCandidates(
        watched.data ?? [],
        progress.data ?? [],
        dismissed.data ?? {},
        finished.data ?? [],
        cachedMetas,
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

  const metaById = new Map<string, Meta>(cachedMetas);
  const upNext: ContinueWatchingEntry[] = [];
  for (const [index, candidate] of candidates.entries()) {
    const meta = details[index]?.data?.meta;
    if (!meta) continue;
    metaById.set(candidate.contentId, meta);
    const entry = upNextEntry(candidate, meta);
    if (entry) upNext.push(entry);
  }

  const entries = mergeContinueWatching(
    progress.data ?? [],
    upNext,
    dismissed.data ?? {},
    metaById,
  );
  const aliases = buildTitleAliases({
    inProgress: progress.data ?? [],
    finishedProgress: finished.data ?? [],
    upNext,
    metaById,
  });
  const watchingIds = new Set<string>();
  for (const entry of entries) {
    for (const id of aliases.groupIds(entry.contentId)) watchingIds.add(id);
  }

  return {
    entries,
    metaById,
    watchingIds,
    isPending: progress.isPending,
    isError: progress.isError,
    ready: progress.data !== undefined,
  };
}
