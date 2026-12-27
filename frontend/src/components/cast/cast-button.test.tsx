import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CancellablePromise } from "@wailsio/runtime";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { Service as Cast, type Media } from "@bindings/cast";
import { CastButton } from "@/components/cast/cast-button";
import { castDevicesQuery, castStateQuery, idleCast } from "@/lib/cast";
import { partyQuery } from "@/lib/party";

// The bindings' promises; Supports and Devices answer at once here.
const answer = <T,>(value: T) => CancellablePromise.resolve(value);

const tv = { id: "tv", kind: "chromecast", name: "Living room", model: "Chromecast" };
const airplay = { id: "airplay", kind: "airplay", name: "AirPlay", model: "" };
const film: Media = {
  url: "https://example.test/film.mkv",
  headers: null,
  userAgent: "",
  contentType: "",
  filename: "film.mkv",
  videoCodec: "hevc",
  audioCodec: "eac3",
  torrent: false,
  title: "Film",
  subtitle: "",
  poster: "",
  startAt: 90,
  subtitles: [],
  watching: null,
};

function show({ media = film, devices = [tv, airplay], party = false } = {}) {
  vi.mocked(Cast.Devices).mockReturnValue(answer({ looking: true, devices }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(castStateQuery.queryKey, idleCast);
  client.setQueryData(castDevicesQuery.queryKey, { looking: true, devices });
  if (party) client.setQueryData<object>(partyQuery.queryKey, { party: {} });
  const onStarted = vi.fn<() => void>();
  render(
    <QueryClientProvider client={client}>
      <CastButton media={() => media} onStarted={onStarted} />
    </QueryClientProvider>,
  );
  return { client, onStarted };
}

const open = () => userEvent.click(screen.getByRole("button", { name: "Play on a TV" }));

beforeEach(() => {
  vi.mocked(Cast.Supports).mockImplementation(() => answer({ ok: true, reason: "", sure: true }));
});

describe("CastButton", () => {
  it("plays the media on the picked TV, then tells the player", async () => {
    const { onStarted } = show();
    await open();
    expect(Cast.Look).toHaveBeenCalledWith(true);
    await userEvent.click(await screen.findByRole("button", { name: /Living room/ }));
    expect(Cast.Play).toHaveBeenCalledWith("tv", film);
    expect(onStarted).toHaveBeenCalledOnce();
    expect(Cast.Look).toHaveBeenLastCalledWith(false);
  });

  it("keeps the player going until AirPlay has taken it", async () => {
    const { client, onStarted } = show();
    await open();
    await userEvent.click(await screen.findByRole("button", { name: /AirPlay/ }));
    act(() => {
      client.setQueryData(castStateQuery.queryKey, {
        ...idleCast,
        status: "connecting",
        device: airplay,
      });
    });
    expect(onStarted).not.toHaveBeenCalled();
    act(() => {
      client.setQueryData(castStateQuery.queryKey, {
        ...idleCast,
        status: "loading",
        device: airplay,
      });
    });
    await vi.waitFor(() => expect(onStarted).toHaveBeenCalledOnce());
  });

  it("says why a TV can't play the file, and doesn't", async () => {
    vi.mocked(Cast.Supports).mockImplementation((kind) =>
      answer(
        kind === "chromecast"
          ? { ok: false, reason: "format", sure: true }
          : { ok: true, reason: "", sure: false },
      ),
    );
    show();
    await open();
    const row = await screen.findByRole("button", { name: /can’t play this file’s format/ });
    expect(row.getAttribute("aria-disabled")).toBe("true");
    await userEvent.click(row);
    expect(Cast.Play).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /AirPlay.*May not play on this TV/ })).toBeTruthy();
  });

  it("says what to check while no TV is found", async () => {
    show({ devices: [] });
    await open();
    expect(screen.getByText("Looking for TVs…")).toBeTruthy();
    expect(screen.getByText(/on the same Wi-Fi as this computer/)).toBeTruthy();
  });

  it("shows why a failed pick failed and keeps the player going", async () => {
    vi.mocked(Cast.Play).mockImplementationOnce(() =>
      CancellablePromise.reject(new Error("cast", { cause: { code: "unreachable" } })),
    );
    const { onStarted } = show();
    await open();
    await userEvent.click(await screen.findByRole("button", { name: /Living room/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("doesn’t answer");
    expect(onStarted).not.toHaveBeenCalled();
  });

  it.each([
    ["a torrent", { media: { ...film, torrent: true } }, /Torrent streams can’t play/],
    ["a watch party", { party: true }, /in a watch party/],
  ])("offers no TV for %s and says why", async (_, options, why) => {
    show(options);
    await open();
    expect(screen.getByText(why)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Living room/ })).toBeNull();
    expect(Cast.Look).not.toHaveBeenCalledWith(true);
  });
});
