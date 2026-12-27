import { describe, expect, it } from "vite-plus/test";

import { castMedia } from "@/lib/cast";
import { idleState } from "@/lib/player";

const track = (id: number, type: string, codec: string, lang = "") => ({
  id,
  type,
  codec,
  lang,
  title: "",
  default: false,
  selected: true,
  secondary: false,
  external: false,
  forced: false,
  hearingImpaired: false,
});
const state = {
  ...idleState,
  position: 42,
  tracks: [track(1, "video", "hevc"), track(1, "audio", "eac3"), track(1, "sub", "ass", "eng")],
};
const source = {
  url: "",
  origin: "",
  headers: {},
  userAgent: "",
  contentType: "",
  size: 0,
};
const subtitle = (key: string, code: string) => ({
  key,
  code,
  language: code,
  url: `https://subs.test/${key}.srt`,
  name: "",
  addon: "",
});

describe("castMedia", () => {
  it("sends a download as a file address, named after its file", () => {
    const media = castMedia({
      source: { ...source, url: "/Films/What? 100% #1.mkv", origin: "download:7" },
      state,
      title: "What?",
    });
    expect(media.url).toBe("file:///Films/What%3F%20100%25%20%231.mkv");
    expect(media.filename).toBe("What? 100% #1.mkv");
    expect(media).toMatchObject({ torrent: false, videoCodec: "hevc", audioCodec: "eac3" });
    expect(media.startAt).toBe(42);
  });

  it("keeps a header link's headers, and follows the subtitles shown", () => {
    const media = castMedia({
      source: {
        ...source,
        url: "https://cdn.test/a/The%20Film.mp4?token=x",
        origin: "https://addon.test/play",
        headers: { Referer: "https://addon.test/" },
        userAgent: "Stremio",
        contentType: "video/mp4",
      },
      state,
      title: "The Film",
      subtitles: [subtitle("fr", "fr"), subtitle("en", "en")],
    });
    expect(media).toMatchObject({
      url: "https://cdn.test/a/The%20Film.mp4?token=x",
      headers: { Referer: "https://addon.test/" },
      userAgent: "Stremio",
      contentType: "video/mp4",
      filename: "The Film.mp4",
    });
    // The track inside the file is English: an addon's English one goes.
    expect(media.subtitles).toEqual([
      { url: "https://subs.test/en.srt", language: "en", label: "English", on: true },
    ]);
  });

  it("marks a torrent, and sends no subtitles when none show", () => {
    const media = castMedia({
      source: { ...source, url: "http://127.0.0.1:1/film.mkv", origin: "magnet:?xt=urn:btih:a" },
      state: { ...state, tracks: [] },
      title: "Film",
      subtitles: [subtitle("en", "en")],
    });
    expect(media.torrent).toBe(true);
    expect(media.subtitles).toEqual([]);
  });
});
