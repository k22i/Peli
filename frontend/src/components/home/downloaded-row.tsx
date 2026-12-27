import { Link } from "@tanstack/react-router";
import { ChevronRight } from "lucide-react";

import type { Progress, WatchedItem } from "@bindings/store";
import { PosterCard } from "@/components/media/cards";
import { Row, rowLinkClassName } from "@/components/media/row";
import { statusOf, type Download } from "@/lib/downloads";
import { homeRowLimit } from "@/lib/home";
import { t } from "@/lib/i18n";
import { usePlay } from "@/lib/playback";
import { menuTitle } from "@/lib/title-actions";

export type FinishedDownloadsOptions = {
  watched?: readonly WatchedItem[] | undefined;
  progress?: readonly Progress[] | undefined;
};

const episodeRank = (download: Download) => [download.season || 0, download.episode || 0] as const;

const byEpisodeAsc = (a: Download, b: Download) => {
  const [sa, ea] = episodeRank(a);
  const [sb, eb] = episodeRank(b);
  return sa - sb || ea - eb || a.createdAt - b.createdAt;
};

// What Home's "Downloaded" row shows: finished downloads, deduplicated to one
// card per series (picking the next unwatched or in-progress downloaded
// episode in ascending S/E order so a downloaded season doesn't crowd out
// movies or other shows), ordered by most recently finished first, ten at most
// (homeRowLimit, as a catalog row, #113).
export function finishedDownloads(
  downloads: readonly Download[],
  options: FinishedDownloadsOptions = {},
): Download[] {
  const done = downloads.filter((download) => statusOf(download) === "done");
  if (done.length === 0) return [];

  const watchedKeys = new Set<string>();
  for (const mark of options.watched ?? []) {
    const ep = mark.season != null && mark.episode != null ? `${mark.season}:${mark.episode}` : "";
    watchedKeys.add(`${mark.contentId}|${ep}`);
  }
  const inProgressByVideo = new Set((options.progress ?? []).map((entry) => entry.videoId));
  const isWatched = (download: Download) => {
    const ep = download.season > 0 ? `${download.season}:${download.episode}` : "";
    return watchedKeys.has(`${download.contentId}|${ep}`);
  };

  // Group series episodes by contentId; films stay individual entries.
  const groups = new Map<string, { items: Download[]; latestAt: number }>();
  for (const download of done) {
    const key = download.season > 0 ? `series:${download.contentId}` : `item:${download.id}`;
    const at = download.doneAt || download.updatedAt;
    const group = groups.get(key);
    if (group) {
      group.items.push(download);
      if (at > group.latestAt) group.latestAt = at;
    } else {
      groups.set(key, { items: [download], latestAt: at });
    }
  }

  return [...groups.values()]
    .toSorted((a, b) => b.latestAt - a.latestAt)
    .map(({ items }) => {
      if (items.length === 1) return items[0]!;
      const ordered = items.toSorted(byEpisodeAsc);
      return (
        ordered.find((item) => inProgressByVideo.has(item.videoId)) ??
        ordered.find((item) => !isWatched(item)) ??
        ordered[0]!
      );
    })
    .slice(0, homeRowLimit);
}

// "S1 · E2" under an episode's title, as Continue watching says it; a film's
// card has no second line.
const downloadedMeta = (download: Download) =>
  download.season > 0
    ? t("S{season} · E{episode}", { season: download.season, episode: download.episode })
    : undefined;

// Home's "Downloaded" row (#85, ADR-0064, part 9): the titles this device
// holds, played through usePlay, which asks Go for the local file before it
// resolves anything (part 5). The cards open the title's menu as every other
// row's do, and "See all" opens the Downloads view.
export function DownloadedRow({ downloads }: { downloads: readonly Download[] }) {
  const play = usePlay();
  return (
    <Row
      title={t("Downloaded")}
      action={
        <Link to="/library" search={{ view: "downloads" }} className={rowLinkClassName}>
          {t("See all")}
          <ChevronRight aria-hidden />
        </Link>
      }
      items={downloads}
      getKey={(download) => download.id}
      card="poster"
      renderItem={(download) => (
        <PosterCard
          title={download.name}
          meta={downloadedMeta(download)}
          src={download.poster || undefined}
          menu={menuTitle({
            id: download.contentId,
            type: download.contentType,
            name: download.name,
            poster: download.poster || undefined,
          })}
          onClick={() =>
            play({
              type: download.contentType,
              id: download.contentId,
              title: download.name,
              videoId: download.videoId,
            })
          }
        />
      )}
    />
  );
}
