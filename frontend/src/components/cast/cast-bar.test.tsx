import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vite-plus/test";

import { Service as Cast, type Media, type State } from "@bindings/cast";
import { CastBar } from "@/components/cast/cast-bar";
import { castStateQuery, idleCast, useCastActions } from "@/lib/cast";

const playing: State = {
  ...idleCast,
  status: "playing",
  device: { id: "tv", kind: "chromecast", name: "Living room", model: "" },
  title: "Film",
  position: 100,
  duration: 600,
};

function show(state: State) {
  const client = new QueryClient();
  client.setQueryData(castStateQuery.queryKey, state);
  return render(
    <QueryClientProvider client={client}>
      <CastBar />
    </QueryClientProvider>,
  );
}

describe("CastBar", () => {
  it("is not there while nothing casts", () => {
    show(idleCast);
    expect(screen.queryByRole("region")).toBeNull();
  });

  it("controls the TV", async () => {
    show(playing);
    expect(screen.getByRole("status").textContent).toBe("Playing on Living room");
    await userEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(Cast.Pause).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(Cast.Resume).toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Forward 10 seconds" }));
    expect(Cast.Seek).toHaveBeenLastCalledWith(110);
    await userEvent.click(screen.getByRole("button", { name: "Back 10 seconds" }));
    expect(Cast.Seek).toHaveBeenLastCalledWith(100);
    await userEvent.click(screen.getByRole("button", { name: "Mute" }));
    expect(Cast.SetMuted).toHaveBeenCalledWith(true);
    screen.getByRole("slider", { name: "Seek" }).focus();
    await userEvent.keyboard("{ArrowRight}");
    expect(Cast.Seek).toHaveBeenLastCalledWith(110);
    await userEvent.click(screen.getByRole("button", { name: "Stop playing on the TV" }));
    expect(Cast.Stop).toHaveBeenCalled();
  });

  it("says what went wrong and sends it again from where the TV got to", async () => {
    const media: Media = {
      url: "https://example.test/film.mp4",
      headers: null,
      userAgent: "",
      contentType: "",
      filename: "",
      videoCodec: "",
      audioCodec: "",
      torrent: false,
      title: "Film",
      subtitle: "",
      poster: "",
      startAt: 5,
      subtitles: [],
      watching: null,
    };
    await useCastActions().play("tv", media);
    show({ ...playing, status: "error", error: "lost" });
    expect(screen.getByRole("alert").textContent).toBe("The connection to the TV dropped.");
    expect(screen.queryByRole("slider")).toBeNull();
    vi.mocked(Cast.Play).mockClear();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(Cast.Play).toHaveBeenCalledWith("tv", { ...media, startAt: 100 });
  });
});
