import { queryOptions, useQuery } from "@tanstack/react-query";

import { Service as SkipTimes, type Segment, type Title } from "@bindings/markers";
import type { Chapter, Watching } from "@bindings/playback";
import { t } from "@/lib/i18n";
import { deviceSettingsQuery } from "@/lib/settings";

// Skip intro and credits (#69, F24): where a file's intro, recap and credits
// are, from its own chapters when their names say so, or else from IntroDB by
// the title's IMDb id, or AniSkip for anime (internal/markers, Go). Chapters
// belong to the file; those databases' times are the community's, for one release of the title,
// so they're kept inside the file's length. While playback is in one, the
// player offers to skip it, and skips intros and recaps by itself when the
// profile says so. Times are in seconds.

export type { Segment };
export type SegmentKind = "intro" | "recap" | "credits";

// Chapter names, lowercased, with punctuation and a trailing number gone
// ("OP", "Opening 2", "Main Titles", "End Credits"). Whole names only: a
// chapter called "Opening Night" or "Credit Check" is part of the story.
const chapterKinds: [SegmentKind, RegExp][] = [
  [
    "intro",
    /^(intro|introduction|opening( credits| theme| song)?|op|title sequence|main titles?|theme song)$/,
  ],
  ["recap", /^(recap|previously( on.*)?)$/],
  ["credits", /^((end(ing)?|closing) (credits|titles|theme|song)|credits|ending|ed|outro)$/],
];

export function chapterKind(title: string): SegmentKind | undefined {
  const name = title
    .toLowerCase()
    .replaceAll(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s*\d+$/, "")
    .replaceAll(/\s+/g, " ")
    .trim();
  return chapterKinds.find(([, pattern]) => pattern.test(name))?.[0];
}

// The segments a file's chapters name: each from its start to the next
// chapter's, or the end of the file.
export function chapterSegments(chapters: readonly Chapter[], duration: number): Segment[] {
  const segments: Segment[] = [];
  chapters.forEach((chapter, index) => {
    const kind = chapterKind(chapter.title);
    const end = chapters[index + 1]?.time ?? duration;
    if (kind && end > chapter.time) segments.push({ kind, start: chapter.time, end });
  });
  return segments;
}

// Shorter than this isn't worth a button.
const shortest = 3;

// What there is to skip in a file of duration, in order: its chapters'
// segments, or IntroDB's when its chapters name none. IntroDB's past the end
// of the file are for another cut, and end with the file at most. Nothing
// until the length is known.
export function skipSegments(
  chapters: readonly Chapter[],
  online: readonly Segment[],
  duration: number,
): Segment[] {
  if (!(duration > 0)) return [];
  const own = chapterSegments(chapters, duration);
  const chosen = own.length > 0 ? own : online;
  // An intro or recap after the credits start is a mistake (IntroDB has
  // one for a film).
  const credits = Math.min(
    ...chosen.filter((segment) => segment.kind === "credits").map((segment) => segment.start),
  );
  return chosen
    .map(({ kind, start, end }) => ({ kind, start, end: Math.min(end, duration) }))
    .filter(
      (segment) =>
        segment.start >= 0 &&
        segment.end - segment.start >= shortest &&
        (segment.kind === "credits" || segment.start < credits),
    )
    .toSorted((a, b) => a.start - b.start);
}

// The segment position is in, if any: none in its last second, as a skip
// would land about there.
export function segmentAt(segments: readonly Segment[], position: number): Segment | undefined {
  return segments.find((segment) => position >= segment.start && position < segment.end - 1);
}

// What the seek bar calls each kind.
export const segmentNames: Record<string, string> = {
  intro: t("Intro"),
  recap: t("Recap"),
  credits: t("Credits"),
};

export const skipLabels: Record<string, string> = {
  intro: t("Skip intro"),
  recap: t("Skip recap"),
  credits: t("Skip credits"),
};

// What a film or episode is looked up by: an IMDb id, and an episode's season
// and number; or an anime entry's Kitsu (or AniList) id, whose episodes have
// no season. Catalogs may name a title otherwise (TMDB addons say
// "tmdb:1396"), while its stream requests still use the IMDb id, so an
// episode's video id ("tt0903747:2:3", "kitsu:7442:3") goes first. None for
// ids neither database knows.
export function skipTitle(watching: Watching | undefined): Title | undefined {
  if (!watching) return undefined;
  const imdb = /^tt\d+$/;
  if (watching.contentType === "movie") {
    const ids = [watching.contentId, watching.videoId];
    const id = ids.find((each) => imdb.test(each));
    if (id) return { imdbId: id, season: 0, episode: 0 };
    return ids.map((each) => animeTitle(each)).find((each) => each !== undefined);
  }
  const video = /^(tt\d+):(\d+):(\d+)$/.exec(watching.videoId);
  if (video) return { imdbId: video[1]!, season: Number(video[2]), episode: Number(video[3]) };
  const anime = animeTitle(watching.videoId);
  // A series' video id ends in the episode; "kitsu:7442" alone names none.
  if (anime?.episode) return anime;
  const { season, episode } = watching;
  if (!imdb.test(watching.contentId) || typeof season !== "number" || typeof episode !== "number")
    return undefined;
  return { imdbId: watching.contentId, season, episode };
}

function animeTitle(id: string): Title | undefined {
  const match = /^(kitsu|anilist):(\d+)(?::(\d+))?$/.exec(id);
  if (!match) return undefined;
  const entry = Number(match[2]);
  return {
    imdbId: "",
    season: 0,
    episode: Number(match[3] ?? 0),
    ...(match[1] === "kitsu" ? { kitsuId: entry } : { anilistId: entry }),
  };
}

export const skipTimesQuery = (title: Title) =>
  queryOptions({
    queryKey: [
      "skip-times",
      title.imdbId,
      title.season,
      title.episode,
      title.kitsuId ?? 0,
      title.anilistId ?? 0,
    ],
    queryFn: async () => (await SkipTimes.Segments(title)) ?? [],
    staleTime: 24 * 60 * 60 * 1000,
    retry: false,
  });

// The databases' segments for what's playing, while Settings allow asking
// them; none while they answer, or if they can't. A downloaded file passes the
// segments saved with it (ADR-0064, possibly none): they stand in for
// theirs, which aren't asked, so skip buttons work offline.
export function useOnlineSegments(
  watching: Watching | undefined,
  saved?: readonly Segment[],
): Segment[] {
  const title = skipTitle(watching);
  const online = useQuery(deviceSettingsQuery).data?.skipTimesOnline === true;
  const asking = saved === undefined && title !== undefined && online;
  const segments = useQuery({
    ...skipTimesQuery(title ?? { imdbId: "", season: 0, episode: 0 }),
    enabled: asking,
  }).data;
  if (saved !== undefined) return saved.length > 0 ? [...saved] : none;
  return title && asking && segments ? segments : none;
}

const none: Segment[] = [];
