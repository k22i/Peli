import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { Check, ChevronLeft, Download, Eye, ListVideo, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";

import { Connection } from "@bindings/syncer";
import { useArtworkDevice } from "@/components/media/artwork";
import { sheetSurface } from "@/components/player/panel-controls";
import { StreamChoices, StreamStatus, type Refresh } from "@/components/player/stream-switcher";
import { useStreamChoices } from "@/components/streams/stream-choices";
import { Spinner } from "@/components/ui/spinner";
import type { Meta } from "@/lib/addon-protocol";
import { sharper, viaProxy } from "@/lib/artwork-url";
import { downloadsQuery, playableQuery, statusOf, type Playable } from "@/lib/downloads";
import { haptic } from "@/lib/haptics";
import { t } from "@/lib/i18n";
import { formatTime } from "@/lib/player";
import { isIOS } from "@/lib/platform";
import { profileKnown } from "@/lib/profile";
import type { Candidate } from "@/lib/ranking";
import { useSpoilers } from "@/lib/spoilers";
import { useConnection } from "@/lib/sync";
import {
  episodeCode,
  episodes as episodesOf,
  isAired,
  seasonLabel,
  seasons as seasonsOf,
  titleProgressQuery,
  titleState,
  titleWatchedQuery,
  type Episode,
} from "@/lib/title";
import { cn } from "@/lib/utils";

// The in-player Episodes sheet: lists the series' seasons and episodes in a
// floating right-side glass panel (shared by desktop and touch). Picking a
// downloaded episode plays it directly in-session; otherwise, when autoplay is
// on it resolves and loads the top pick inline (falling back to the stream
// list on failure), and when autoplay is off it drills into that episode's
// ranked streams inside the same sheet so the current episode keeps playing
// until a stream is picked.
export function EpisodesSheet({
  open,
  profileId,
  meta,
  playing,
  autoplay = false,
  status,
  onPlayDownload,
  onPickStream,
  onAbort,
  onClose,
}: {
  open: boolean;
  profileId: number;
  meta: Meta;
  // The episode playing's id.
  playing: string;
  // Profile's autoplayTopPick: play the top ranked stream directly on click.
  autoplay?: boolean;
  // Opening/failed status for an episode switch.
  status: { text: string; failed?: string } | undefined;
  onPlayDownload: (episode: Episode, playable: Playable) => void;
  onPickStream: (
    episode: Episode,
    candidate: Candidate,
    names: ReadonlyMap<string, string>,
    refresh: Refresh,
  ) => void;
  onAbort: () => void;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <EpisodesSheetBody
      profileId={profileId}
      meta={meta}
      playing={playing}
      autoplay={autoplay}
      status={status}
      onPlayDownload={onPlayDownload}
      onPickStream={onPickStream}
      onAbort={onAbort}
      onClose={onClose}
    />
  );
}

function EpisodesSheetBody({
  profileId,
  meta,
  playing,
  autoplay,
  status,
  onPlayDownload,
  onPickStream,
  onAbort,
  onClose,
}: {
  profileId: number;
  meta: Meta;
  playing: string;
  autoplay: boolean;
  status: { text: string; failed?: string } | undefined;
  onPlayDownload: (episode: Episode, playable: Playable) => void;
  onPickStream: (
    episode: Episode,
    candidate: Candidate,
    names: ReadonlyMap<string, string>,
    refresh: Refresh,
  ) => void;
  onAbort: () => void;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const device = useArtworkDevice();
  const offline = useConnection() === Connection.Offline;
  const list = useMemo(() => episodesOf(meta), [meta]);
  const all = useMemo(() => seasonsOf(list), [list]);
  const current = list.find((episode) => episode.id === playing);
  const [season, setSeason] = useState(current?.season ?? all[0] ?? 1);
  const shown = useMemo(() => list.filter((episode) => episode.season === season), [list, season]);
  // Step 2: browsing streams for a chosen episode inside this sheet.
  const [selected, setSelected] = useState<Episode>();
  // Inline autoplay: finding the top pick for a clicked episode when
  // autoplayTopPick is enabled. If it fails to open, drop into Step 2 so the
  // user sees the error and can choose another stream.
  const [autoplaying, setAutoplaying] = useState<Episode>();
  const viewing = selected ?? (autoplaying && status?.failed ? autoplaying : undefined);
  const activeAutoplay = autoplaying && !status?.failed ? autoplaying : undefined;

  const spoilers = useSpoilers(profileId);
  const marks = useQuery(titleWatchedQuery(profileId, meta.id)).data ?? [];
  const progress = useQuery(titleProgressQuery(profileId, meta.id)).data ?? [];
  const state = titleState(meta, marks, progress);
  const downloads = useQuery({
    ...downloadsQuery(profileId),
    enabled: profileKnown(profileId),
  }).data;
  const downloadedIds = useMemo(() => {
    const ids = new Set<string>();
    for (const entry of downloads ?? []) {
      if (entry.contentId === meta.id && statusOf(entry) === "done") ids.add(entry.videoId);
    }
    return ids;
  }, [downloads, meta.id]);

  const hidden = (episode: Episode) =>
    episode.id !== playing &&
    spoilers.hidden(episode.id, state.watched(episode), state.progress(episode) !== undefined);
  const hiddenShown = shown.filter((episode) => episode.thumbnail && hidden(episode));

  const sheet = useRef<HTMLDialogElement>(null);
  const swipe = useRef<{ id: number; x0: number; y0: number; locked: boolean } | undefined>(
    undefined,
  );
  const [dragX, setDragX] = useState(0);

  // Focus and scroll the currently playing episode into view on open, and
  // keep focus inside the sheet when stepping between episodes and streams.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const target = viewing
        ? sheet.current?.querySelector<HTMLElement>("button")
        : (sheet.current?.querySelector<HTMLElement>("[aria-current=true]") ??
          sheet.current?.querySelector<HTMLElement>("button"));
      if (!viewing) target?.scrollIntoView?.({ block: "nearest" });
      target?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [viewing]);

  // Esc steps back from an episode's stream list to episodes, then closes the
  // sheet — handled on window so it works even if focus moved to document.body.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (viewing) {
        onAbort();
        setSelected(undefined);
        setAutoplaying(undefined);
      } else {
        onAbort();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [viewing, onAbort, onClose]);

  const backToEpisodes = () => {
    onAbort();
    setSelected(undefined);
    setAutoplaying(undefined);
  };

  const openStreamsFor = (episode: Episode) => {
    onAbort();
    setAutoplaying(undefined);
    setSelected(episode);
  };

  const pickEpisode = (episode: Episode) => {
    if (episode.id === playing) {
      onClose();
      return;
    }
    const openOnline = () => {
      if (autoplay && !offline) {
        onAbort();
        setSelected(undefined);
        setAutoplaying(episode);
      } else {
        openStreamsFor(episode);
      }
    };
    if (!profileKnown(profileId) || !downloadedIds.has(episode.id)) {
      openOnline();
      return;
    }
    void queryClient
      .fetchQuery(playableQuery(profileId, episode.id))
      .catch(() => null)
      .then((playable) => {
        if (playable) onPlayDownload(episode, playable);
        else openOnline();
      });
  };

  const endSwipe = (commit: boolean) => {
    const currentDrag = dragX;
    swipe.current = undefined;
    setDragX(0);
    if (commit && currentDrag >= 80) {
      haptic("light");
      onClose();
    }
  };

  const selectedProgress = viewing ? state.progress(viewing) : undefined;

  return (
    <dialog
      ref={sheet}
      open
      aria-label={t("Episodes")}
      style={
        dragX > 0
          ? { transform: `translateX(${dragX}px)`, transition: "none" }
          : { transition: "transform 200ms ease-out" }
      }
      onPointerDown={(event) => {
        if (event.pointerType === "mouse") return;
        swipe.current = {
          id: event.pointerId,
          x0: event.clientX,
          y0: event.clientY,
          locked: false,
        };
      }}
      onPointerMove={(event) => {
        const s = swipe.current;
        if (!s || s.id !== event.pointerId) return;
        const dx = event.clientX - s.x0;
        const dy = event.clientY - s.y0;
        if (!s.locked) {
          if (Math.hypot(dx, dy) < 12) return;
          if (dx > 0 && dx > Math.abs(dy) * 1.5) s.locked = true;
          else {
            swipe.current = undefined;
            return;
          }
        }
        setDragX(Math.max(0, dx));
      }}
      onPointerUp={(event) => {
        if (swipe.current?.id === event.pointerId) endSwipe(true);
      }}
      onPointerCancel={(event) => {
        if (swipe.current?.id === event.pointerId) endSwipe(false);
      }}
      className={cn(
        "dark absolute top-[max(0.75rem,env(safe-area-inset-top))] bottom-[max(0.75rem,env(safe-area-inset-bottom))] start-auto end-[max(0.75rem,env(safe-area-inset-right))] z-20 m-0 flex h-auto max-h-none max-w-none flex-col overflow-hidden rounded-[1.75rem] border-0 p-0 text-foreground transition-[width] duration-200 [--spacing-page:--spacing(3)]",
        viewing ? "w-[min(32rem,calc(100%-1.5rem))]" : "w-[min(25rem,calc(100%-1.5rem))]",
        sheetSurface,
        "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-6 motion-safe:duration-300",
      )}
    >
      {viewing ? (
        <>
          <header className="flex shrink-0 items-center gap-1.5 ps-2.5 pe-2 pt-2.5 pb-1">
            <button
              type="button"
              aria-label={t("Back to episodes")}
              onClick={backToEpisodes}
              className="grid size-10 shrink-0 place-items-center rounded-full text-white/80 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-5"
            >
              <ChevronLeft />
            </button>
            <div className="flex min-w-0 flex-1 flex-col">
              <p className="text-[0.6875rem] font-[650] text-white/55 tnum">
                {episodeCode(viewing)}
              </p>
              <h2 className="truncate text-[0.9375rem] leading-tight font-[650] text-white">
                {viewing.title || t("Episode {number}", { number: viewing.episode })}
              </h2>
            </div>
            <button
              type="button"
              aria-label={t("Close")}
              onClick={() => {
                onAbort();
                onClose();
              }}
              className="grid size-10 shrink-0 place-items-center rounded-full text-white/75 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4.5"
            >
              <X />
            </button>
          </header>
          <p className="shrink-0 px-5 pb-2.5 text-small text-white/60">
            {selectedProgress && selectedProgress.position > 0
              ? t("Resumes at {time}.", { time: formatTime(selectedProgress.position / 1000) })
              : t("Starts from the beginning.")}
          </p>
          {status && (
            <div className="shrink-0 px-5 pb-2.5">
              <StreamStatus status={status} />
            </div>
          )}
          <div className="flex min-h-0 flex-1 flex-col">
            <StreamChoices
              key={viewing.id}
              profileId={profileId}
              contentType={meta.type}
              contentId={meta.id}
              videoId={viewing.id}
              title={meta.name}
              onPick={(candidate, names, refresh) =>
                onPickStream(viewing, candidate, names, refresh)
              }
              onPickDownload={(playable) => onPlayDownload(viewing, playable)}
            />
          </div>
        </>
      ) : (
        <>
          <header className="flex h-13 shrink-0 items-center gap-2 ps-5 pe-2">
            <h2 className="min-w-0 flex-1 truncate text-[1rem] font-[650] text-white">
              {t("Episodes")}
            </h2>
            <button
              type="button"
              aria-label={t("Close")}
              onClick={() => {
                onAbort();
                onClose();
              }}
              className="grid size-10 shrink-0 place-items-center rounded-full text-white/75 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4.5"
            >
              <X />
            </button>
          </header>
          {activeAutoplay && (
            <AutoplayEpisode
              key={activeAutoplay.id}
              profileId={profileId}
              meta={meta}
              episode={activeAutoplay}
              status={status}
              onReady={(candidate, names, refresh) =>
                onPickStream(activeAutoplay, candidate, names, refresh)
              }
              onChoose={() => openStreamsFor(activeAutoplay)}
              onCancel={() => {
                onAbort();
                setAutoplaying(undefined);
              }}
            />
          )}
          {!activeAutoplay && status && (
            <div className="shrink-0 px-5 pb-2.5">
              <StreamStatus status={status} />
            </div>
          )}
          {all.length > 1 && (
            <fieldset className="no-scrollbar m-0 flex min-w-0 shrink-0 gap-1.5 overflow-x-auto border-0 px-4 pt-0 pb-2.5">
              <legend className="sr-only">{t("Seasons")}</legend>
              {all.map((each) => (
                <button
                  key={each}
                  type="button"
                  aria-pressed={each === season}
                  onClick={() => setSeason(each)}
                  className={cn(
                    "h-8 shrink-0 rounded-full px-3 text-[0.8125rem] font-[600] whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                    each === season
                      ? "bg-white text-black"
                      : "bg-white/10 text-white/80 hover:bg-white/16 hover:text-white",
                  )}
                >
                  {seasonLabel(each)}
                </button>
              ))}
            </fieldset>
          )}
          {hiddenShown.length > 0 && (
            <div className="flex shrink-0 justify-end px-4 pb-1.5">
              <button
                type="button"
                onClick={() => {
                  for (const episode of hiddenShown) spoilers.reveal(episode.id);
                }}
                className="flex h-8 items-center gap-1.5 rounded-full bg-white/10 px-3 text-[0.8125rem] font-[600] text-white/80 outline-none hover:bg-white/16 hover:text-white focus-visible:ring-2 focus-visible:ring-ring"
              >
                <Eye aria-hidden className="size-4" />
                {t("Reveal pictures")}
              </button>
            </div>
          )}
          <VirtualizedEpisodeList
            episodes={shown}
            playing={playing}
            autoplay={autoplay}
            device={device}
            state={state}
            downloadedIds={downloadedIds}
            hidden={hidden}
            onPick={pickEpisode}
            onOpenStreams={openStreamsFor}
          />
        </>
      )}
    </dialog>
  );
}

// Virtualized episode rows inside the in-player sheet: long-running anime
// seasons can exceed 1,000 episodes, and keeping all thumbnails mounted while
// libmpv is decoding risks iOS WebContent jetsam kills.
function VirtualizedEpisodeList({
  episodes,
  playing,
  autoplay,
  device,
  state,
  downloadedIds,
  hidden,
  onPick,
  onOpenStreams,
}: {
  episodes: readonly Episode[];
  playing: string;
  autoplay: boolean;
  device: ReturnType<typeof useArtworkDevice>;
  state: ReturnType<typeof titleState>;
  downloadedIds: ReadonlySet<string>;
  hidden: (episode: Episode) => boolean;
  onPick: (episode: Episode) => void;
  onOpenStreams: (episode: Episode) => void;
}) {
  const [scroller, setScroller] = useState<HTMLDivElement | null>(null);
  // No React Compiler in this app: nothing here is memoized behind its back.
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: episodes.length,
    getScrollElement: () => scroller,
    estimateSize: () => 84,
    // Nothing laid out (jsdom, a hidden page): keep the estimate and viewport fallback.
    measureElement: (element) => element.getBoundingClientRect().height || 84,
    observeElementRect: (instance, cb) => {
      const el = instance.scrollElement;
      if (!el) return undefined;
      const report = () => {
        const rect = el.getBoundingClientRect();
        cb({
          width: rect.width || window.innerWidth || 400,
          height: rect.height || window.innerHeight || 800,
        });
      };
      report();
      if (typeof ResizeObserver === "undefined") return undefined;
      const observer = new ResizeObserver(report);
      observer.observe(el);
      return () => observer.disconnect();
    },
    overscan: isIOS() ? 2 : 4,
    initialRect: { width: 0, height: 800 },
  });

  return (
    <div
      ref={setScroller}
      className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2.5 pb-3"
    >
      <ul className="relative" style={{ height: virtualizer.getTotalSize() }}>
        {virtualizer.getVirtualItems().map((row) => {
          const episode = episodes[row.index]!;
          const now = episode.id === playing;
          const watched = !now && state.watched(episode);
          const entry = !now ? state.progress(episode) : undefined;
          const share =
            entry && entry.duration > 0
              ? Math.min(100, Math.max(2, (entry.position / entry.duration) * 100))
              : undefined;
          const isDownloaded = downloadedIds.has(episode.id);
          const aired = isAired(episode);
          const isHidden = hidden(episode);
          return (
            <li
              key={episode.id}
              data-index={row.index}
              ref={virtualizer.measureElement}
              className="group/ep absolute inset-x-0 top-0 flex items-center gap-1"
              style={{ transform: `translateY(${row.start}px)` }}
            >
              <button
                type="button"
                aria-current={now || undefined}
                onClick={() => onPick(episode)}
                className={cn(
                  "flex min-w-0 flex-1 items-center gap-3 rounded-2xl p-2 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                  now ? "bg-white/10 ring-1 ring-white/12" : "hover:bg-white/8 active:bg-white/10",
                  !aired && !now && "opacity-55",
                )}
              >
                <span className="relative aspect-video w-28 shrink-0 overflow-hidden rounded-xl bg-white/8">
                  {episode.thumbnail && (
                    <img
                      decoding="async"
                      src={viaProxy(sharper(episode.thumbnail, "landscape", device))}
                      alt=""
                      loading="lazy"
                      className={cn(
                        "absolute inset-0 size-full object-cover",
                        isHidden && "scale-110 blur-lg",
                      )}
                      onError={(event) => {
                        event.currentTarget.hidden = true;
                      }}
                    />
                  )}
                  {watched && (
                    <span
                      aria-label={t("Watched")}
                      className="absolute top-1.5 right-1.5 grid size-5 place-items-center rounded-full bg-black/75 text-white"
                    >
                      <Check aria-hidden className="size-3" strokeWidth={3} />
                    </span>
                  )}
                  {isDownloaded && (
                    <span
                      aria-label={t("Downloaded")}
                      className="absolute right-1.5 bottom-1.5 grid size-5 place-items-center rounded-full bg-black/75 text-white"
                    >
                      <Download aria-hidden className="size-3" />
                    </span>
                  )}
                  {share !== undefined && (
                    <span aria-hidden className="absolute inset-x-0 bottom-0 h-1 bg-white/25">
                      <span className="block h-full bg-[#ffb547]" style={{ width: `${share}%` }} />
                    </span>
                  )}
                </span>
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="flex items-center gap-1.5 text-[0.6875rem] font-[650] text-white/55 tnum">
                    <span>{episodeCode(episode)}</span>
                    {now && <span className="text-[#ffc46b]">{t("Playing")}</span>}
                    {!aired && !now && <span>{t("Upcoming")}</span>}
                  </span>
                  <span className="line-clamp-2 text-[0.875rem] leading-snug font-[600] text-white">
                    {episode.title || t("Episode {number}", { number: episode.episode })}
                  </span>
                  {episode.overview && !isHidden && (
                    <span className="line-clamp-1 text-[0.75rem] text-white/50">
                      {episode.overview}
                    </span>
                  )}
                </span>
              </button>
              {autoplay && !now && (
                <button
                  type="button"
                  aria-label={t("Choose stream for {episode}", { episode: episodeCode(episode) })}
                  title={t("Choose stream")}
                  onClick={() => onOpenStreams(episode)}
                  className="grid size-9 shrink-0 place-items-center rounded-full text-white/55 outline-none transition-colors hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4"
                >
                  <ListVideo />
                </button>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

// Inline autoplay for an episode clicked when autoplayTopPick is on: asks the
// addons via useStreamChoices and hands the top ranked pick to the player,
// or drops into the stream list if nothing was found.
function AutoplayEpisode({
  profileId,
  meta,
  episode,
  status,
  onReady,
  onChoose,
  onCancel,
}: {
  profileId: number;
  meta: Meta;
  episode: Episode;
  status: { text: string; failed?: string } | undefined;
  onReady: (candidate: Candidate, names: ReadonlyMap<string, string>, refresh: Refresh) => void;
  onChoose: () => void;
  onCancel: () => void;
}) {
  const { answered, view, names, refresh } = useStreamChoices(
    profileId,
    meta.type,
    meta.id,
    episode.id,
    meta.name,
  );
  const fired = useRef(false);
  useEffect(() => {
    if (!answered || fired.current) return;
    fired.current = true;
    if (view.top) onReady(view.top, names, refresh);
    else onChoose();
  }, [answered, view.top, names, refresh, onReady, onChoose]);

  return (
    <div className="mx-4 mb-2.5 flex items-center gap-2.5 rounded-2xl border border-white/10 bg-white/8 px-3.5 py-2.5">
      <Spinner className="size-4 shrink-0 text-white" />
      <p className="min-w-0 flex-1 truncate text-small text-white">
        {status?.text ||
          t("Finding the best stream for {episode}…", { episode: episodeCode(episode) })}
      </p>
      <button
        type="button"
        onClick={onChoose}
        className="shrink-0 rounded-full bg-white/12 px-2.5 py-1 text-xs font-[600] text-white outline-none hover:bg-white/20 focus-visible:ring-2 focus-visible:ring-ring"
      >
        {t("Streams")}
      </button>
      <button
        type="button"
        aria-label={t("Cancel")}
        onClick={onCancel}
        className="grid size-7 shrink-0 place-items-center rounded-full text-white/65 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
      >
        <X />
      </button>
    </div>
  );
}
