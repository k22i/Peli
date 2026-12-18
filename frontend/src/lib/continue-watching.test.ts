import { describe, expect, it } from "vite-plus/test";

import type { Progress, WatchedItem } from "@bindings/store";
import type { Meta } from "@/lib/addon-protocol";
import {
  continueWatchingActionLabel,
  continueWatchingMeta,
  mergeContinueWatching,
  upNextEntry,
  watchedSeriesCandidates,
} from "@/lib/continue-watching";

const day = 86_400_000;
const now = Date.parse("2026-12-18T12:00:00Z");

const showMeta: Meta = {
  id: "tt1",
  type: "series",
  name: "Severance",
  videos: [
    { id: "tt1:0:1", title: "Special", season: 0, episode: 1, released: "2026-01-01T00:00:00Z" },
    { id: "tt1:1:1", title: "Good News", season: 1, episode: 1, released: "2026-11-01T00:00:00Z" },
    { id: "tt1:1:2", title: "Half Loop", season: 1, episode: 2, released: "2026-11-08T00:00:00Z" },
    { id: "tt1:2:1", title: "Hello, Ms.", season: 2, episode: 1, released: "2026-12-15T00:00:00Z" },
    { id: "tt1:2:2", title: "Future Ep", season: 2, episode: 2, released: "2026-12-25T00:00:00Z" },
  ],
};

const mark = (
  contentId: string,
  season: number,
  episode: number,
  watchedAt: number,
  contentType = "series",
): WatchedItem => ({
  contentId,
  contentType,
  season,
  episode,
  watchedAt,
});

const prog = (contentId: string, lastWatched: number, extra: Partial<Progress> = {}): Progress => ({
  key:
    extra.season != null && extra.episode != null
      ? `${contentId}_s${extra.season}e${extra.episode}`
      : contentId,
  contentId,
  contentType: extra.contentType ?? "series",
  videoId: extra.videoId ?? contentId,
  ...(extra.season !== undefined ? { season: extra.season } : {}),
  ...(extra.episode !== undefined ? { episode: extra.episode } : {}),
  position: extra.position ?? 600_000,
  duration: extra.duration ?? 2_400_000,
  lastWatched,
});

describe("watchedSeriesCandidates", () => {
  it("groups watched series episodes, skips movies and title-only marks", () => {
    const watched: WatchedItem[] = [
      { contentId: "ttmovie", contentType: "movie", watchedAt: 5000 },
      { contentId: "ttwhole", contentType: "series", watchedAt: 5000 },
      mark("tt1", 1, 1, 1000),
      mark("tt1", 1, 2, 2000),
      mark("tt2", 1, 1, 3000),
    ];
    const candidates = watchedSeriesCandidates(watched, [], {});
    expect(candidates.map((c) => c.contentId)).toEqual(["tt2", "tt1"]);
    expect(candidates[1]?.latestWatched.episode).toBe(2);
  });

  it("breaks equal watchedAt ties by highest season and episode (bulk mark)", () => {
    const watched = [mark("tt1", 1, 1, 5000), mark("tt1", 1, 2, 5000), mark("tt1", 2, 1, 5000)];
    const [candidate] = watchedSeriesCandidates(watched, [], {});
    expect(candidate?.latestWatched.season).toBe(2);
    expect(candidate?.latestWatched.episode).toBe(1);
  });

  it("skips series with a newer or equal in-progress entry, but includes ones with a newer watched mark", () => {
    const watched = [mark("tt1", 1, 1, 2000), mark("tt2", 1, 2, 4000)];
    const inProgress = [
      prog("tt1", 2500, { season: 1, episode: 2 }),
      prog("tt2", 3000, { season: 1, episode: 1 }),
    ];
    const candidates = watchedSeriesCandidates(watched, inProgress, {});
    expect(candidates.map((c) => c.contentId)).toEqual(["tt2"]);
  });

  it("respects dismissals until a newer episode is watched", () => {
    const watched = [mark("tt1", 1, 1, 2000), mark("tt2", 1, 1, 5000)];
    const dismissed = { tt1: 3000, tt2: 4000 };
    const candidates = watchedSeriesCandidates(watched, [], dismissed);
    expect(candidates.map((c) => c.contentId)).toEqual(["tt2"]);
  });
});

describe("upNextEntry", () => {
  it("queues the next aired episode across seasons and ignores specials and unaired episodes", () => {
    const [c1] = watchedSeriesCandidates([mark("tt1", 1, 1, now - 2 * day)], []);
    const next1 = upNextEntry(c1!, showMeta, now);
    expect(next1?.videoId).toBe("tt1:1:2");
    expect(next1?.season).toBe(1);
    expect(next1?.episode).toBe(2);
    expect(next1?.kind).toBe("up-next");
    expect(next1?.newlyAired).toBe(false);
    expect(next1?.sortAt).toBe(now - 2 * day);

    // Crosses from S1 E2 into S2 E1
    const [c2] = watchedSeriesCandidates([mark("tt1", 1, 2, now - 2 * day)], []);
    const next2 = upNextEntry(c2!, showMeta, now);
    expect(next2?.videoId).toBe("tt1:2:1");
    expect(next2?.season).toBe(2);
    expect(next2?.episode).toBe(1);
    expect(next2?.newlyAired).toBe(false);

    // S2 E2 is unaired (2026-12-25 > 2026-12-18): user is caught up
    const [c3] = watchedSeriesCandidates([mark("tt1", 2, 1, now - day)], []);
    expect(upNextEntry(c3!, showMeta, now)).toBeUndefined();
  });

  it("pops a caught-up show back to the front with newlyAired when a new episode drops", () => {
    // User finished S1 E2 on Dec 1, before S2 E1 aired on Dec 15.
    const watchedAt = Date.parse("2026-12-01T00:00:00Z");
    const [candidate] = watchedSeriesCandidates([mark("tt1", 1, 2, watchedAt)], []);
    const entry = upNextEntry(candidate!, showMeta, now);
    expect(entry?.videoId).toBe("tt1:2:1");
    expect(entry?.newlyAired).toBe(true);
    expect(entry?.sortAt).toBe(Date.parse("2026-12-15T00:00:00Z"));
    expect(continueWatchingMeta(entry!)).toBe("New episode");
  });

  it("supports rewatches by advancing from the newly rewatched episode", () => {
    // Previously watched S1 E1, S1 E2, S2 E1; just rewatched S1 E1 today.
    const watched = [
      mark("tt1", 1, 1, now - 1000),
      mark("tt1", 1, 2, now - 10 * day),
      mark("tt1", 2, 1, now - 9 * day),
    ];
    const [candidate] = watchedSeriesCandidates(watched, []);
    const entry = upNextEntry(candidate!, showMeta, now);
    expect(entry?.videoId).toBe("tt1:1:2");
    expect(entry?.season).toBe(1);
    expect(entry?.episode).toBe(2);
    expect(continueWatchingMeta(entry!)).toBe("Next episode");
  });

  it("falls back to furthest watched main episode when latest watch was a Season 0 special", () => {
    const watched = [mark("tt1", 1, 1, now - 5 * day), mark("tt1", 0, 1, now - day)];
    const [candidate] = watchedSeriesCandidates(watched, []);
    const entry = upNextEntry(candidate!, showMeta, now);
    expect(entry?.videoId).toBe("tt1:1:2");
  });

  it("advances rewatches when finished progress is newer than the original watched mark", () => {
    // Watched all aired episodes months ago; just rewatched S1 E1 to 95 % in the player.
    const watched = [
      mark("tt1", 1, 1, now - 30 * day),
      mark("tt1", 1, 2, now - 29 * day),
      mark("tt1", 2, 1, now - 28 * day),
    ];
    const finished = [
      prog("tt1", now - 1000, {
        season: 1,
        episode: 1,
        videoId: "tt1:1:1",
        position: 2_300_000,
        duration: 2_400_000,
      }),
    ];
    const [candidate] = watchedSeriesCandidates(watched, [], {}, finished);
    const entry = upNextEntry(candidate!, showMeta, now);
    expect(entry?.videoId).toBe("tt1:1:2");
    expect(entry?.season).toBe(1);
    expect(entry?.episode).toBe(2);
    expect(continueWatchingMeta(entry!)).toBe("Next episode");
  });
});

describe("mergeContinueWatching", () => {
  it("sorts in-progress and up-next entries together by sortAt descending", () => {
    const [candidate] = watchedSeriesCandidates(
      [mark("tt1", 1, 2, Date.parse("2026-12-01T00:00:00Z"))],
      [],
    );
    const upNext = upNextEntry(candidate!, showMeta, now)!; // sortAt = Dec 15
    const olderFilm = prog("ttfilm", Date.parse("2026-12-10T00:00:00Z"), {
      contentType: "movie",
      position: 1_200_000,
      duration: 3_600_000,
    });
    const recentShow = prog("ttrecent", Date.parse("2026-12-17T00:00:00Z"), {
      season: 1,
      episode: 3,
      videoId: "ttrecent:1:3",
    });

    const merged = mergeContinueWatching([olderFilm, recentShow], [upNext]);
    expect(merged.map((e) => e.contentId)).toEqual(["ttrecent", "tt1", "ttfilm"]);
    expect(continueWatchingActionLabel(merged[0]!)).toBe("Resume");
    expect(continueWatchingActionLabel(merged[1]!)).toBe("Play S2 · E1");
    expect(continueWatchingMeta(merged[2]!)).toBe("40 min left");
  });

  it("drops stale in-progress entries when a newer watched episode supersedes them", () => {
    const staleProgress = prog("tt1", now - 5 * day, { season: 1, episode: 1 });
    const [candidate] = watchedSeriesCandidates([mark("tt1", 1, 1, now - day)], [staleProgress]);
    const upNext = upNextEntry(candidate!, showMeta, now)!;
    const merged = mergeContinueWatching([staleProgress], [upNext]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.kind).toBe("up-next");
    expect(merged[0]?.videoId).toBe("tt1:1:2");
  });
});
