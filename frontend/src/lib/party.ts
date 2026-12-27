import { queryOptions, useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { Events } from "@wailsio/runtime";
import { useCallback, useEffect, useEffectEvent, useRef } from "react";

import type { Watching } from "@bindings/playback";
import {
  Service as Party,
  type AccountParty,
  type Activity,
  type ActivityEntry,
  type Chat,
  type Media,
  type Member,
  type Message,
  type Notice,
  type Party as PartyInfo,
  type Preview,
  type Reaction,
  type Source as PartySource,
  type State,
  type Stream as SharedStream,
} from "@bindings/party";
import type { Source } from "@bindings/streams";
import { toastManager } from "@/components/ui/toast";
import type { Meta, Stream } from "@/lib/addon-protocol";
import { feature } from "@/lib/features";
import { errorCode } from "@/lib/error-code";
import { t } from "@/lib/i18n";
import type { PlayTarget } from "@/lib/playback";
import { currentProfileQuery } from "@/lib/profile";
import { streamsPath, streamsSearch } from "@/lib/streams-path";
import { episodeNumbersFromId, findEpisode, isSeriesType, type Episode } from "@/lib/title";

// Watch parties (ADR-0051): watching with friends on Peli or Nuvio's apps,
// each from their own streams, in step. Go (internal/party) runs the party
// and keeps the player in step; this side shows it. State, the chat and the
// activity log come as party:state, party:chat and party:activity, each
// whole, so the queries below are set from them; notices (someone paused,
// joined, left) come as party:notice.

export const stateEvent = "party:state";
export const noticeEvent = "party:notice";
export const chatEvent = "party:chat";
// What happened in the party, in one log: who came and went, who paused,
// skipped or changed the speed, and what it moved on to. The chat shows it
// between the messages.
export const activityEvent = "party:activity";
// One per emoji a member sends, the sender's own included (Mine).
export const reactionEvent = "party:reaction";

// The emoji a member can send, in the order the buttons show them: Go's
// allow-list (party.REACTIONS), so the two can’t drift.
export const REACTIONS = ["😂", "❤️", "🔥", "😮", "😢", "👏", "🎉", "🍿"] as const;

// What each emoji is called to a screen reader: an emoji on its own is read
// as its name by some, as nothing by others.
export const reactionName: Record<(typeof REACTIONS)[number], string> = {
  "😂": t("laugh"),
  "❤️": t("love"),
  "🔥": t("fire"),
  "😮": t("wow"),
  "😢": t("sad"),
  "👏": t("applause"),
  "🎉": t("party"),
  "🍿": t("popcorn"),
};

export { Party };
export type {
  AccountParty,
  Activity,
  ActivityEntry,
  Chat,
  Media,
  Member,
  Message,
  Notice,
  PartyInfo,
  Preview,
  Reaction,
  SharedStream,
  State,
};

export const partyQuery = queryOptions({
  queryKey: ["party", "state"],
  queryFn: () => Party.State(),
  // Not bound on iOS (ADR-0055).
  enabled: () => feature("party"),
  staleTime: Infinity,
});

export const partyChatQuery = queryOptions({
  queryKey: ["party", "chat"],
  queryFn: () => Party.Chat(),
  enabled: () => feature("party"),
  staleTime: Infinity,
});

// The party's activity log, newest last, as party:activity carries it whole.
export const partyActivityQuery = queryOptions({
  queryKey: ["party", "activity"],
  queryFn: () => Party.Activity(),
  enabled: () => feature("party"),
  staleTime: Infinity,
});

// The account's live parties, for the Join page (ADR-0067): what this
// account's profiles announced in its synced data, confirmed by Go. It is a
// pull, not a push: it fetches every time the page opens, when the window
// comes back, or when the user refreshes.
export const accountPartiesQuery = queryOptions({
  queryKey: ["party", "account"],
  queryFn: () => Party.AccountParties(),
  enabled: () => feature("party"),
  staleTime: 0,
  refetchOnMount: "always",
  refetchOnWindowFocus: true,
});

// The party this device was in when Peli quit without leaving it (ADR-0070),
// null for none. Kept per profile: a kids profile is never offered one.
export const lastPartyKey = ["party", "last"] as const;

export const lastPartyQuery = (profileId: number) =>
  queryOptions({
    queryKey: [...lastPartyKey, profileId],
    queryFn: () => Party.LastParty(),
    staleTime: Infinity,
  });

// Takes the offer down everywhere: joined, left or dismissed.
const clearLastParty = (client: QueryClient) =>
  client.setQueriesData({ queryKey: lastPartyKey }, null);

export function useForgetLastParty() {
  const client = useQueryClient();
  return () => {
    clearLastParty(client);
    Party.ForgetLastParty().catch(() => {});
  };
}

// Joins the party gone back to. One that has since ended isn't offered again.
export function useGoBackToParty() {
  const { join } = usePartyActions();
  const forget = useForgetLastParty();
  return (code: string) =>
    join(code).then(
      () => true,
      (error: unknown) => {
        const why = errorCode(error);
        if (why === "party_ended" || why === "party_not_found") forget();
        toastManager.add({
          type: "error",
          title: t("Couldn’t join the watch party"),
          description: partyProblem(why),
        });
        return false;
      },
    );
}

const lastPartyToast = "peli-last-party";

// Once a launch, says there's a party to go back to (ADR-0070): not over a
// film, and not while already in one.
export function useLastPartyToast(ready: boolean, onPlayer: boolean) {
  const navigate = useNavigate();
  const goBack = useGoBackToParty();
  const state = useParty();
  const { data: profile } = useQuery({ ...currentProfileQuery, enabled: ready });
  const allowed = ready && feature("party") && profile?.id !== undefined && profile.kids !== true;
  const { data: last } = useQuery({ ...lastPartyQuery(profile?.id ?? 0), enabled: allowed });
  const said = useRef(false);
  const available = state !== undefined && !state.unavailable;
  const inParty = Boolean(state?.party);
  const show = useEffectEvent((code: string) => {
    toastManager.add({
      id: lastPartyToast,
      type: "info",
      title: t("You were in a watch party"),
      timeout: 15_000,
      actionProps: {
        children: t("Go back"),
        onClick: () => {
          toastManager.close(lastPartyToast);
          void goBack(code).then((joined) => {
            if (joined) void navigate({ to: "/party" });
          });
        },
      },
    });
  });

  const code = allowed && available ? last?.code : undefined;
  useEffect(() => {
    if (inParty || code === undefined) {
      // Joined, dismissed or a kids profile now: a toast still up goes.
      if (said.current) toastManager.close(lastPartyToast);
      if (inParty) said.current = true;
      return;
    }
    if (onPlayer || said.current) return;
    said.current = true;
    // The toast provider subscribes in a parent's effect, after this one.
    queueMicrotask(() => show(code));
  }, [code, inParty, onPlayer]);
}

// The party as it is now: undefined until Go first answers.
export function useParty(): State | undefined {
  return useQuery(partyQuery).data;
}

// The account's live parties, with loading/refreshing state and a manual
// refetch.
export function useAccountParties() {
  const query = useQuery(accountPartiesQuery);
  return {
    parties: query.data ?? [],
    pending: query.isPending,
    fetching: query.isFetching,
    refresh: () => query.refetch(),
  };
}

export function usePartyChat(): Chat {
  return useQuery(partyChatQuery).data ?? { messages: [], unread: 0 };
}

export function usePartyActivity(): Activity {
  return useQuery(partyActivityQuery).data ?? { entries: [] };
}

// Keeps the party queries in step with Go's events. Mounted once, at the
// root.
export function usePartyEvents(queryClient: QueryClient) {
  useEffect(() => {
    if (!feature("party")) return undefined;
    const offState = Events.On(stateEvent, (event) => {
      queryClient.setQueryData(partyQuery.queryKey, event.data);
    });
    const offChat = Events.On(chatEvent, (event) => {
      queryClient.setQueryData(partyChatQuery.queryKey, event.data);
    });
    const offActivity = Events.On(activityEvent, (event) => {
      queryClient.setQueryData(partyActivityQuery.queryKey, event.data);
    });
    return () => {
      offState();
      offChat();
      offActivity();
    };
  }, [queryClient]);
}

// Calls onNotice for each notice.
export function usePartyNotices(onNotice: (notice: Notice) => void) {
  const handle = useEffectEvent(onNotice);
  useEffect(
    () => (feature("party") ? Events.On(noticeEvent, (event) => handle(event.data)) : undefined),
    [],
  );
}

// Sends an emoji reaction, for the layer that bursts it and the buttons that
// pick it. Nothing bursts here: Go sends the event back, the sender's own
// with Mine, so everyone bursts from the same place.
export function useSendReaction(): (emoji: string) => void {
  return useCallback((emoji: string) => {
    Party.SendReaction(emoji).catch((error: unknown) => {
      // The party ended between the tap and the call: nothing to say.
      if (errorCode(error) === codeNotInParty) return;
      console.error("Couldn’t send a reaction", error);
    });
  }, []);
}

// Calls onReaction for each reaction, its own member's included. The latest
// callback is the one called, as for notices: the layer's burst doesn't
// resubscribe on every render.
export function usePartyReactions(onReaction: (reaction: Reaction) => void) {
  const handle = useEffectEvent(onReaction);
  useEffect(
    () => (feature("party") ? Events.On(reactionEvent, (event) => handle(event.data)) : undefined),
    [],
  );
}

// "ABC DEF".
export function formatCode(code: string): string {
  const clean = normalizeCode(code);
  return clean.length === 6 ? `${clean.slice(0, 3)} ${clean.slice(3)}` : clean;
}

// The letters and digits a code has, upper case: no 0, 1, I or O.
export function normalizeCode(code: string): string {
  return code.toUpperCase().replaceAll(/[^ABCDEFGHJKLMNPQRSTUVWXYZ23456789]/g, "");
}

export const codeLength = 6;

// What Copy invite puts on the clipboard. Peli's link fills the code in on a
// friend's Join page (ADR-0070); Nuvio's opens its apps.
export function inviteText(code: string): string {
  const clean = normalizeCode(code);
  const invite = t("Join my watch party with code {code}", { code: formatCode(clean) });
  return `${invite}\npeli://party/${clean}\nhttps://nuvio.tv/party/${clean}`;
}

// The code in what someone pasted: an invite link, the code on its own, or a
// message around either (ADR-0070). Inside a sentence a bare code has to be
// in capitals, as invites write it, so an ordinary word isn't taken for one.
export function partyCodeFrom(text: string): string | undefined {
  const patterns = [
    /(?:peli:\/\/|nuvio\.tv\/)party\/([a-z0-9-]+)/gi,
    /^\s*([a-z0-9]{3}[\s-]*[a-z0-9]{3})\s*$/gi,
    /\b([A-HJ-NP-Z2-9]{3}[ -]?[A-HJ-NP-Z2-9]{3})\b/g,
    /\bcode(?:\s+is)?\s*:?\s*([a-z0-9]{3}[ -]?[a-z0-9]{3})\b/gi,
  ];
  for (const pattern of patterns) {
    for (const match of text.matchAll(pattern)) {
      const code = normalizeCode(match[1] ?? "");
      if (code.length === codeLength) return code;
    }
  }
  return undefined;
}

// What a refusal says, by Go's code.
export function partyProblem(code: string | undefined): string {
  switch (code) {
    case "party_not_found":
      return t("No watch party has that code.");
    case "party_full":
      return t("This watch party is full.");
    case "removed":
    case "not_member":
      return t("You can’t join this watch party.");
    case "party_ended":
      return t("This watch party has ended.");
    case "rate_limited":
      return t("Too many tries. Wait a few minutes and try again.");
    case "unavailable":
      return t("Watch parties aren’t available right now.");
    case "sign_in":
      return t("Sign in to your Nuvio account to watch together.");
    case "kids_profile":
      return t("Kids profiles can’t join watch parties.");
    case "not_host":
      return t("Only the host can do that.");
    default:
      return t("Couldn’t reach the watch party. Check your connection.");
  }
}

// Go's code for a call made outside a party (party.CodeNotInParty): the
// reaction that arrives after the party ended, mostly.
export const codeNotInParty = "not_in_party";

// What a member is doing, in a few words.
export function memberStatus(member: Member): string {
  if (member.watchingElse && member.status !== "offline") return t("Watching something else");
  switch (member.status) {
    case "ready":
      return t("Watching");
    case "buffering":
      return t("Buffering");
    case "loading":
      return t("Loading");
    case "behind":
      return t("{time} behind", { time: duration(member.behindMs) });
    case "offline":
      return t("Offline");
    default:
      return t("Choosing a source");
  }
}

// "1:05", "1:02:03", from milliseconds.
export function duration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
}

// "A show · S1 E3", or the film's title.
export function mediaLabel(media: Pick<Media, "title" | "season" | "episode">): string {
  if (media.season != null && media.episode != null)
    return t("{title} · S{season} E{episode}", {
      title: media.title,
      season: media.season,
      episode: media.episode,
    });
  return media.title;
}

// What a notice says, or undefined for those shown some other way.
export function noticeText(notice: Notice): string | undefined {
  switch (notice.kind) {
    case "action":
      switch (notice.action) {
        case "paused":
          return t("{name} paused", { name: notice.name });
        case "resumed":
          return t("{name} resumed", { name: notice.name });
        case "seeked":
          return t("{name} skipped to {time}", {
            name: notice.name,
            time: duration(notice.positionMs),
          });
        case "speed":
          return t("{name} changed the speed to {rate}×", { name: notice.name, rate: notice.rate });
      }
      return undefined;
    case "joined":
      return t("{name} joined the watch party", { name: notice.name });
    case "left":
      return t("{name} left the watch party", { name: notice.name });
    case "ended":
      return t("The watch party has ended");
    case "removed":
      return t("You were removed from the watch party");
    case "media":
      return notice.media
        ? t("The party is watching {title}", { title: mediaLabel(notice.media) })
        : undefined;
    case "control":
      return notice.hostOnly
        ? t("Only the host can control playback now")
        : t("Everyone can control playback now");
    case "locked":
      return t("Only the host can control playback");
    case "caught_up":
      return t("Back in step with the party");
    case "party_gone":
      // A party the Join page listed has ended (ADR-0067).
      return notice.media
        ? t("The watch party for {title} has ended", { title: mediaLabel(notice.media) })
        : t("A watch party has ended");
  }
  return undefined;
}

// One line of the party's activity log: who did what, without the time (the
// chat shows that beside it). "You" for what this device did, and a name
// that didn't come through reads as someone.
export function activityText(entry: ActivityEntry): string {
  const { mine, rate, title } = entry;
  // "You" takes its own verb form in most languages, so each has a sentence.
  const name = entry.name || t("Someone");
  const time = duration(entry.positionMs);
  switch (entry.kind) {
    case "paused":
      return mine
        ? t("You paused at {time}", { time })
        : t("{name} paused at {time}", { name, time });
    case "resumed":
      return mine
        ? t("You resumed at {time}", { time })
        : t("{name} resumed at {time}", { name, time });
    case "seeked":
      return mine
        ? t("You skipped to {time}", { time })
        : t("{name} skipped to {time}", { name, time });
    case "speed":
      return mine
        ? t("You changed the speed to {rate}×", { rate })
        : t("{name} changed the speed to {rate}×", { name, rate });
    case "joined":
      return mine ? t("You joined") : t("{name} joined", { name });
    case "left":
      return mine ? t("You left") : t("{name} left", { name });
    case "media":
      if (!title)
        return mine ? t("You started something new") : t("{name} started something new", { name });
      return mine
        ? t("You started {title}", { title })
        : t("{name} started {title}", { name, title });
    default:
      // A kind this side doesn't know yet: Go may have added one.
      return mine ? t("You did something") : t("{name} did something", { name });
  }
}

// A row of the chat as it shows: a message, or one line of the log.
export type TimelineItem =
  | { type: "message"; message: Message }
  | { type: "activity"; entry: ActivityEntry };

// The chat and the activity log as one list, in time order. Messages keep
// their own order and are never re-sorted: each entry goes before the first
// message sent after it, and the entries come in the order Go sends them
// (oldest first). A message still sending, or one that failed, is the
// newest thing there is, so it stays at the end, after the log.
export function partyTimeline(messages: Message[], entries: ActivityEntry[]): TimelineItem[] {
  // The messages the log can sit between: the sent ones, in their own order.
  const waiting = messages.filter(
    (message) => message.status !== "sending" && message.status !== "failed",
  );
  const unsent = messages.filter(
    (message) => message.status === "sending" || message.status === "failed",
  );
  const items: TimelineItem[] = [];
  for (const entry of entries) {
    let head = waiting[0];
    while (head && head.sentAt <= entry.at) {
      waiting.shift();
      items.push({ type: "message", message: head });
      head = waiting[0];
    }
    items.push({ type: "activity", entry });
  }
  for (const message of waiting) items.push({ type: "message", message });
  for (const message of unsent) items.push({ type: "message", message });
  return items;
}

const isStandardTitleId = (id: string) => /^(?:tt\d+|(?:tmdb|tvdb):\d+)$/i.test(id);
const isCanonicalizableId = (id: string) => /^(?:tmdb|tvdb):\d+$/i.test(id);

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

function normalizeId(id: string): string {
  return isStandardTitleId(id) ? id.toLowerCase() : id;
}

function sameContentKind(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase() || (isSeriesType(a) && isSeriesType(b));
}

function sharesAnyId(a: ReadonlySet<string>, b: ReadonlySet<string>): boolean {
  for (const id of a) {
    if (b.has(id)) return true;
  }
  return false;
}

type AliasSources = {
  id?: string | undefined;
  videoId?: string | undefined;
  meta?: Meta | undefined;
  ids?: Record<string, string | undefined> | null | undefined;
  imdbId?: string | null | undefined;
  tmdbId?: number | null | undefined;
};

// Equivalent title ids for a film or series within the standard catalog
// family (IMDb, TMDB, TVDB). Anime namespaces like kitsu: and anilist: are
// never cross-bridged to IMDb/TMDB because their season/episode numbering
// can differ from IMDb's.
function titleIds(sources: AliasSources): Set<string> {
  const out = new Set<string>();
  const add = (value: string | undefined) => {
    if (value) out.add(normalizeId(value));
  };
  add(sources.id);
  const standard =
    (sources.id !== undefined && isStandardTitleId(sources.id)) ||
    (sources.meta !== undefined && isStandardTitleId(sources.meta.id)) ||
    videoTitleId(sources.videoId) !== undefined;
  if (!standard) {
    if (sources.meta && sources.meta.id === sources.id) add(sources.meta.id);
    return out;
  }
  if (sources.meta && isStandardTitleId(sources.meta.id)) add(sources.meta.id);
  add(videoTitleId(sources.videoId));
  add(imdbIdOf(sources.imdbId));
  add(imdbIdOf(sources.ids?.["imdb"]));
  add(imdbIdOf(sources.meta?.["imdb_id"]));
  add(prefixedId("tmdb", sources.tmdbId));
  add(prefixedId("tmdb", sources.ids?.["tmdb"]));
  add(prefixedId("tmdb", sources.meta?.["moviedb_id"]));
  add(prefixedId("tvdb", sources.ids?.["tvdb"]));
  add(prefixedId("tvdb", sources.meta?.["tvdb_id"]));
  return out;
}

function partyTitleIds(media: Pick<Media, "id" | "videoId">): Set<string> {
  const out = new Set<string>();
  if (media.id) out.add(normalizeId(media.id));
  const fromVideo = videoTitleId(media.videoId);
  if (fromVideo && isStandardTitleId(media.id)) out.add(fromVideo);
  return out;
}

export type PartyMediaOptions = {
  // The active party, if any: when the player watches the same title under
  // another catalog's id (e.g. "tt1694423" vs "tmdb:40290"), align id and
  // type to the party's so Go and Nuvio agree on the wire media_key.
  party?: PartyInfo | null | undefined;
  // External ids resolved out-of-band (e.g. via TMDB API).
  imdbId?: string | null | undefined;
  tmdbId?: number | null | undefined;
};

// The party's name for what the player plays: from what its progress is
// kept as, the heading, the title's details and the addon's stream.
export function partyMedia(
  watching: Watching,
  heading: { title: string; episode?: string | undefined },
  meta: Meta | undefined,
  stream: Stream | undefined,
  options?: PartyMediaOptions,
): Media {
  const description = (meta?.description ?? "").slice(0, 600);
  const localIds = titleIds({
    id: watching.contentId,
    videoId: watching.videoId,
    meta,
    ids: watching.ids,
    imdbId: options?.imdbId,
    tmdbId: options?.tmdbId,
  });
  const active = options?.party?.media;
  const alignedToParty =
    active !== undefined &&
    sameContentKind(active.type, watching.contentType) &&
    sharesAnyId(partyTitleIds(active), localIds);

  const imdb =
    imdbIdOf(options?.imdbId) ??
    imdbIdOf(watching.ids?.["imdb"]) ??
    imdbIdOf(meta?.["imdb_id"]) ??
    imdbIdOf(watching.videoId);

  let type = watching.contentType;
  let id = watching.contentId;
  let videoId = watching.videoId === watching.contentId ? "" : watching.videoId;
  let season = watching.season ?? null;
  let episode = watching.episode ?? null;

  if (alignedToParty) {
    type = active.type;
    id = active.id;
    if (!isSeriesType(type)) {
      videoId = "";
    } else if (
      season == null &&
      episode == null &&
      active.videoId !== "" &&
      watching.videoId === active.videoId &&
      active.season != null &&
      active.episode != null
    ) {
      season = active.season;
      episode = active.episode;
    }
  } else if (isCanonicalizableId(id) && imdb) {
    id = imdb;
    if (!isSeriesType(type)) {
      videoId = "";
    } else if (!imdbIdOf(videoId) && season != null && episode != null) {
      videoId = `${imdb}:${season}:${episode}`;
    }
  }

  return {
    type,
    id,
    videoId,
    season,
    episode,
    title: watching.name || heading.title,
    episodeTitle: season != null ? (watching.title ?? "") : "",
    description,
    poster: meta?.poster ?? "",
    background: meta?.background ?? "",
    logo: meta?.logo ?? "",
    source: stream ? partySource(stream) : null,
  };
}

// The stream as the party names it, so the others find it in their addons.
export function partySource(stream: Stream): PartySource {
  const hints = stream.behaviorHints;
  return {
    infoHash: stream.infoHash?.toLowerCase() ?? "",
    fileIdx: typeof stream.fileIdx === "number" ? stream.fileIdx : null,
    filename: hints?.filename ?? "",
    videoSize: typeof hints?.videoSize === "number" ? hints.videoSize : 0,
    bingeGroup: hints?.bingeGroup ?? "",
    addonId: "",
    name: (stream.name ?? "").trim(),
  };
}

// The link the host plays, for sharing: Go keeps only one others can open
// (not a torrent's loopback link).
export function sharedStream(source: Source, stream: Stream | undefined): SharedStream {
  return {
    mediaKey: "",
    url: source.url,
    headers: source.headers ?? {},
    responseHeaders: {},
    name: (stream?.name ?? "").trim(),
    description: stream?.description ?? stream?.title ?? "",
    addonName: "",
    addonId: "",
    addonLogo: "",
    filename: stream?.behaviorHints?.filename ?? "",
    videoSize:
      typeof stream?.behaviorHints?.videoSize === "number" ? stream.behaviorHints.videoSize : 0,
    bingeGroup: stream?.behaviorHints?.bingeGroup ?? "",
    sharedBy: "",
  };
}

// What the host's shared link is called in buttons and switcher rows.
export function sharedStreamLabel(shared: SharedStream): string {
  const by = shared.sharedBy.trim();
  return by ? t("{name}’s stream", { name: by }) : t("Host’s stream");
}

// Turns the host's shared link into the Source and Stream the player opens.
export function sharedToPlayback(shared: SharedStream): { source: Source; stream: Stream } {
  const hints = {
    ...(shared.filename && { filename: shared.filename }),
    ...(shared.videoSize > 0 && { videoSize: shared.videoSize }),
    ...(shared.bingeGroup && { bingeGroup: shared.bingeGroup }),
  };
  return {
    source: {
      url: shared.url,
      origin: shared.url,
      headers: shared.headers ?? {},
      userAgent: "",
      contentType: "",
      size: shared.videoSize,
    },
    stream: {
      name: shared.name || sharedStreamLabel(shared),
      url: shared.url,
      ...(shared.description && { description: shared.description }),
      ...(Object.keys(hints).length > 0 && { behaviorHints: hints }),
    },
  };
}

// Whether a ranked candidate (its primary stream or any deduplicated copy)
// matches the party host's file, so guests stay frame-aligned.
export function candidateMatchesParty(
  candidate: { stream: Stream; alternates: readonly { stream: Stream }[] },
  source: PartySource | null | undefined,
): boolean {
  if (!source) return false;
  return (
    matchesPartySource(candidate.stream, source) ||
    candidate.alternates.some((alt) => matchesPartySource(alt.stream, source))
  );
}

// Whether stream is the one the party's host plays: the same torrent (and
// file), else the same file name, else the same name from the same addon.
export function matchesPartySource(stream: Stream, source: PartySource | null): boolean {
  if (!source) return false;
  const hash = source.infoHash.trim().toLowerCase();
  const streamHash = stream.infoHash?.toLowerCase();
  if (hash && streamHash) {
    const index = source.fileIdx;
    const streamIndex = typeof stream.fileIdx === "number" ? stream.fileIdx : null;
    return hash === streamHash && (index == null || streamIndex == null || index === streamIndex);
  }
  const file = source.filename.trim().toLowerCase();
  const streamFile = stream.behaviorHints?.filename?.trim().toLowerCase();
  if (file && streamFile) return file === streamFile;
  const name = source.name.trim().toLowerCase();
  return name !== "" && source.addonId !== "" && (stream.name ?? "").trim().toLowerCase() === name;
}

export type PartyWatchContext = {
  meta?: Meta | undefined;
  season?: number | null | undefined;
  episode?: number | null | undefined;
  imdbId?: string | null | undefined;
  tmdbId?: number | null | undefined;
};

// Whether the party watches what target plays, allowing different catalog
// namespaces (e.g. "tmdb:40290" and "tt1694423") for the same title and
// episode.
export function partyWatches(
  party: PartyInfo | null | undefined,
  type: string,
  id: string,
  video: string,
  context?: PartyWatchContext,
): boolean {
  if (!party) return false;
  if (
    party.media.type.toLowerCase() === type.toLowerCase() &&
    party.media.id === id &&
    (party.media.videoId || party.media.id) === video
  ) {
    return true;
  }
  if (!sameContentKind(party.media.type, type)) return false;
  const localIds = titleIds({
    id,
    videoId: video,
    meta: context?.meta,
    imdbId: context?.imdbId,
    tmdbId: context?.tmdbId,
  });
  if (!sharesAnyId(partyTitleIds(party.media), localIds)) return false;
  if (!isSeriesType(party.media.type)) return true;
  if (party.media.videoId && party.media.videoId === video) return true;
  const localEpisode =
    findEpisode(context?.meta, video, id, context) ??
    episodeNumbersFromId(video, id) ??
    (context?.season != null && context?.episode != null
      ? { season: context.season, episode: context.episode }
      : undefined);
  const partyEpisode =
    party.media.season != null && party.media.episode != null
      ? { season: party.media.season, episode: party.media.episode }
      : episodeNumbersFromId(party.media.videoId, party.media.id);
  return (
    localEpisode !== undefined &&
    partyEpisode !== undefined &&
    localEpisode.season === partyEpisode.season &&
    localEpisode.episode === partyEpisode.episode
  );
}

// Whether partyMedia names the given episode of meta, even across catalog
// id namespaces (used for the player's "Play it" next-episode prompt).
export function samePartyEpisode(
  media: Media,
  meta: Meta,
  episode: Episode,
  extra?: { imdbId?: string | null | undefined; tmdbId?: number | null | undefined },
): boolean {
  if (!isSeriesType(media.type)) return false;
  const localIds = titleIds({
    id: meta.id,
    videoId: episode.id,
    meta,
    imdbId: extra?.imdbId,
    tmdbId: extra?.tmdbId,
  });
  if (!sharesAnyId(partyTitleIds(media), localIds)) return false;
  if (media.videoId && media.videoId === episode.id) return true;
  return media.season === episode.season && media.episode === episode.episode;
}

// The picker for what the party watches, to watch it with them.
export function partyTarget(media: Media): PlayTarget {
  return {
    type: media.type,
    id: media.id,
    title: media.title,
    ...(media.videoId && { videoId: media.videoId }),
    ...(media.season != null && { season: media.season }),
    ...(media.episode != null && { episode: media.episode }),
  };
}

export function useWatchWithParty() {
  const navigate = useNavigate();
  return (media: Media, replace = false) => {
    const target = partyTarget(media);
    void navigate({
      to: streamsPath,
      params: { type: target.type, id: target.id },
      search: streamsSearch({ video: target.videoId }),
      state: (state) => ({ ...state, play: target }),
      replace,
    });
  };
}

// Starts and leaves parties, updating the state query at once.
export function usePartyActions() {
  const queryClient = useQueryClient();
  const refresh = () => queryClient.invalidateQueries({ queryKey: partyQuery.queryKey });
  // Once in a party, or out of one by choice, there's none to go back to.
  const settled = () => void clearLastParty(queryClient);
  return {
    create: (media: Media) => Party.Create(media).then(settled).finally(refresh),
    join: (code: string) => Party.Join(code).then(settled).finally(refresh),
    leave: () => Party.Leave().then(settled).finally(refresh),
    end: () => Party.End().then(settled).finally(refresh),
  };
}

// Outside the player, what happens in the party shows as toasts: who came
// and went, the party moving on (with a way to follow it), and its end. The
// player shows these itself, and members' pauses and seeks only matter
// there.
export function usePartyToasts(onPlayer: () => boolean, add: (toast: PartyToast) => void) {
  const watchWithParty = useWatchWithParty();
  usePartyNotices((notice) => {
    if (onPlayer()) return;
    if (notice.kind === "action" || notice.kind === "locked" || notice.kind === "caught_up") return;
    const title = noticeText(notice);
    if (!title) return;
    const media = notice.media;
    add({
      title,
      type: notice.kind === "removed" ? "warning" : "info",
      ...(notice.kind === "media" &&
        media && {
          action: { label: t("Watch with the party"), run: () => watchWithParty(media) },
        }),
    });
  });
}

export type PartyToast = {
  title: string;
  type: "info" | "warning";
  action?: { label: string; run: () => void };
};

export { errorCode };
