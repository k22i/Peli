import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render } from "@testing-library/react";
import { CancellablePromise } from "@wailsio/runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Service as Notify } from "@bindings/notify";
import type { LibraryItem } from "@bindings/store";
import { metaQuery, type Meta } from "@/lib/addon-protocol";
import cinemetaManifest from "@/lib/addon-protocol/fixtures/cinemeta/manifest.json";
import { parseManifest } from "@/lib/addon-protocol/parse";
import type { CalendarShow } from "@/lib/calendar";
import { libraryQuery } from "@/lib/library";
import { buildReminders, ReminderSync } from "@/lib/reminders";
import { profileSettingsQuery } from "@/lib/settings";
import { profileSettings } from "@/test/fixtures";

const addons = vi.hoisted(() => ({ list: [] as unknown[] }));
vi.mock("@/lib/home", () => ({
  useLoadedAddons: () => ({ addons: addons.list, loading: false }),
}));

const cache = vi.hoisted(() => new Map<string, string>());
vi.mock("@bindings/store", () => ({
  Service: {
    ProfileSettings: () => new Promise(() => {}),
    Library: () => new Promise(() => {}),
    CacheGet: async (key: string) => cache.get(key) ?? "",
    CacheSet: async (key: string, value: string) => void cache.set(key, value),
    CacheDelete: async (key: string) => void cache.delete(key),
    Profiles: () => Promise.resolve([{ id: 1 }]),
    Watched: () => Promise.resolve([]),
    FinishedProgress: () => Promise.resolve([]),
  },
}));

// Noon, so "today" has a past and a future whatever the time zone.
const now = new Date(2026, 11, 27, 12).getTime();
const item: LibraryItem = { contentId: "tt1", contentType: "series", name: "The Show", addedAt: 0 };
const video = (episode: number, released: string, title = `Name ${episode}`) => ({
  id: `tt1:2:${episode}`,
  season: 2,
  episode,
  title,
  released,
});
const local = (day: number, hour: number) => new Date(2026, 11, day, hour).toISOString();
const meta = (...videos: ReturnType<typeof video>[]): Meta => ({
  id: "tt1",
  type: "series",
  name: "The Show",
  videos,
});
const show = (...videos: ReturnType<typeof video>[]): CalendarShow => ({
  item,
  meta: meta(...videos),
});
const plain = { now, spoilers: false, locked: false };
const scheduled = () => vi.mocked(Notify.Schedule).mock.calls;

describe("buildReminders", () => {
  it("names one episode, and counts several on a day", () => {
    const reminders = buildReminders(
      [show(video(4, local(28, 20)), video(5, local(29, 20)), video(6, local(29, 21)))],
      plain,
    );
    expect(reminders.map((r) => [r.id, r.title, r.body, r.videoId])).toEqual([
      ["tt1:2026-12-28", "The Show", "S2 E4 · Name 4", "tt1:2:4"],
      ["tt1:2026-12-29", "The Show", "2 new episodes", "tt1:2:5"],
    ]);
  });

  it("leaves out the episode's name with spoilers hidden", () => {
    const [reminder] = buildReminders([show(video(4, local(28, 20)))], {
      ...plain,
      spoilers: true,
    });
    expect(reminder?.body).toBe("S2 E4");
  });

  it("names no show for a locked profile", () => {
    const [reminder] = buildReminders([show(video(4, local(28, 20)))], { ...plain, locked: true });
    expect(`${reminder?.title} ${reminder?.body}`).toBe("Peli A new episode is out");
  });

  it("shows a date at 9:00 that day and a time at that time", () => {
    const reminders = buildReminders(
      [show(video(1, "2026-12-30"), video(2, "2027-01-02T00:00:00.000Z"), video(3, local(31, 22)))],
      plain,
    );
    expect(reminders.map((r) => r.at)).toEqual([
      new Date(2026, 11, 30, 9).getTime(),
      new Date(2026, 11, 31, 22).getTime(),
      new Date(2027, 0, 2, 9).getTime(),
    ]);
  });

  it("leaves out what has aired, is watched or is beyond four weeks", () => {
    const reminders = buildReminders(
      [
        show(
          video(1, local(27, 8)),
          video(2, local(28, 8)),
          video(3, local(29, 8)),
          video(4, "2027-02-01"),
        ),
      ],
      {
        ...plain,
        watched: [{ contentId: "tt1", contentType: "series", season: 2, episode: 2, watchedAt: 0 }],
      },
    );
    expect(reminders.map((r) => r.videoId)).toEqual(["tt1:2:3"]);
  });
});

describe("ReminderSync", () => {
  const url = "https://cinemeta.example/manifest.json";
  let client: QueryClient;

  beforeEach(() => {
    vi.useFakeTimers({ now });
    cache.clear();
    addons.list = [{ url, manifest: parseManifest(cinemetaManifest) }];
    client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    vi.mocked(Notify.Permission).mockImplementation(() => CancellablePromise.resolve("granted"));
    vi.mocked(Notify.Schedule).mockClear();
  });
  afterEach(() => {
    vi.useRealTimers();
    client.clear();
  });

  const settings = (episodeNotifications: boolean) =>
    client.setQueryData(
      profileSettingsQuery(1).queryKey,
      profileSettings({ episodeNotifications }),
    );
  const start = async () => {
    client.setQueryData(libraryQuery(1).queryKey, [item]);
    render(
      <QueryClientProvider client={client}>
        <ReminderSync profileId={1} locked={false} />
      </QueryClientProvider>,
    );
    await act(() => vi.advanceTimersByTimeAsync(100));
  };
  const cacheMeta = () =>
    client.setQueryData(metaQuery(url, "series", "tt1").queryKey, {
      meta: meta(video(4, local(28, 20))),
    });
  it("schedules once, and clears when turned off", async () => {
    settings(true);
    cacheMeta();
    await start();
    expect(scheduled()).toHaveLength(1);
    expect(scheduled()[0]?.[1]?.map((r) => r.id)).toEqual(["tt1:2026-12-28"]);

    await act(() => vi.advanceTimersByTimeAsync(3_600_000));
    expect(scheduled()).toHaveLength(1);

    await act(async () => {
      settings(false);
      await vi.advanceTimersByTimeAsync(100);
    });
    expect(scheduled().at(-1)).toEqual([1, []]);
  });

  it("clears the reminders of a profile that is gone", async () => {
    const kept = { spoilers: false, locked: false, checked: {}, reminders: [] };
    cache.set("reminders", JSON.stringify({ 1: kept, 7: kept }));
    settings(false);
    await start();
    expect(scheduled()).toContainEqual([7, []]);
    expect(cache.get("reminders") ?? "").not.toContain('"7"');
  });

  it("leaves the schedule alone while details haven't loaded", async () => {
    settings(true);
    addons.list = [];
    await start();
    expect(scheduled()).toHaveLength(0);
  });

  it("keeps a show's reminders when its details are gone", async () => {
    settings(true);
    cacheMeta();
    await start();
    const first = scheduled()[0]?.[1];
    client.removeQueries({ queryKey: ["addon-meta"] });
    addons.list = [];
    vi.mocked(Notify.Schedule).mockClear();

    await start();
    expect(scheduled()[0]?.[1]).toEqual(first);
  });

  it("schedules nothing without permission", async () => {
    vi.mocked(Notify.Permission).mockImplementation(() => CancellablePromise.resolve("denied"));
    settings(true);
    cacheMeta();
    await start();
    expect(scheduled()).toHaveLength(0);
  });
});
