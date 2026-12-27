import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CancellablePromise } from "@wailsio/runtime";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { type Link, Service as Links } from "@bindings/links";
import { type LastParty, Service as Party } from "@bindings/party";
import type { Profile } from "@bindings/store";
import { partyState } from "@/test/fixtures";
import { renderApp } from "@/test/render-app";

// peli:// links and going back to a party (ADR-0070), through the whole app:
// the root mounts the handler and the Join page shows what arrived.
const mocks = vi.hoisted(() => ({ current: vi.fn<() => Promise<Profile>>() }));

vi.mock("@bindings/store", () => ({
  Service: {
    Profiles: () => mocks.current().then((p) => [p]),
    CurrentProfile: mocks.current,
    Addons: () => Promise.resolve([]),
    VisibleAddons: () => Promise.resolve([]),
    CatalogVisible: () => Promise.resolve(true),
    HomeLayout: () => Promise.resolve(null),
    Collections: () => Promise.resolve([]),
    Library: () => Promise.resolve([]),
    LastWatched: () => Promise.resolve({}),
    ContinueWatching: () => Promise.resolve([]),
    TitleWatched: () => Promise.resolve([]),
    TitleProgress: () => Promise.resolve([]),
  },
}));

const kevin = { id: 1, name: "Kevin" } as Profile;

const promise = <T,>(value: T) =>
  new CancellablePromise<T>((resolve) => {
    resolve(value);
  });

const pending = (link: Link) =>
  vi.mocked(Links.TakePending).mockImplementationOnce(() => promise<Link | null>(link));

const lastParty: LastParty = { code: "GHJKLM", title: "Heat", at: 1 };

const field = () => screen.findByRole<HTMLInputElement>("textbox", { name: "Party code" });

beforeEach(() => {
  mocks.current.mockResolvedValue(kevin);
  vi.mocked(Links.TakePending)
    .mockReset()
    .mockImplementation(() => promise<Link | null>(null));
  vi.mocked(Party.State).mockImplementation(() =>
    promise({ unavailable: "", busy: false, party: null }),
  );
  vi.mocked(Party.LastParty)
    .mockReset()
    .mockImplementation(() => promise<LastParty | null>(null));
  vi.mocked(Party.ForgetLastParty).mockClear();
  vi.mocked(Party.Join).mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => new Response("", { status: 503 })),
  );
});

describe("peli:// links", () => {
  it("waits until a profile is in use", async () => {
    pending({ kind: "party", code: "ABCDEF" });
    const { router } = await renderApp("/welcome", { shell: false });
    await screen.findAllByRole("heading");
    expect(Links.TakePending).not.toHaveBeenCalled();

    await router.navigate({ to: "/" });
    expect((await field()).value).toBe("ABC DEF");
  });

  it("fills in a party's code without joining, and keeps it out of the address", async () => {
    pending({ kind: "party", code: "ABCDEF" });
    const { router } = await renderApp("/");
    expect((await field()).value).toBe("ABC DEF");
    expect(router.state.location.href).toBe("/party");
    await waitFor(() => expect(Party.Preview).toHaveBeenCalledWith("ABCDEF"));
    expect(Party.Join).not.toHaveBeenCalled();
  });

  it("takes the code out of a pasted message", async () => {
    await renderApp("/party");
    await userEvent.click(await field());
    await userEvent.paste("Join my watch party with code ghj klm\npeli://party/GHJKLM");
    expect((await field()).value).toBe("GHJ KLM");
  });

  it("opens a title on its episode's season", async () => {
    pending({ kind: "title", type: "series", id: "tt0903747", videoId: "tt0903747:3:2" });
    const { router } = await renderApp("/");
    await waitFor(() =>
      expect(router.state.location.href).toBe("/title/series/tt0903747?season=3"),
    );
  });

  it("doesn't open another profile's title in a kids profile", async () => {
    mocks.current.mockResolvedValue({ ...kevin, kids: true });
    pending({ kind: "title", type: "movie", id: "tt0111161", profileId: 2 });
    const { router } = await renderApp("/");
    expect(await screen.findByText("That link is for another profile.")).toBeTruthy();
    expect(router.state.location.pathname).toBe("/");
  });

  it("asks before switching when already in a party", async () => {
    vi.mocked(Party.State).mockImplementation(() => promise(partyState()));
    pending({ kind: "party", code: "GHJKLM" });
    await renderApp("/");
    expect(
      await screen.findByText("You’re already in a watch party. Switch to GHJ KLM?"),
    ).toBeTruthy();
    expect(Party.Join).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Switch" }));
    await waitFor(() => expect(Party.Join).toHaveBeenCalledWith("GHJKLM"));
  });
});

describe("going back to a party", () => {
  beforeEach(() => {
    vi.mocked(Party.LastParty).mockImplementation(() => promise<LastParty | null>(lastParty));
  });

  it("says so once after launch, and joins on Go back", async () => {
    const { router } = await renderApp("/");
    expect(await screen.findByText("You were in a watch party")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "Go back" }));
    await waitFor(() => expect(Party.Join).toHaveBeenCalledWith("GHJKLM"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/party"));
  });

  it("offers it on the Join page until dismissed", async () => {
    const { router } = await renderApp("/party");
    const card = await screen.findByRole("region", { name: "Go back to Heat" });
    await userEvent.click(within(card).getByRole("button", { name: "Dismiss" }));
    expect(Party.ForgetLastParty).toHaveBeenCalled();
    expect(screen.queryByRole("region", { name: "Go back to Heat" })).toBeNull();

    await router.navigate({ to: "/" });
    await router.navigate({ to: "/party" });
    await field();
    expect(screen.queryByRole("region", { name: "Go back to Heat" })).toBeNull();
    expect(Party.Join).not.toHaveBeenCalled();
  });

  it("is not offered to a kids profile", async () => {
    mocks.current.mockResolvedValue({ ...kevin, kids: true });
    await renderApp("/party");
    await field();
    expect(screen.queryByText("You were in a watch party")).toBeNull();
    expect(screen.queryByRole("region", { name: "Go back to Heat" })).toBeNull();
    expect(Party.LastParty).not.toHaveBeenCalled();
  });
});
