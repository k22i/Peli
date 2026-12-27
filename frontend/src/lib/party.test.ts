import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { Reaction } from "@bindings/party";
import type { Watching } from "@bindings/playback";
import type * as Runtime from "@wailsio/runtime";

import {
  duration,
  formatCode,
  inviteText,
  mediaLabel,
  memberStatus,
  noticeText,
  normalizeCode,
  partyCodeFrom,
  partyMedia,
  partyTarget,
  partyWatches,
  samePartyEpisode,
  reactionEvent,
  reactionName,
  REACTIONS,
  usePartyReactions,
  useSendReaction,
} from "@/lib/party";
import { partyMember as member, partyState } from "@/test/fixtures";

// A party's events, by hand: a Set of listeners per event, so a test sends one
// and an unmount's unsubscribe can be seen.
const mocks = vi.hoisted(() => ({
  listeners: new Map<string, Set<(event: { data: unknown }) => void>>(),
  sendReaction: vi.fn<(emoji: string) => Promise<void>>(),
}));

vi.mock("@wailsio/runtime", async (importOriginal) => {
  const runtime = await importOriginal<typeof Runtime>();
  return {
    ...runtime,
    Events: {
      ...runtime.Events,
      On: (name: string, callback: (event: { data: unknown }) => void) => {
        const callbacks: Set<(event: { data: unknown }) => void> =
          mocks.listeners.get(name) ?? new Set();
        callbacks.add(callback);
        mocks.listeners.set(name, callbacks);
        return () => void callbacks.delete(callback);
      },
    },
  };
});

// The party service, by hand: what the hooks below call, plus the two queries
// lib/party builds as it loads.
vi.mock("@bindings/party", () => ({
  Service: {
    State: vi.fn<() => Promise<unknown>>(() =>
      Promise.resolve({ unavailable: "", busy: false, party: null }),
    ),
    Chat: vi.fn<() => Promise<unknown>>(() => Promise.resolve({ messages: [], unread: 0 })),
    Activity: vi.fn<() => Promise<unknown>>(() => Promise.resolve({ entries: [] })),
    SendReaction: mocks.sendReaction,
  },
}));

// Ana's fire, or another member's emoji.
function reaction(changes: Partial<Reaction> = {}): Reaction {
  return { emoji: "🔥", memberId: "ana", name: "Ana", mine: false, at: 1_000, ...changes };
}

// A refusal as party.MarshalError sends it: the code in the call's cause.
function refusal(code: string): Error {
  const error = new Error(`party: ${code}`);
  Object.defineProperty(error, "cause", { value: { code } });
  return error;
}

function emit(name: string, data: unknown) {
  act(() => {
    for (const callback of mocks.listeners.get(name) ?? []) callback({ data });
  });
}

const listeners = (name: string) => mocks.listeners.get(name)?.size ?? 0;

beforeEach(() => {
  mocks.listeners.clear();
  mocks.sendReaction.mockReset();
  mocks.sendReaction.mockResolvedValue(undefined);
});

describe("party codes", () => {
  it("keeps the code's letters, upper case, and shows it in two halves", () => {
    expect(normalizeCode(" abc-d e f ")).toBe("ABCDEF");
    expect(normalizeCode("10OI")).toBe("");
    expect(formatCode("abcdef")).toBe("ABC DEF");
    expect(formatCode("abc")).toBe("ABC");
  });

  it("invites with the code, Peli's link and Nuvio's", () => {
    expect(inviteText("ABCDEF")).toBe(
      "Join my watch party with code ABC DEF\npeli://party/ABCDEF\nhttps://nuvio.tv/party/ABCDEF",
    );
  });
});

describe("partyCodeFrom", () => {
  it.each([
    ["abc def", "ABCDEF"],
    ["ABC-DEF", "ABCDEF"],
    ["peli://party/abcdef", "ABCDEF"],
    ["https://nuvio.tv/party/GHJKLM?x=1", "GHJKLM"],
    ["Join my watch party with code ABC DEF", "ABCDEF"],
    ["Please join: the code is ghj klm tonight", "GHJKLM"],
    ["Friday film night, GHJ KLM, bring snacks", "GHJKLM"],
    [inviteText("QRSTUV"), "QRSTUV"],
  ])("takes the code out of %j", (text, code) => {
    expect(partyCodeFrom(text)).toBe(code);
  });

  it.each(["", "see you at eight, please come", "abc", "peli://party/abc"])(
    "finds none in %j",
    (text) => {
      expect(partyCodeFrom(text)).toBeUndefined();
    },
  );
});

describe("partyMedia", () => {
  it("names an episode as Nuvio's apps do, with the stream that plays", () => {
    const watching: Watching = {
      profileId: 1,
      contentId: "tt0903747",
      contentType: "series",
      videoId: "tt0903747:1:3",
      season: 1,
      episode: 3,
      title: "…And the Bag's in the River",
      name: "Breaking Bad",
    };
    const media = partyMedia(
      watching,
      { title: "Breaking Bad", episode: "S1 E3" },
      { id: "tt0903747", type: "series", name: "Breaking Bad", poster: "https://p.jpg" },
      {
        infoHash: "ABC",
        fileIdx: 4,
        name: "Torrentio\n1080p",
        behaviorHints: { filename: "bb.mkv", videoSize: 123 },
      },
    );
    expect(media).toMatchObject({
      type: "series",
      id: "tt0903747",
      videoId: "tt0903747:1:3",
      season: 1,
      episode: 3,
      title: "Breaking Bad",
      episodeTitle: "…And the Bag's in the River",
      poster: "https://p.jpg",
      source: {
        infoHash: "abc",
        fileIdx: 4,
        filename: "bb.mkv",
        videoSize: 123,
        name: "Torrentio\n1080p",
      },
    });
    expect(mediaLabel(media)).toBe("Breaking Bad · S1 E3");
  });

  it("gives a film no video id of its own", () => {
    const media = partyMedia(
      { profileId: 1, contentId: "tt0111161", contentType: "movie", videoId: "tt0111161" },
      { title: "The Shawshank Redemption" },
      undefined,
      undefined,
    );
    expect(media).toMatchObject({ videoId: "", season: null, episode: null, source: null });
    expect(mediaLabel(media)).toBe("The Shawshank Redemption");
  });

  it("canonicalizes tmdb:/tvdb: series and movies to their IMDb id when known", () => {
    // Mixed addon: tmdb: contentId with tt videoId and no imdb_id on meta.
    const seriesFromVideo = partyMedia(
      {
        profileId: 1,
        contentId: "tmdb:40290",
        contentType: "series",
        videoId: "tt1694423:3:4",
        season: 3,
        episode: 4,
        title: "Top 18 Compete",
        name: "Cooking Show",
      },
      { title: "Cooking Show" },
      { id: "tmdb:40290", type: "series", name: "Cooking Show" },
      undefined,
    );
    expect(seriesFromVideo).toMatchObject({
      type: "series",
      id: "tt1694423",
      videoId: "tt1694423:3:4",
      season: 3,
      episode: 4,
    });

    // TMDB meta with tmdb: videoId and imdb_id on meta: rewrites both id and videoId.
    const seriesFromMeta = partyMedia(
      {
        profileId: 1,
        contentId: "tmdb:40290",
        contentType: "series",
        videoId: "tmdb:40290:3:4",
        season: 3,
        episode: 4,
        title: "Top 18 Compete",
        name: "Cooking Show",
      },
      { title: "Cooking Show" },
      { id: "tmdb:40290", type: "series", name: "Cooking Show", imdb_id: "tt1694423" },
      undefined,
    );
    expect(seriesFromMeta).toMatchObject({
      type: "series",
      id: "tt1694423",
      videoId: "tt1694423:3:4",
      season: 3,
      episode: 4,
    });

    // Movie with tmdb: contentId and tt videoId (or imdb_id): canonicalizes to IMDb id.
    const film = partyMedia(
      {
        profileId: 1,
        contentId: "tmdb:101299",
        contentType: "movie",
        videoId: "tt1951264",
        name: "Catching Fire",
      },
      { title: "Catching Fire" },
      undefined,
      undefined,
    );
    expect(film).toMatchObject({
      type: "movie",
      id: "tt1951264",
      videoId: "",
      season: null,
      episode: null,
    });

    // Anime ids (kitsu:) keep their own id so episode numbering never drifts.
    const anime = partyMedia(
      {
        profileId: 1,
        contentId: "kitsu:46474",
        contentType: "series",
        videoId: "kitsu:46474:5",
        season: 1,
        episode: 5,
        ids: { imdb: "tt22248376" },
      },
      { title: "Frieren" },
      { id: "kitsu:46474", type: "series", name: "Frieren", imdb_id: "tt22248376" },
      undefined,
    );
    expect(anime).toMatchObject({ id: "kitsu:46474", videoId: "kitsu:46474:5" });
  });

  it("aligns to an active party's id when watching the same title via another catalog id", () => {
    // Party hosted by Nuvio or an older client under tmdb:40290.
    const tmdbParty = partyState(
      {},
      { type: "series", id: "tmdb:40290", videoId: "tt1694423:3:4", season: 3, episode: 4 },
    ).party;
    const localImdb: Watching = {
      profileId: 2,
      contentId: "tt1694423",
      contentType: "series",
      videoId: "tt1694423:3:4",
      season: 3,
      episode: 4,
      name: "Cooking Show",
    };
    expect(
      partyMedia(localImdb, { title: "Cooking Show" }, undefined, undefined, { party: tmdbParty }),
    ).toMatchObject({
      type: "series",
      id: "tmdb:40290",
      season: 3,
      episode: 4,
    });

    // Watching a different episode of the same show keeps its own episode number
    // so it still reports as watching something else.
    expect(
      partyMedia(
        { ...localImdb, videoId: "tt1694423:3:5", episode: 5 },
        { title: "Cooking Show" },
        undefined,
        undefined,
        { party: tmdbParty },
      ),
    ).toMatchObject({
      id: "tmdb:40290",
      season: 3,
      episode: 5,
    });

    // Movie party under tmdb:101299, joined via IMDb id + moviedb_id on meta.
    const filmParty = partyState({}, { type: "movie", id: "tmdb:101299", videoId: "" }).party;
    expect(
      partyMedia(
        {
          profileId: 2,
          contentId: "tt1951264",
          contentType: "movie",
          videoId: "tt1951264",
          ids: { tmdb: "101299" },
        },
        { title: "Catching Fire" },
        undefined,
        undefined,
        { party: filmParty },
      ),
    ).toMatchObject({ type: "movie", id: "tmdb:101299", videoId: "" });
  });
});

describe("partyTarget", () => {
  it("carries season and episode for series so the picker never loses them", () => {
    expect(
      partyTarget({
        type: "series",
        id: "tmdb:40290",
        videoId: "tt1694423:3:4",
        season: 3,
        episode: 4,
        title: "Cooking Show",
        episodeTitle: "",
        description: "",
        poster: "",
        background: "",
        logo: "",
        source: null,
      }),
    ).toEqual({
      type: "series",
      id: "tmdb:40290",
      videoId: "tt1694423:3:4",
      season: 3,
      episode: 4,
      title: "Cooking Show",
    });
  });
});

describe("partyWatches", () => {
  const party = partyState(
    {},
    { type: "series", id: "tt1", videoId: "tt1:1:2", season: 1, episode: 2 },
  ).party;
  it("is the same title and episode", () => {
    expect(partyWatches(party, "series", "tt1", "tt1:1:2")).toBe(true);
    expect(partyWatches(party, "series", "tt1", "tt1:1:3")).toBe(false);
    expect(partyWatches(undefined, "series", "tt1", "tt1:1:2")).toBe(false);
  });
  it("is the film's own id for a film", () => {
    const film = partyState({}, { type: "movie", id: "tt9", videoId: "" }).party;
    expect(partyWatches(film, "movie", "tt9", "tt9")).toBe(true);
  });
  it("matches equivalent tmdb:/IMDb ids for the same episode or movie", () => {
    const tmdbParty = partyState(
      {},
      { type: "series", id: "tmdb:40290", videoId: "tt1694423:3:4", season: 3, episode: 4 },
    ).party;
    expect(partyWatches(tmdbParty, "series", "tt1694423", "tt1694423:3:4")).toBe(true);
    expect(partyWatches(tmdbParty, "series", "tt1694423", "tt1694423:3:5")).toBe(false);
    const imdbParty = partyState(
      {},
      { type: "series", id: "tt1694423", videoId: "tt1694423:3:4", season: 3, episode: 4 },
    ).party;
    expect(
      partyWatches(imdbParty, "series", "tmdb:40290", "tmdb:40290:3:4", {
        meta: { id: "tmdb:40290", type: "series", name: "Show", imdb_id: "tt1694423" },
      }),
    ).toBe(true);
    const filmParty = partyState({}, { type: "movie", id: "tmdb:101299", videoId: "" }).party;
    expect(partyWatches(filmParty, "movie", "tt1951264", "tt1951264", { tmdbId: 101299 })).toBe(
      true,
    );
  });
});

describe("samePartyEpisode", () => {
  it("matches the next episode across differing catalog id namespaces", () => {
    const media = partyState(
      {},
      { type: "series", id: "tt1694423", videoId: "tt1694423:3:5", season: 3, episode: 5 },
    ).party!.media;
    const tmdbMeta = {
      id: "tmdb:40290",
      type: "series" as const,
      name: "Show",
      imdb_id: "tt1694423",
    };
    expect(
      samePartyEpisode(media, tmdbMeta, {
        id: "tmdb:40290:3:5",
        title: "Next",
        season: 3,
        episode: 5,
      }),
    ).toBe(true);
    expect(
      samePartyEpisode(media, tmdbMeta, {
        id: "tmdb:40290:3:6",
        title: "Other",
        season: 3,
        episode: 6,
      }),
    ).toBe(false);
  });
});

describe("what the party says", () => {
  it("names each member's status", () => {
    expect(memberStatus(member({ status: "ready" }))).toBe("Watching");
    expect(memberStatus(member({ status: "browsing" }))).toBe("Choosing a source");
    expect(memberStatus(member({ status: "behind", behindMs: 65_000 }))).toBe("1:05 behind");
    expect(memberStatus(member({ status: "ready", watchingElse: true }))).toBe(
      "Watching something else",
    );
    expect(memberStatus(member({ status: "offline", watchingElse: true }))).toBe("Offline");
  });
  it("says what someone did", () => {
    const base = { name: "Ana", action: "", positionMs: 0, rate: 1, media: null, hostOnly: false };
    expect(noticeText({ ...base, kind: "action", action: "seeked", positionMs: 3_723_000 })).toBe(
      "Ana skipped to 1:02:03",
    );
    expect(noticeText({ ...base, kind: "action", action: "speed", rate: 1.5 })).toBe(
      "Ana changed the speed to 1.5×",
    );
    expect(noticeText({ ...base, kind: "control", hostOnly: true })).toBe(
      "Only the host can control playback now",
    );
    expect(duration(59_400)).toBe("0:59");
  });
});

describe("REACTIONS", () => {
  it("is the eight emoji in the order the bar shows them", () => {
    expect(REACTIONS).toEqual(["😂", "❤️", "🔥", "😮", "😢", "👏", "🎉", "🍿"]);
  });

  it("names every emoji for a screen reader", () => {
    expect(REACTIONS.map((emoji) => reactionName[emoji])).toEqual([
      "laugh",
      "love",
      "fire",
      "wow",
      "sad",
      "applause",
      "party",
      "popcorn",
    ]);
  });

  it("listens on the event Go sends", () => {
    expect(reactionEvent).toBe("party:reaction");
  });
});

describe("useSendReaction", () => {
  it("sends the emoji through the party service", async () => {
    const { result } = renderHook(() => useSendReaction());

    await act(async () => result.current("🔥"));

    expect(mocks.sendReaction).toHaveBeenCalledWith("🔥");
  });

  it("says nothing when the party ended under it", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.sendReaction.mockRejectedValue(refusal("not_in_party"));
    const { result } = renderHook(() => useSendReaction());

    await act(async () => result.current("🔥"));

    expect(mocks.sendReaction).toHaveBeenCalledWith("🔥");
    expect(logged).not.toHaveBeenCalled();
  });

  it("logs anything else Go refuses", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.sendReaction.mockRejectedValue(refusal("invalid"));
    const { result } = renderHook(() => useSendReaction());

    await act(async () => result.current("🦄"));

    expect(logged).toHaveBeenCalledWith("Couldn’t send a reaction", expect.anything());
  });
});

describe("usePartyReactions", () => {
  it("hands each reaction to the callback", () => {
    const onReaction = vi.fn<(reaction: Reaction) => void>();
    renderHook(() => usePartyReactions(onReaction));
    const fire = reaction();

    emit(reactionEvent, fire);

    expect(onReaction).toHaveBeenCalledExactlyOnceWith(fire);
  });

  it("calls the latest callback without subscribing again", () => {
    const first = vi.fn<(reaction: Reaction) => void>();
    const later = vi.fn<(reaction: Reaction) => void>();
    const { rerender } = renderHook(({ onReaction }) => usePartyReactions(onReaction), {
      initialProps: { onReaction: first },
    });

    rerender({ onReaction: later });
    emit(reactionEvent, reaction());

    expect(first).not.toHaveBeenCalled();
    expect(later).toHaveBeenCalledOnce();
    expect(listeners(reactionEvent)).toBe(1);
  });

  it("stops listening when it unmounts", () => {
    const onReaction = vi.fn<(reaction: Reaction) => void>();
    const { unmount } = renderHook(() => usePartyReactions(onReaction));
    expect(listeners(reactionEvent)).toBe(1);

    unmount();

    expect(listeners(reactionEvent)).toBe(0);
    emit(reactionEvent, reaction());
    expect(onReaction).not.toHaveBeenCalled();
  });
});
