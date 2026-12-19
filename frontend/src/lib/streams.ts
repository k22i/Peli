import { useQueries, useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import {
  addonsFor,
  manifestQuery,
  streamsQuery,
  type ContentType,
  type LoadedAddon,
  type Meta,
  type Stream,
} from "@/lib/addon-protocol";
import type { DeviceSettings, ProfileSettings } from "@bindings/store";
import { addonsQuery } from "@/lib/addons";
import { feature } from "@/lib/features";
import { pluginSource, usePluginStreams, usePluginTargets } from "@/lib/plugins";
import { profileKnown } from "@/lib/profile";
import {
  RankingSession,
  emptyView,
  resolutionRank,
  type Prefs,
  type RankedView,
  type Remembered,
  type Resolution,
  type TitleContext,
} from "@/lib/ranking";
import { audioLanguagesOf, displayModeOf, maxResolutionOf } from "@/lib/settings";

// Streams for the picker (#50): every addon that serves streams for the
// video, asked at once, each with its own state, and their answers handed on
// as they arrive, in slices the ranking engine (#51) can take one at a time
// (ADR-0034). Stream URLs can embed the user's debrid key: never log them.

// The addons a profile asks for streams: every enabled one whose manifest
// loaded, in the user's order. Not VisibleAddons: streams aren't limited for a
// kids profile, since the title came from a catalog it may see (ADR-0014).
// Each addon is there as soon as its own manifest loads, so a slow manifest
// doesn't hold the others back; `loading` is true until every one has.
export function useStreamAddons(profileId: number) {
  // Nothing to ask until the store has named the profile (profileKnown): the
  // player mounts before CurrentProfile answers after a webview reload.
  const installed = useQuery({ ...addonsQuery(profileId), enabled: profileKnown(profileId) });
  const enabled = (installed.data ?? []).filter((addon) => addon.enabled);
  const manifests = useQueries({ queries: enabled.map((addon) => manifestQuery(addon.url)) });
  const addons: LoadedAddon[] = enabled.flatMap((addon, index) => {
    const manifest = manifests[index]?.data;
    return manifest ? [{ url: addon.url, manifest }] : [];
  });
  return {
    addons,
    loading: installed.isPending || manifests.some((query) => query.isPending),
  };
}

// One addon's or plugin's part in a stream search: asking, answered or
// failed. `key` is what ranking knows it by (the addon's URL, or
// pluginSource), `name` what the picker calls it. `error` is an AddonError
// when the addon was reached, timed out or answered badly, or a PluginError
// (#56); its message is for the user and never names the URL.
export type StreamSource = {
  key: string;
  name: string;
  kind: "addon" | "plugin";
  status: "pending" | "success" | "error";
  streams: readonly Stream[] | undefined;
  error: Error | null;
  retry: () => void;
};

// Asks every addon in `addons` that serves streams for `id` (a film's id, or
// an episode's video id) at once, and gives each one's state in addon order.
// Each addon is its own streamsQuery, so its answer shows as soon as it
// comes, a slow one only holds back itself, and its 30 s timeout is the
// client's. The queries take TanStack Query's signal: once nothing shows them,
// such as when the picker is left, requests still in flight are aborted.
export function useStreams(addons: readonly LoadedAddon[], type: ContentType, id: string) {
  const asked = addonsFor(addons, "stream", type, id);
  const results = useQueries({
    queries: asked.map((addon) => streamsQuery(addon.url, type, id)),
  });
  return asked.map((addon, index): StreamSource => {
    const result = results[index]!;
    return {
      key: addon.url,
      name: addon.manifest.name,
      kind: "addon",
      status: result.status,
      streams: result.data?.streams,
      error: result.error,
      retry: () => void result.refetch(),
    };
  });
}

// Asks every installed plugin that serves the title (#56) for the video's
// streams, as useStreams asks addons: at once, each with its own state.
// None until the title's TMDB id is known; `loading` is true until then.
export function usePluginSources(
  type: ContentType,
  id: string,
  video: string,
  meta: Meta | undefined,
) {
  const { plugins, query, loading } = usePluginTargets(type, id, video, meta);
  const results = usePluginStreams(plugins, query);
  const sources = (query ? plugins : []).map((plugin, index): StreamSource => {
    const result = results[index]!;
    return {
      key: pluginSource(plugin),
      name: plugin.name,
      kind: "plugin",
      status: result.status,
      streams: result.data,
      error: result.error,
      retry: () => void result.refetch(),
    };
  });
  return { sources, loading, plugins, query };
}

// The most streams handed on at once. Comet alone can send ~1,400 for a
// popular title (#6); ranking a slice this size fits in a frame.
export const sliceSize = 150;

// Part of one source's answer, by its key (an addon's URL, a plugin's
// source).
export type StreamSlice = { source: string; streams: readonly Stream[] };

export function slices(streams: readonly Stream[], size = sliceSize): (readonly Stream[])[] {
  const out: Stream[][] = [];
  for (let start = 0; start < streams.length; start += size) {
    out.push(streams.slice(start, start + size));
  }
  return out;
}

// What of an answer is ranked at all: a torrent with no link can't play on
// iOS (ADR-0055), so it isn't offered.
const offered = (streams: readonly Stream[]) =>
  feature("torrent") ? streams : streams.filter((stream) => stream.url || !stream.infoHash);

// Hands each source's answer on once, in the order they arrive, cut into
// slices. A source that answers again (a refetch) isn't handed on twice; one
// that failed is, once a retry answers.
export class StreamFeed {
  readonly #fed = new Set<string>();

  // Whether `take` has anything new: a source that answered since.
  has(sources: readonly StreamSource[]): boolean {
    return sources.some(
      ({ key, status, streams }) => status === "success" && streams && !this.#fed.has(key),
    );
  }

  take(sources: readonly StreamSource[]): StreamSlice[] {
    const out: StreamSlice[] = [];
    for (const { key, status, streams } of sources) {
      if (status !== "success" || !streams || this.#fed.has(key)) continue;
      this.#fed.add(key);
      for (const slice of slices(offered(streams))) out.push({ source: key, streams: slice });
    }
    return out;
  }
}

// Calls `onSlice` with each new slice once its addon answers. One feed per
// mount: key the component by the video, so another video starts afresh.
// True while a source has answered that isn't fed yet (it is, after this
// render).
export function useStreamFeed(
  sources: readonly StreamSource[],
  onSlice: (slice: StreamSlice) => void,
): boolean {
  // State, not a ref, so the render can ask it what's new; it's never set.
  const [feed] = useState(() => new StreamFeed());
  const behind = feed.has(sources);
  useEffect(() => {
    for (const slice of feed.take(sources)) onSlice(slice);
  });
  return behind;
}

// What ranking prefers: the profile's audio language and the quality it asked
// for, HDR when the display shows it, and the show's remembered source (#58)
// as the top pick.
// What ranking needs from the settings (#98, ADR-0048). The device's say what
// it can show: no resolution cap unless one is set (the screen's size is no
// guide, a 4K encode looks better on a 1440p panel too), HDR as the display
// reports `(dynamic-range: high)` unless it is turned On or Off, and Dolby
// Vision off unless it is turned On, since a webview can't see it and the
// player doesn't report it. The profile's say which audio languages come
// first, and which quality to look for under the cap. Settings that haven't
// loaded yet count as their defaults; when they arrive, `useRankedStreams`
// ranks again.
export function rankingPrefs(
  settings: ProfileSettings | undefined,
  device: DeviceSettings | undefined,
  remembered: Remembered | null = null,
): Prefs {
  const hdr = displayModeOf(device?.hdr);
  const cap = maxResolutionOf(device);
  const maxResolution: Resolution = cap === "auto" ? "2160p" : cap;
  return {
    languages: audioLanguagesOf(settings),
    maxResolution,
    preferredResolution: preferredResolutionOf(settings, maxResolution),
    hdr: hdr === "auto" ? displayShowsHdr() : hdr === "on",
    dolbyVision: displayModeOf(device?.dolbyVision) === "on",
    remembered,
  };
}

// The preferred qualities a profile can ask for; anything else is "best".
const preferredResolutions: readonly Resolution[] = ["2160p", "1080p", "720p"];

// The profile's preferred quality as a resolution, or null for "best".
// Above the device's cap it is the cap: the cap always wins.
export function preferredResolutionOf(
  settings: ProfileSettings | undefined,
  cap: Resolution,
): Resolution | null {
  const asked = preferredResolutions.find((res) => res === settings?.preferredQuality);
  if (!asked) return null;
  return resolutionRank[asked] > resolutionRank[cap] ? null : asked;
}

const displayShowsHdr = () =>
  typeof matchMedia === "function" && matchMedia("(dynamic-range: high)").matches;

// The streams ranked (#51): every slice from `sources` goes to the ranking
// engine, in the worker, and the ranked view comes back after each. Ranking
// starts at once with what's known; when `ctx` or `prefs` change (the
// title's details or the profile's settings arrive), it starts again with
// every slice so far, keeping a pin. `pin` keeps the top pick where it is
// once the user starts navigating. One session per mount: key the component
// by the video. `caughtUp` says the view has ranked every stream that has
// come in, with the current `ctx` and `prefs`: until then, its top pick may
// still change by itself.
function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined) {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameEpisodeMap(a: TitleContext["map"], b: TitleContext["map"]) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.season === b.season && a.episode === b.episode && a.absolute === b.absolute;
}

function sameRemembered(a: Prefs["remembered"], b: Prefs["remembered"]) {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.source === b.source && a.resolution === b.resolution && a.group === b.group;
}

type RankingInputs = { ctx: TitleContext; prefs: Prefs };

function sameRankingInputs(a: RankingInputs, b: RankingInputs): boolean {
  const c1 = a.ctx;
  const c2 = b.ctx;
  const p1 = a.prefs;
  const p2 = b.prefs;
  return (
    c1.id === c2.id &&
    c1.type === c2.type &&
    c1.name === c2.name &&
    c1.year === c2.year &&
    c1.runtimeMin === c2.runtimeMin &&
    c1.season === c2.season &&
    c1.episode === c2.episode &&
    c1.anime === c2.anime &&
    sameEpisodeMap(c1.map, c2.map) &&
    sameStringArray(c1.aliases, c2.aliases) &&
    p1.maxResolution === p2.maxResolution &&
    p1.preferredResolution === p2.preferredResolution &&
    p1.hdr === p2.hdr &&
    p1.dolbyVision === p2.dolbyVision &&
    sameStringArray(p1.languages, p2.languages) &&
    sameRemembered(p1.remembered, p2.remembered)
  );
}

export function useRankedStreams(
  sources: readonly StreamSource[],
  ctx: TitleContext,
  prefs: Prefs,
) {
  // The view, which session (by its inputs) it came from, and how many
  // views that session still owes.
  const [ranked, setRanked] = useState<{
    view: RankedView;
    inputs: RankingInputs | null;
    waiting: number;
  }>({
    view: emptyView,
    inputs: null,
    waiting: 0,
  });
  const session = useRef<RankingSession>(null);
  const fed = useRef<StreamSlice[]>([]);
  const pinned = useRef(false);
  const owed = () => {
    const waiting = session.current?.waiting ?? 0;
    setRanked((current) => (current.waiting === waiting ? current : { ...current, waiting }));
  };

  // By value: a new object each render is the same session.
  const [inputs, setInputs] = useState<RankingInputs>(() => ({ ctx, prefs }));
  if (!sameRankingInputs(inputs, { ctx, prefs })) {
    setInputs({ ctx, prefs });
  }
  useEffect(() => {
    const ranking = new RankingSession(inputs.ctx, inputs.prefs, (view) =>
      setRanked({ view, inputs, waiting: ranking.waiting }),
    );
    for (const slice of fed.current) ranking.add(slice.source, slice.streams);
    if (pinned.current) ranking.pin();
    session.current = ranking;
    return () => {
      ranking.close();
      session.current = null;
    };
  }, [inputs]);

  const behind = useStreamFeed(sources, (slice) => {
    fed.current.push(slice);
    session.current?.add(slice.source, slice.streams);
    owed();
  });

  // With nothing to rank, no session ever answers, and the empty view is
  // as caught up as it gets.
  const nothing = !sources.some(
    ({ status, streams }) => status === "success" && streams && offered(streams).length > 0,
  );
  return {
    view: ranked.view,
    caughtUp: !behind && ranked.waiting === 0 && (nothing || ranked.inputs === inputs),
    pin: () => {
      pinned.current = true;
      session.current?.pin();
      owed();
    },
  };
}
