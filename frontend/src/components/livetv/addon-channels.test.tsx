import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type * as Router from "@tanstack/react-router";
import { AddonChannels } from "@/components/livetv/addon-channels";
import { ToastProvider } from "@/components/ui/toast";
import { currentProfileQuery } from "@/lib/profile";
import { createQueryClient } from "@/lib/query";
import { deviceSettings, profileSettings } from "@/test/fixtures";

const mocks = vi.hoisted(() => ({
  addons: () => Promise.resolve([{ url: "https://tv.example/manifest.json", enabled: true }]),
  navigate: vi.fn<(to: { to: string; state: (state: object) => object }) => Promise<void>>(),
  resolve: vi.fn<(request: { url: string }) => Promise<unknown>>(),
  load: vi.fn<(source: unknown, options: object) => Promise<void>>(),
}));

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<typeof Router>()),
  useNavigate: () => mocks.navigate,
}));
vi.mock("@bindings/streams", () => ({ Service: { Resolve: mocks.resolve } }));
vi.mock("@bindings/player", () => ({ Service: { Load: mocks.load } }));

vi.mock("@bindings/store", async () => {
  const fixtures = await import("@/test/fixtures");
  return {
    Service: {
      CurrentProfile: () => Promise.resolve({ id: 1, name: "Kevin" }),
      VisibleAddons: mocks.addons,
      Addons: mocks.addons,
      ProfileSettings: () => Promise.resolve(fixtures.profileSettings()),
      DeviceSettings: () => Promise.resolve(fixtures.deviceSettings()),
    },
  };
});

const manifest = {
  id: "org.example.tv",
  name: "Example TV",
  version: "1.0.0",
  types: ["tv"],
  resources: ["catalog", "stream"],
  catalogs: [{ type: "tv", id: "live", name: "Live" }],
};

const channel = { id: "ex:news", type: "tv", name: "News 24", posterShape: "square" };

// As an IPTV addon answers: links, and a YouTube one Peli can't play.
const streams = [
  { name: "YouTube", ytId: "abc" },
  { name: "HD", url: "https://cdn.example/hd.m3u8" },
  { name: "SD", url: "https://cdn.example/sd.m3u8" },
];

const source = (link: string) => ({ url: link, origin: link, headers: {} });

beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn<(link: string) => Promise<Response>>((link) =>
      Promise.resolve(
        Response.json(
          link.includes("/stream/")
            ? { streams }
            : link.includes("/catalog/")
              ? { metas: [channel] }
              : manifest,
        ),
      ),
    ),
  );
  mocks.navigate.mockResolvedValue();
  mocks.load.mockResolvedValue();
  mocks.resolve.mockImplementation((request) => Promise.resolve(source(request.url)));
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

async function pick() {
  const client = createQueryClient();
  client.setQueryData(currentProfileQuery.queryKey, { id: 1, name: "Kevin" });
  client.setQueryData(["profile-settings", 1], profileSettings());
  client.setQueryData(["device-settings"], deviceSettings());
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>
        <AddonChannels profileId={1} />
      </ToastProvider>
    </QueryClientProvider>,
  );
  await userEvent.click(await screen.findByRole("button", { name: /News 24/ }));
}

describe("AddonChannels", () => {
  it("plays the first stream that resolves as a live channel, keeping nothing", async () => {
    await pick();
    await waitFor(() => expect(mocks.navigate).toHaveBeenCalled());
    const [{ to, state }] = mocks.navigate.mock.calls[0]!;
    expect(to).toBe("/player");
    expect(state({})).toEqual({
      player: {
        title: "News 24",
        source: source("https://cdn.example/hd.m3u8"),
        live: { channelId: "", group: "", addon: true },
      },
    });
    expect(mocks.load.mock.calls[0]![1]).not.toHaveProperty("watching.contentId");
    expect(mocks.resolve).toHaveBeenCalledTimes(1);
  });

  it("falls back to the next stream", async () => {
    mocks.resolve.mockRejectedValueOnce(new Error("unreachable"));
    await pick();
    await waitFor(() => expect(mocks.load).toHaveBeenCalled());
    expect(mocks.load.mock.calls[0]![0]).toEqual(source("https://cdn.example/sd.m3u8"));
  });

  it("says the channel is unavailable when none resolves", async () => {
    mocks.resolve.mockRejectedValue(new Error("unreachable"));
    await pick();
    expect(await screen.findByText("Channel unavailable")).toBeInTheDocument();
    expect(mocks.resolve).toHaveBeenCalledTimes(2);
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(mocks.load).not.toHaveBeenCalled();
  });
});
