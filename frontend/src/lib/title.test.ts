import { describe, expect, it } from "vite-plus/test";

import type { Progress, WatchedItem } from "@bindings/store";
import type { Meta } from "@/lib/addon-protocol";
import { parseMetaResponse } from "@/lib/addon-protocol/parse";
import cinemetaMovie from "@/lib/addon-protocol/fixtures/cinemeta/meta-movie.json";
import {
  defaultSeason,
  episodeMarks,
  episodes,
  libraryItem,
  mainEpisodes,
  playChoice,
  playerHeading,
  resumePoint,
  seasons,
  seriesMarkChange,
  titleSearch,
  titleState,
  trackingNames,
  watchingFor,
} from "@/lib/title";

const now = Date.parse("2026-10-29T00:00:00Z");
const movie = parseMetaResponse(cinemetaMovie).meta;

// A series with two seasons of three, Specials, and an episode still to air.
const show: Meta = {
  id: "tt9",
  type: "series",
  name: "Show",
  videos: [
    { id: "tt9:2:1", title: "Two one", season: 2, episode: 1, released: "2020-02-01T00:00:00Z" },
    { id: "tt9:0:1", title: "Special", season: 0, episode: 1, released: "2019-06-01T00:00:00Z" },
    { id: "tt9:1:2", title: "One two", season: 1, episode: 2, released: "2019-01-08T00:00:00Z" },
    { id: "tt9:1:1", title: "One one", season: 1, episode: 1, released: "2019-01-01T00:00:00Z" },
    { id: "tt9:1:3", title: "One three", season: 1, episode: 3, released: "2019-01-15T00:00:00Z" },
    { id: "tt9:2:2", title: "Two two", season: 2, episode: 2, released: "2020-02-08T00:00:00Z" },
    { id: "tt9:2:3", title: "Two three", season: 2, episode: 3, released: "2027-01-01T00:00:00Z" },
  ],
};

const mark = (season?: number, episode?: number): WatchedItem => ({
  contentId: "tt9",
  contentType: "series",
  season: season ?? null,
  episode: episode ?? null,
  watchedAt: 1,
});
const progress = (
  season: number | undefined,
  episode: number | undefined,
  position: number,
  lastWatched = 1,
): Progress => ({
  key: "",
  contentId: "tt9",
  contentType: "series",
  videoId: season === undefined ? "tt9" : `tt9:${season}:${episode}`,
  season: season ?? null,
  episode: episode ?? null,
  position,
  duration: 1000,
  lastWatched,
});

const codes = (list: readonly { season: number; episode: number }[]) =>
  list.map((e) => `${e.season}x${e.episode}`);

describe("episodes", () => {
  it("orders seasons 1 and up, then Specials", () => {
    const list = episodes(show);
    expect(codes(list)).toEqual(["1x1", "1x2", "1x3", "2x1", "2x2", "2x3", "0x1"]);
    expect(seasons(list)).toEqual([1, 2, 0]);
  });

  it("counts only aired episodes outside Specials for the series", () => {
    expect(codes(mainEpisodes(episodes(show), now))).toEqual(["1x1", "1x2", "1x3", "2x1", "2x2"]);
  });
});

describe("titleState", () => {
  it("counts an episode watched when marked or at 90 %", () => {
    const state = titleState(show, [mark(1, 1)], [progress(1, 2, 900), progress(1, 3, 500)], now);
    const [e11, e12, e13, e21] = episodes(show);
    expect([e11, e12, e13, e21].map((e) => state.watched(e))).toEqual([true, true, false, false]);
    expect(state.progress(e12)).toBeUndefined();
    expect(state.progress(e13)?.position).toBe(500);
  });

  it("calls a series watched when every aired main episode is", () => {
    const all = [mark(1, 1), mark(1, 2), mark(1, 3), mark(2, 1), mark(2, 2)];
    expect(titleState(show, all, [], now).seriesWatched).toBe(true);
    // The special and the unaired episode don't count; a missing one does.
    expect(titleState(show, all.slice(1), [], now).seriesWatched).toBe(false);
  });

  it("reads a film's own mark or progress", () => {
    const film = (marks: WatchedItem[], entries: Progress[]) =>
      titleState(movie, marks, entries, now).watched();
    expect(film([{ ...mark(), contentId: movie.id }], [])).toBe(true);
    expect(film([], [progress(undefined, undefined, 950)])).toBe(true);
    expect(film([], [progress(undefined, undefined, 100)])).toBe(false);
  });
});

describe("seriesMarkChange", () => {
  const all = [mark(1, 1), mark(1, 2), mark(1, 3), mark(2, 1), mark(2, 2)];

  it("adds the series mark once every episode is watched, and drops it after", () => {
    expect(seriesMarkChange(show, titleState(show, all, []))).toBe(true);
    expect(seriesMarkChange(show, titleState(show, [mark(), ...all], []))).toBeUndefined();
    expect(seriesMarkChange(show, titleState(show, [mark(), ...all.slice(1)], []))).toBe(false);
  });

  it("leaves films alone", () => {
    expect(seriesMarkChange(movie, titleState(movie, [], []))).toBeUndefined();
  });
});

describe("playChoice", () => {
  it("resumes a film, or plays it", () => {
    const entries = [{ ...progress(undefined, undefined, 300), contentId: movie.id }];
    expect(playChoice(movie, titleState(movie, [], entries), entries)).toMatchObject({
      label: "Resume",
      target: { id: movie.id, videoId: "tt0111161", resumeAt: 300 },
    });
    expect(playChoice(movie, titleState(movie, [], []), [])?.label).toBe("Play");
  });

  it("resumes the latest episode in progress", () => {
    const entries = [progress(1, 2, 300, 5), progress(2, 1, 300, 9)];
    const choice = playChoice(show, titleState(show, [], entries, now), entries, now);
    expect(choice).toMatchObject({
      label: "Resume S2 · E1",
      resume: true,
      target: { videoId: "tt9:2:1", resumeAt: 300 },
    });
  });

  it("plays the episode after the furthest one watched, then starts over", () => {
    const marks = [mark(1, 1), mark(1, 3)];
    expect(playChoice(show, titleState(show, marks, [], now), [], now)?.label).toBe("Play S2 · E1");
    expect(playChoice(show, titleState(show, [], [], now), [], now)?.label).toBe("Play S1 · E1");
    const all = [mark(1, 1), mark(1, 2), mark(1, 3), mark(2, 1), mark(2, 2)];
    const wrapped = playChoice(show, titleState(show, all, [], now), [], now, all);
    expect(wrapped?.label).toBe("Play S1 · E1");
    expect(wrapped?.caughtUp).toBe(true);
  });

  it("resumes an in-progress Season 0 special instead of dropping it", () => {
    const entries = [progress(0, 1, 300, 10)];
    const choice = playChoice(show, titleState(show, [], entries, now), entries, now);
    expect(choice).toMatchObject({
      label: "Resume S0 · E1",
      resume: true,
      target: { videoId: "tt9:0:1", resumeAt: 300 },
    });
  });

  it("follows rewatch recency from marks and finished progress", () => {
    const all = [
      { ...mark(1, 1), watchedAt: 10 },
      { ...mark(1, 2), watchedAt: 20 },
      { ...mark(1, 3), watchedAt: 30 },
      { ...mark(2, 1), watchedAt: 40 },
      { ...mark(2, 2), watchedAt: 50 },
    ];
    // Rewatched S1 E1 via finished progress at t=100.
    const rewatchProgress = [progress(1, 1, 950, 100)];
    const choice = playChoice(
      show,
      titleState(show, all, rewatchProgress, now),
      rewatchProgress,
      now,
      all,
    );
    expect(choice).toMatchObject({
      label: "Play S1 · E2",
      resume: false,
      target: { videoId: "tt9:1:2" },
    });
    expect(choice?.caughtUp).toBeUndefined();
  });
});

describe("defaultSeason", () => {
  it("opens on the latest season when caught up instead of snapping back to Season 1", () => {
    const list = episodes(show);
    const all = [mark(1, 1), mark(1, 2), mark(1, 3), mark(2, 1), mark(2, 2)];
    const caughtUpChoice = playChoice(show, titleState(show, all, [], now), [], now, all);
    expect(defaultSeason(list, caughtUpChoice, now)).toBe(2);

    // Mid-rewatch in Season 1 still opens Season 1.
    const rewatchProgress = [progress(1, 1, 950, 100)];
    const rewatchChoice = playChoice(
      show,
      titleState(show, all, rewatchProgress, now),
      rewatchProgress,
      now,
      all,
    );
    expect(defaultSeason(list, rewatchChoice, now)).toBe(1);
  });
});

describe("marks", () => {
  it("names episodes as Nuvio does", () => {
    const [first] = episodes(show);
    expect(episodeMarks(show, [first!], 7)).toEqual([
      {
        contentId: "tt9",
        contentType: "series",
        title: "One one",
        season: 1,
        episode: 1,
        watchedAt: 7,
      },
    ]);
  });

  it("saves a film to the library with its details", () => {
    expect(libraryItem(movie, "https://v3-cinemeta.strem.io/manifest.json", 5)).toMatchObject({
      contentId: "tt0111161",
      contentType: "movie",
      name: "The Shawshank Redemption",
      imdbRating: Number.parseFloat(movie.imdbRating!),
      addonBaseUrl: "https://v3-cinemeta.strem.io",
      addedAt: 5,
    });
  });
});

describe("titleSearch", () => {
  it("keeps a season number", () => {
    expect(titleSearch({ season: 2 })).toEqual({ season: 2 });
    expect(titleSearch({ season: "0" })).toEqual({ season: 0 });
    expect(titleSearch({ season: "x" })).toEqual({});
    expect(titleSearch({ season: "" })).toEqual({});
    expect(titleSearch({})).toEqual({});
  });
});

describe("playerHeading", () => {
  it("names the title, and the episode under it", () => {
    expect(playerHeading(show, "tt9:1:2", "Show S1 · E2")).toEqual({
      title: "Show",
      episode: "S1 · E2 · One two",
    });
    expect(playerHeading(movie, movie.id, "Fallback")).toEqual({ title: movie.name });
  });

  it("falls back to the picker's heading without the details", () => {
    expect(playerHeading(undefined, "tt9:1:2", "Show S1 · E2")).toEqual({ title: "Show S1 · E2" });
  });
});

describe("watchingFor", () => {
  const episode = { type: "series", id: "tt9", title: "Show S1 · E2", videoId: "tt9:1:2" } as const;

  it("names a film by its id, and an episode by its season and number", () => {
    expect(
      watchingFor(
        1,
        { type: "movie", id: movie.id, title: "Fallback", videoId: movie.id },
        movie,
        [],
      ),
    ).toEqual({
      profileId: 1,
      contentId: movie.id,
      contentType: "movie",
      videoId: movie.id,
      title: movie.name,
      name: movie.name,
      year: 1994,
      ids: { imdb: "tt0111161", tmdb: "278" },
    });
    expect(watchingFor(2, episode, show, [])).toEqual({
      profileId: 2,
      contentId: "tt9",
      contentType: "series",
      videoId: "tt9:1:2",
      season: 1,
      episode: 2,
      title: "One two",
      name: "Show",
      ids: {},
    });
  });

  it("names the title for SIMKL and AniList by the meta's ids (#73)", () => {
    const anime = {
      id: "kitsu:46474",
      type: "series",
      name: "Sousou no Frieren",
      kitsu_id: "46474",
      imdb_id: "tt22248376",
      year: "2023-2024",
    } as Meta;
    expect(trackingNames(anime.name, anime)).toEqual({
      name: "Sousou no Frieren",
      year: 2023,
      ids: { kitsu: "46474", imdb: "tt22248376" },
    });
    expect(trackingNames("Fallback", undefined)).toEqual({ name: "Fallback", ids: {} });
  });

  it("finds the episode without the details: from its progress, else its id", () => {
    const kept = { ...progress(1, 2, 400), videoId: "kitsu:9:2" };
    expect(watchingFor(1, { ...episode, videoId: "kitsu:9:2" }, undefined, [kept])).toMatchObject({
      season: 1,
      episode: 2,
      title: "Show S1 · E2",
    });
    expect(watchingFor(1, episode, undefined, [])).toMatchObject({ season: 1, episode: 2 });
    // An id that isn't the title's with a season and number says nothing.
    expect(watchingFor(1, { ...episode, videoId: "other:1:2" }, undefined, [])).not.toHaveProperty(
      "season",
    );
    // Two-part anime ids ("kitsu:<series>:<episode>") must not read series id as season.
    expect(
      watchingFor(
        1,
        { type: "series", id: "kitsu:9", title: "Anime", videoId: "kitsu:9:2" },
        undefined,
        [],
      ),
    ).not.toHaveProperty("season");
  });

  it("matches episodes across differing catalog id namespaces (e.g. tmdb: contentId with tt videoId)", () => {
    const tmdbMeta: Meta = {
      id: "tmdb:40290",
      type: "series",
      name: "Cooking Show",
      videos: [{ id: "tmdb:40290:3:4", title: "Mystery Box", season: 3, episode: 4 }],
    };
    const crossTarget = {
      type: "series" as const,
      id: "tmdb:40290",
      title: "Cooking Show",
      videoId: "tt1694423:3:4",
    };
    // Matches meta.videos by (season, episode) even when videoId prefix differs.
    expect(watchingFor(1, crossTarget, tmdbMeta, [])).toMatchObject({
      contentId: "tmdb:40290",
      videoId: "tt1694423:3:4",
      season: 3,
      episode: 4,
      title: "Mystery Box",
    });
    // Still recovers season/episode when meta is missing altogether.
    expect(watchingFor(1, crossTarget, undefined, [])).toMatchObject({
      season: 3,
      episode: 4,
    });
    // Also uses explicit season/episode carried on PlayTarget (e.g. from a watch party).
    expect(
      watchingFor(
        1,
        {
          type: "series",
          id: "kitsu:9",
          title: "Anime",
          videoId: "kitsu:9:2",
          season: 1,
          episode: 2,
        },
        undefined,
        [],
      ),
    ).toMatchObject({ season: 1, episode: 2 });
    // Heading finds the episode across differing videoId namespaces too.
    expect(playerHeading(tmdbMeta, "tt1694423:3:4", "Cooking Show")).toEqual({
      title: "Cooking Show",
      episode: "S3 · E4 · Mystery Box",
    });
  });
});

describe("resumePoint", () => {
  const second = {
    profileId: 1,
    contentId: "tt9",
    contentType: "series",
    videoId: "tt9:1:2",
    season: 1,
    episode: 2,
  };

  it("resumes the episode's unfinished progress, in seconds", () => {
    const kept = [
      progress(1, 1, 300),
      { ...progress(1, 2, 0), position: 450_500, duration: 1_000_000 },
    ];
    expect(resumePoint(kept, second)).toBe(450.5);
    expect(resumePoint(kept, { ...second, episode: 3 })).toBe(0);
  });

  it("starts over what was watched to 90 %", () => {
    expect(resumePoint([progress(1, 2, 900)], second)).toBe(0);
    expect(resumePoint([progress(1, 2, 899)], second)).toBe(0.899);
  });

  it("matches a film by having no episode", () => {
    const film = { profileId: 1, contentId: "tt9", contentType: "movie", videoId: "tt9" };
    expect(resumePoint([progress(1, 2, 500), progress(undefined, undefined, 200)], film)).toBe(0.2);
  });
});
