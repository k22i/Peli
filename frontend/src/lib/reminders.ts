import { useQuery, useQueryClient, queryOptions, type QueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { Service as Notify, type Reminder } from "@bindings/notify";
import {
  Service as Store,
  type LibraryItem,
  type Progress,
  type WatchedItem,
} from "@bindings/store";
import { profilesQuery } from "@/lib/account";
import type { LoadedAddon } from "@/lib/addon-protocol";
import {
  calendarDays,
  calendarShows,
  dayKey,
  scheduleByDay,
  type CalendarShow,
} from "@/lib/calendar";
import { finishedProgressQuery } from "@/lib/continue-watching";
import { useLoadedAddons } from "@/lib/home";
import { libraryQuery } from "@/lib/library";
import { profileSettingsQuery } from "@/lib/settings";
import { allWatchedQuery } from "@/lib/surprise";
import { cachedTitleMeta, titleMetaQuery, type Episode } from "@/lib/title";

// New-episode notifications (ADR-0069): the frontend works out what airs when
// from the same details the Upcoming view shows, words each reminder, and
// hands Go the whole list for the profile.

// The system may change the answer behind our back (its settings), so it is
// asked again whenever the app comes back.
export const notifyPermissionQuery = queryOptions({
  queryKey: ["notify-permission"],
  queryFn: () => Notify.Permission(),
  refetchOnWindowFocus: "always",
});

const msPerHour = 3_600_000;
const msPerDay = 24 * msPerHour;
// A release given as a date alone is no time of day, so the reminder shows in
// the morning.
const morningHour = 9;
// How old a show's details may be before they are asked for again. Without it
// every launch would ask every addon about every show.
const staleAfterMs = 12 * msPerHour;
// The first fetch waits for the app to settle, and the rest are spaced out.
const firstFetchMs = 10_000;
const betweenFetchesMs = 2000;
// Details arrive one by one; this gathers them into one Schedule.
const settleMs = 3000;

// When a release time should notify: a real time as it is; a date ("2026-12-30",
// or its midnight UTC) at 9:00 local on that date. The UTC date is the one the
// addon named, which west of Greenwich is not the local date of the instant.
export function reminderTime(released: string): number {
  const airs = Date.parse(released);
  if (airs % msPerDay !== 0) return airs;
  const date = new Date(airs);
  return new Date(
    date.getUTCFullYear(),
    date.getUTCMonth(),
    date.getUTCDate(),
    morningHour,
  ).getTime();
}

export type Wording = { spoilers: boolean; locked: boolean };

// What a PIN-locked profile's reminders say: they show on the lock screen.
const lockedText = { title: "Peli", body: "A new episode is out" };

function reminderText(show: string, episodes: readonly Episode[], wording: Wording) {
  if (wording.locked) return lockedText;
  const [first] = episodes;
  if (!first || episodes.length > 1) {
    return { title: show, body: `${episodes.length} new episodes` };
  }
  const code = `S${first.season} E${first.episode}`;
  // Cinemeta calls an unnamed episode "TBA".
  const name = wording.spoilers || /^tba$/i.test(first.title ?? "") ? "" : first.title;
  return { title: show, body: name ? `${code} · ${name}` : code };
}

export type ReminderOptions = Wording & {
  now?: number;
  watched?: readonly WatchedItem[];
  finished?: readonly Progress[];
};

// One reminder for each show and day with unwatched episodes still to come in
// the next four weeks, soonest first.
export function buildReminders(
  shows: readonly CalendarShow[],
  { now = Date.now(), watched = [], finished = [], ...wording }: ReminderOptions,
): Reminder[] {
  const seen = new Set(
    [...watched, ...finished].map((e) => `${e.contentId}:${e.season}:${e.episode}`),
  );
  const today = new Date(now);
  const day = (offset: number) =>
    new Date(today.getFullYear(), today.getMonth(), today.getDate() + offset).getTime();
  const until = day(calendarDays);
  // A day wider each side than what is kept: a date-only release falls on a
  // different local day in the calendar than the one it notifies on.
  const days = scheduleByDay(shows, dayKey(day(-1)), dayKey(until));

  const groups = new Map<string, { show: CalendarShow; at: number; episodes: Episode[] }>();
  for (const entries of days.values()) {
    for (const entry of entries) {
      for (const episode of entry.episodes) {
        const { contentId } = entry.item;
        const at = reminderTime(episode.released!);
        if (at <= now || at >= until) continue;
        if (seen.has(`${contentId}:${episode.season}:${episode.episode}`)) continue;
        const id = `${contentId}:${dayKey(at)}`;
        const group = groups.get(id);
        if (!group) groups.set(id, { show: entry, at, episodes: [episode] });
        else {
          group.at = Math.min(group.at, at);
          group.episodes.push(episode);
        }
      }
    }
  }

  return [...groups]
    .map(([id, { show, at, episodes }]) => {
      const { title, body } = reminderText(show.item.name, episodes, wording);
      const { contentType, contentId } = show.item;
      return { id, title, body, at, contentType, contentId, videoId: episodes[0]!.id };
    })
    .toSorted(bySoonest);
}

const bySoonest = (a: Reminder, b: Reminder) => a.at - b.at || a.id.localeCompare(b.id);

// What is kept between launches, per profile: the list last built, and when
// each show's details were last known. A show whose details aren't at hand
// (offline, dropped from the cache) keeps its reminders from here instead of
// losing them. It names shows, so it lives in the store, not localStorage.
type Kept = Wording & { checked: Record<string, number>; reminders: Reminder[] };
type KeptByProfile = Record<string, Kept | undefined>;

const keptCacheKey = "reminders";

// Read once, then held here. A cache that can't be read keeps nothing.
const keptQuery = queryOptions({
  queryKey: ["reminders-kept"],
  queryFn: async (): Promise<KeptByProfile> => {
    try {
      return JSON.parse((await Store.CacheGet(keptCacheKey)) || "{}");
    } catch {
      return {};
    }
  },
  staleTime: Number.POSITIVE_INFINITY,
  gcTime: Number.POSITIVE_INFINITY,
});

async function storeKept(all: string) {
  try {
    if (all === "{}") await Store.CacheDelete(keptCacheKey);
    else await Store.CacheSet(keptCacheKey, all);
  } catch {
    // Still held in memory for this run.
  }
}

// Puts, or with undefined drops, a profile's entry; written only on a change.
// Nothing before the read is done, or it would overwrite the other profiles'.
function writeKept(client: QueryClient, profileId: number, kept: Kept | undefined) {
  const all = client.getQueryData(keptQuery.queryKey);
  if (!all) return;
  const next = { ...all, [profileId]: kept };
  const json = JSON.stringify(next);
  if (json === JSON.stringify(all)) return;
  client.setQueryData(keptQuery.queryKey, next);
  void storeKept(json);
}

// Reminders worded under other settings are of no use, so they're ignored.
function readKept(client: QueryClient, profileId: number, wording: Wording): Kept {
  const kept = client.getQueryData(keptQuery.queryKey)?.[profileId];
  if (kept?.spoilers === wording.spoilers && kept.locked === wording.locked) return kept;
  return { ...wording, checked: {}, reminders: [] };
}

// A profile that was deleted or signed out is never synced again, so its
// reminders would go on arriving: what was kept says whom to clear.
function useClearRemovedProfiles(keptRead: boolean) {
  const client = useQueryClient();
  const profiles = useQuery(profilesQuery).data;
  useEffect(() => {
    if (!profiles || !keptRead) return;
    const known = new Set(profiles.map((profile) => String(profile.id)));
    for (const [id, kept] of Object.entries(client.getQueryData(keptQuery.queryKey) ?? {})) {
      if (!kept || known.has(id)) continue;
      // The entry stays if Go refuses, to be tried again.
      Notify.Schedule(Number(id), [])
        .then(() => writeKept(client, Number(id), undefined))
        .catch(() => {});
    }
  }, [client, profiles, keptRead]);
}

const cached = (client: QueryClient, addons: readonly LoadedAddon[], item: LibraryItem) =>
  cachedTitleMeta(client, addons, item.contentType, item.contentId);

// Keeps the system's new-episode notifications in step with the profile's
// library (ADR-0069). Renders nothing; mounted per profile.
export function ReminderSync({ profileId, locked }: { profileId: number; locked: boolean }) {
  const client = useQueryClient();
  const keptRead = useQuery(keptQuery).data !== undefined;
  useClearRemovedProfiles(keptRead);
  const settings = useQuery(profileSettingsQuery(profileId)).data;
  const enabled = settings?.episodeNotifications === true;
  const permission = useQuery({ ...notifyPermissionQuery, enabled }).data;
  const on = enabled && permission === "granted";
  const library = useQuery({ ...libraryQuery(profileId), enabled: on }).data;
  const watched = useQuery({ ...allWatchedQuery(profileId), enabled: on }).data;
  const finished = useQuery({ ...finishedProgressQuery(profileId), enabled: on }).data;
  const { addons, loading } = useLoadedAddons(on ? profileId : 0);
  const spoilers = settings?.hideSpoilers === true;

  const shows = on ? calendarShows(library ?? []) : [];
  const ready = Boolean(on && !loading && library && watched && finished);
  const showsKey = shows.map((item) => item.contentId).join("\n");
  const addonsKey = addons.map((addon) => addon.url).join("\n");

  // Both only re-render: when cached details change, and hourly, as days pass.
  const [, setRevision] = useState(0);
  const [hour, setHour] = useState(0);
  useEffect(() => {
    if (!on) return undefined;
    let settling: ReturnType<typeof setTimeout> | undefined;
    const unsubscribe = client.getQueryCache().subscribe((event) => {
      if (event.query.queryKey[0] !== "addon-meta") return;
      if (
        event.type !== "added" &&
        !(event.type === "updated" && event.action.type === "success")
      ) {
        return;
      }
      clearTimeout(settling);
      settling = setTimeout(() => setRevision((n) => n + 1), settleMs);
    });
    const hourly = setInterval(() => setHour((n) => n + 1), msPerHour);
    return () => {
      unsubscribe();
      clearTimeout(settling);
      clearInterval(hourly);
    };
  }, [client, on]);

  // The last list Go took, so an identical one isn't sent again.
  const sent = useRef("");
  const send = useEffectEvent((reminders: Reminder[]) => {
    const list = `${profileId}:${JSON.stringify(reminders)}`;
    if (list === sent.current) return;
    sent.current = list;
    Notify.Schedule(profileId, reminders).catch(() => {
      // Tried again at the next change.
      if (sent.current === list) sent.current = "";
    });
  });

  const sync = useEffectEvent(() => {
    if (settings && !enabled) {
      writeKept(client, profileId, undefined);
      send([]);
      return;
    }
    if (!ready || !keptRead || !library || !watched || !finished) return;
    const wording = { spoilers, locked };
    const kept = readKept(client, profileId, wording);
    const checked: Kept["checked"] = {};
    const loaded: CalendarShow[] = [];
    const missing = new Set<string>();
    let unknown = false;
    for (const item of shows) {
      const id = item.contentId;
      const details = cached(client, addons, item);
      if (details.initialData) {
        loaded.push({ item, meta: details.initialData.meta });
        checked[id] = details.initialDataUpdatedAt;
      } else {
        missing.add(id);
        const last = kept.checked[id];
        if (last === undefined) unknown = true;
        else checked[id] = last;
      }
    }
    const now = Date.now();
    const reminders = [
      ...buildReminders(loaded, { ...wording, now, watched, finished }),
      ...kept.reminders.filter((r) => missing.has(r.contentId) && r.at > now),
    ].toSorted(bySoonest);
    // Nothing to show only because details aren't in yet: leave what the
    // system has.
    if (reminders.length === 0 && unknown) return;
    writeKept(client, profileId, { ...wording, checked, reminders });
    send(reminders);
  });

  // After every render: it renders when the library, a setting, the cached
  // details or the hour change, and an identical list isn't sent twice.
  useEffect(() => {
    sync();
  });

  // Asks for the details that are missing or old, one at a time. Offline,
  // nothing is asked, so nothing is marked as checked.
  const fetchStale = useEffectEvent(async (signal: AbortSignal) => {
    const wait = (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    await wait(firstFetchMs);
    let failed = false;
    for (const item of shows) {
      if (signal.aborted || !navigator.onLine || addons.length === 0) break;
      const wording = { spoilers, locked };
      const last =
        cached(client, addons, item).initialDataUpdatedAt ??
        readKept(client, profileId, wording).checked[item.contentId] ??
        0;
      if (Date.now() - last < staleAfterMs) continue;
      try {
        // One at a time on purpose.
        // oxlint-disable-next-line no-await-in-loop
        await client.fetchQuery(titleMetaQuery(addons, item.contentType, item.contentId));
      } catch {
        // No addon answered for it: known to be unavailable, for now.
        const kept = readKept(client, profileId, wording);
        const checked = { ...kept.checked, [item.contentId]: Date.now() };
        writeKept(client, profileId, { ...kept, checked });
        failed = true;
      }
      // oxlint-disable-next-line no-await-in-loop
      await wait(betweenFetchesMs);
    }
    // A failure changes no cached details, so nothing else would look again.
    if (failed && !signal.aborted) sync();
  });

  // Starts over when what there is to fetch changes.
  const fetchKey = ready && keptRead ? [profileId, hour, showsKey, addonsKey].join("\n") : "";
  useEffect(() => {
    if (!fetchKey) return undefined;
    const controller = new AbortController();
    void fetchStale(controller.signal);
    return () => controller.abort();
  }, [fetchKey]);

  return null;
}
