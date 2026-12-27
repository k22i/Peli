import { QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import type { Profile } from "@bindings/store";
import { useHasAddonChannels } from "@/lib/addon-channels";
import { currentProfileQuery } from "@/lib/profile";
import { createQueryClient } from "@/lib/query";

const store = vi.hoisted(() => ({
  currentProfile: vi.fn<() => Promise<unknown>>(),
  visible: vi.fn<() => Promise<{ url: string; enabled: boolean }[]>>(),
}));

vi.mock("@bindings/store", () => ({
  Service: { CurrentProfile: store.currentProfile, VisibleAddons: store.visible },
}));

const url = "https://tv.example/manifest.json";

// As an IPTV addon's manifest answers.
const manifest = (catalogs: unknown[]) => ({
  id: "org.example.tv",
  name: "Example TV",
  version: "1.0.0",
  types: ["tv", "movie"],
  resources: ["catalog", "stream"],
  catalogs,
});

function serve(catalogs: unknown[]) {
  store.visible.mockResolvedValue([{ url, enabled: true }]);
  vi.stubGlobal(
    "fetch",
    vi.fn<() => Promise<Response>>(() => Promise.resolve(Response.json(manifest(catalogs)))),
  );
}

function has(profile: Partial<Profile>) {
  const client = createQueryClient();
  client.setQueryData(currentProfileQuery.queryKey, { id: 1, name: "Kevin", ...profile });
  const hook = renderHook(() => useHasAddonChannels(1), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    ),
  });
  return { ...hook, client };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("useHasAddonChannels", () => {
  it("is true with a tv catalog", async () => {
    serve([{ type: "tv", id: "live", name: "Live" }]);
    const { result } = has({});
    await waitFor(() => expect(result.current).toBe(true));
  });

  it("is false with only film catalogs, or a tv catalog that only searches", async () => {
    serve([
      { type: "movie", id: "top" },
      { type: "tv", id: "find", extra: [{ name: "search", isRequired: true }] },
    ]);
    const { result, client } = has({});
    await waitFor(() => expect(client.getQueryData(["addon-manifest", url])).toBeDefined());
    expect(result.current).toBe(false);
  });

  it("is false for a kids profile, asking nothing", async () => {
    serve([{ type: "tv", id: "live" }]);
    const { result } = has({ kids: true });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(result.current).toBe(false);
    expect(store.visible).not.toHaveBeenCalled();
  });

  it("never asks the store for the current profile", () => {
    serve([]);
    const client = createQueryClient();
    renderHook(() => useHasAddonChannels(0), {
      wrapper: ({ children }: { children: ReactNode }) => (
        <QueryClientProvider client={client}>{children}</QueryClientProvider>
      ),
    });
    expect(store.currentProfile).not.toHaveBeenCalled();
    expect(store.visible).not.toHaveBeenCalled();
  });
});
