import { useQueries } from "@tanstack/react-query";
import { useVirtualizer } from "@tanstack/react-virtual";
import { RotateCcw } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";

import { Chip, ChipRail } from "@/components/media/chip";
import { viaProxy } from "@/lib/artwork-url";
import { locale, t } from "@/lib/i18n";
import {
  blocksFor,
  canCatchUp,
  catchUpDaysOf,
  clockLabel,
  daySpans,
  guideQuery,
  guideRange,
  isOnNow,
  offsetOf,
  slotsOf,
  usePlayCatchUp,
  usePlayChannel,
  type Channel,
  type GuideBlock,
  type Programme,
} from "@/lib/livetv";
import { isIOS } from "@/lib/platform";
import { useCurrentProfile } from "@/lib/profile";
import { cn } from "@/lib/utils";

import { GuideDetails } from "./guide-details";

// A half hour is 180 px: a programme's length reads at a glance, and an hour
// fits a title and its times.
const pxPerMinute = 6;
const rowHeight = 64;
const headerHeight = 40;
// 13 rem, as the corner cell and the channel column are.
const channelColumn = 208;
// A long playlist's guide is asked for a chunk of rows at a time: 500
// channels' programmes at once is far too much to parse and hold.
const chunkRows = 40;
// How far back the first scroll puts the current time, so what's on now is
// readable from the left edge.
const leadInMs = 15 * 60_000;

// The guide view of /live (W6): every channel in the chip that's on, one row
// each, against a time axis. The grid is its own scroll container in both
// directions, which keeps the time header at its top and the channel column at
// its left; the rows are virtualized, so a long playlist opens at once.
export function GuideGrid({
  channels,
  group,
}: {
  // The channels of the chip that's on, in order: one row each.
  channels: readonly Channel[];
  // The chip's group value, handed to playChannel for channel up and down.
  group: string;
}) {
  const profileId = useCurrentProfile().id ?? 0;
  const play = usePlayChannel();
  const replay = usePlayCatchUp();
  const scrollRef = useRef<HTMLElement>(null);
  // When the view opened is fixed, and so the axis: the first scroll puts that
  // time near the left edge. Only channels that keep more days of catch-up
  // (another chip's) move its start.
  const [openedAt] = useState(Date.now);
  // What the guide asks for from the start: now onwards. The past, for
  // catch-up, is asked for a day at a time as it scrolls into view.
  const [ahead] = useState(() => guideRange(openedAt));
  const days = catchUpDaysOf(channels);
  const from = days > 0 ? guideRange(openedAt, days).from : ahead.from;
  const range = { from, to: ahead.to };
  // The local day at the left edge, which the day chips follow.
  const [viewDay, setViewDay] = useState(() => dayOf(openedAt));
  const [now, setNow] = useState(openedAt);
  // The programme a click opened the details for; none while it's closed.
  const [details, setDetails] = useState<{ programme: Programme; channel: Channel }>();
  const width = offsetOf(range.to, range.from, pxPerMinute);
  // Horizontal window in px for pruning offscreen programme buttons (full 36 h
  // would mount ~1,200-2,400 buttons at once). Quantized to 360 px steps so
  // scrolling horizontally only re-renders occasionally.
  const [horizWindow, setHorizWindow] = useState<{ left: number; right: number } | null>(null);

  // The blocks and the now line move on while the view is open, though the
  // axis does not.
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(timer);
  }, []);

  // No React Compiler in this app: nothing here is memoized behind its back.
  // oxlint-disable-next-line react/incompatible-library
  const virtualizer = useVirtualizer({
    count: channels.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => rowHeight,
    overscan: isIOS() ? 3 : 8,
    initialRect: { width: 0, height: window.innerHeight },
  });

  // Where the axis started when it was last drawn, to hold the view still when
  // it starts earlier or later.
  const drawnFrom = useRef<number>(undefined);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const previous = drawnFrom.current;
    drawnFrom.current = from;
    element.scrollLeft = Math.max(
      0,
      previous === undefined
        ? offsetOf(openedAt - leadInMs, from, pxPerMinute)
        : element.scrollLeft + offsetOf(previous, from, pxPerMinute),
    );
  }, [openedAt, from]);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return undefined;
    const step = 360;
    const buffer = 720;
    const syncWindow = () => {
      // Read by the blocks' padding, so a title that began off to the left
      // stays in view without a render per scrolled pixel.
      element.style.setProperty("--guide-scroll", `${element.scrollLeft}px`);
      const edge = from + (element.scrollLeft / pxPerMinute) * 60_000;
      setViewDay(Math.min(dayOf(edge + leadInMs), dayOf(openedAt)));
      const vw = element.clientWidth;
      if (vw <= 0) return;
      const quantLeft = Math.floor(element.scrollLeft / step) * step;
      const next = { left: Math.max(0, quantLeft - buffer), right: quantLeft + vw + buffer };
      setHorizWindow((prev) =>
        prev && prev.left === next.left && prev.right === next.right ? prev : next,
      );
    };
    syncWindow();
    element.addEventListener("scroll", syncWindow, { passive: true });
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncWindow);
    observer?.observe(element);
    return () => {
      element.removeEventListener("scroll", syncWindow);
      observer?.disconnect();
    };
  }, [openedAt, from]);

  const ids = useMemo(() => channels.map((channel) => channel.id), [channels]);
  // Only the chunks of row the virtualizer has mounted are asked for, so
  // scrolling down a long playlist fetches the next chunk, not the whole
  // guide.
  const chunks = [
    ...new Set(virtualizer.getVirtualItems().map((item) => Math.floor(item.index / chunkRows))),
  ];
  // The days before now that are on screen: each is a query of its own.
  const timeAt = (px: number) => from + (px / pxPerMinute) * 60_000;
  const spans = [
    ahead,
    ...(horizWindow
      ? daySpans(from, ahead.from).filter(
          (span) => span.to > timeAt(horizWindow.left) && span.from < timeAt(horizWindow.right),
        )
      : []),
  ];
  const results = useQueries({
    queries: chunks.flatMap((chunk) =>
      spans.map((span) =>
        guideQuery(
          profileId,
          ids.slice(chunk * chunkRows, chunk * chunkRows + chunkRows),
          span.from,
          span.to,
        ),
      ),
    ),
  });

  // Each channel's programmes by start (one that runs over midnight answers
  // two days), and which chunks have answered: a channel with an empty guide
  // only says so once its chunk has loaded, never while it's still on its way.
  const programmesByChannel = new Map<string, Map<number, Programme>>();
  const answeredChunks = new Set(chunks);
  results.forEach((result, index) => {
    const chunk = chunks[Math.floor(index / spans.length)];
    if (chunk === undefined) return;
    if (result.data === undefined) {
      answeredChunks.delete(chunk);
      return;
    }
    // Go's list fields reach the frontend as nullable.
    for (const guide of result.data) {
      let programmes = programmesByChannel.get(guide.channelId);
      if (!programmes) programmesByChannel.set(guide.channelId, (programmes = new Map()));
      for (const programme of guide.programmes ?? []) programmes.set(programme.start, programme);
    }
  });

  // Today, Yesterday and so on, as far back as the axis goes.
  const chips: number[] = [];
  if (days > 0) {
    for (let day = dayOf(openedAt); ; day = dayOf(day - 1)) {
      chips.push(day);
      if (day <= from) break;
    }
  }
  const showDay = (day: number) => {
    const element = scrollRef.current;
    if (!element) return;
    // The same time of day as now, that many days back.
    const back = Math.round((dayOf(openedAt) - day) / (24 * 60 * 60_000));
    const time = new Date(openedAt);
    time.setDate(time.getDate() - back);
    element.scrollLeft = Math.max(0, offsetOf(time.getTime() - leadInMs, from, pxPerMinute));
  };

  // The page shows its own notice with nothing to guide.
  if (channels.length === 0) return null;

  const detailsOn = details ? isOnNow(details.programme, now) : false;
  const detailsReplay = details ? canCatchUp(details.channel, details.programme, now) : false;

  return (
    <>
      {chips.length > 0 && (
        <div className="px-page pb-3">
          <ChipRail
            aria-label={t("Day")}
            value={[String(viewDay)]}
            onValueChange={(value: string[]) => {
              // Pressing the day that's on goes to it again.
              showDay(value[0] === undefined ? viewDay : Number(value[0]));
            }}
          >
            {chips.map((day) => (
              <Chip key={day} value={String(day)}>
                {dayName(day, openedAt)}
              </Chip>
            ))}
          </ChipRail>
        </div>
      )}
      <section
        aria-label={t("Programme guide")}
        ref={scrollRef}
        className="relative mx-page overflow-auto rounded-2xl bg-foreground/3"
        style={{ height: chips.length > 0 ? "calc(100dvh - 18rem)" : "calc(100dvh - 15rem)" }}
      >
        <div
          className="relative"
          style={{
            width: channelColumn + width,
            height: headerHeight + virtualizer.getTotalSize(),
          }}
        >
          <div className="sticky top-0 z-20 flex h-10 bg-background/95">
            <div className="sticky left-0 z-30 w-52 shrink-0 bg-background/95 px-3 text-small font-medium leading-10">
              {t("Channels")}
            </div>
            <div className="relative" style={{ width }}>
              {(horizWindow
                ? slotsOf(
                    Math.max(range.from, timeAt(horizWindow.left)),
                    Math.min(range.to, timeAt(horizWindow.right)),
                  )
                : slotsOf(range.from, range.to)
              ).map((time) => (
                <span
                  key={time}
                  className="absolute border-s border-foreground/10 ps-2 text-small leading-10 text-muted-foreground tnum"
                  style={{ left: offsetOf(time, range.from, pxPerMinute) }}
                >
                  {clockLabel(time)}
                </span>
              ))}
            </div>
          </div>

          {now >= range.from && now < range.to && (
            <div
              aria-hidden
              className="pointer-events-none absolute top-0 bottom-0 z-10 w-0.5 bg-sun"
              style={{ left: channelColumn + offsetOf(now, range.from, pxPerMinute) }}
            />
          )}

          {virtualizer.getVirtualItems().map((item) => {
            const channel = channels[item.index];
            if (!channel) return null;
            const programmes = [...(programmesByChannel.get(channel.id)?.values() ?? [])];
            const answered = answeredChunks.has(Math.floor(item.index / chunkRows));
            return (
              <div
                key={channel.id}
                className="absolute left-0 flex"
                style={{
                  top: headerHeight + item.start,
                  height: rowHeight,
                  width: channelColumn + width,
                }}
              >
                <div className="sticky left-0 z-10 flex w-52 shrink-0 items-center gap-2 border-b border-foreground/5 bg-background px-3">
                  <ChannelLogo channel={channel} />
                  <span className="truncate text-small font-medium">{channel.name}</span>
                  <span className="text-small text-muted-foreground tnum">{channel.number}</span>
                </div>
                <div className="relative border-b border-foreground/5" style={{ width }}>
                  {answered && programmes.length === 0 ? (
                    <div className="absolute inset-0 flex items-center px-2 text-small text-muted-foreground">
                      {t("No guide")}
                    </div>
                  ) : (
                    blocksFor(programmes, range.from, range.to, pxPerMinute)
                      .filter(
                        (block) =>
                          !horizWindow ||
                          (block.left + block.width >= horizWindow.left &&
                            block.left <= horizWindow.right),
                      )
                      .map((block) => (
                        <ProgrammeBlock
                          key={`${block.programme.channelId}:${block.programme.start}`}
                          block={block}
                          now={now}
                          replayable={canCatchUp(channel, block.programme, now)}
                          onPlay={() => void play(channel, group)}
                          onOpen={(programme) => setDetails({ programme, channel })}
                        />
                      ))
                  )}
                </div>
              </div>
            );
          })}
        </div>

        <GuideDetails
          programme={details?.programme}
          channel={details?.channel}
          onClose={() => setDetails(undefined)}
          onWatchLive={
            details && detailsOn
              ? () => {
                  setDetails(undefined);
                  void play(details.channel, group);
                }
              : undefined
          }
          onReplay={
            details && detailsReplay
              ? () => {
                  setDetails(undefined);
                  void replay(details.channel, details.programme, group);
                }
              : undefined
          }
        />
      </section>
    </>
  );
}

// The local midnight that starts a time's day.
function dayOf(time: number): number {
  return new Date(time).setHours(0, 0, 0, 0);
}

const olderDay = new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric" });

function dayName(day: number, now: number): string {
  if (day === dayOf(now)) return t("Today");
  if (day === dayOf(dayOf(now) - 1)) return t("Yesterday");
  return olderDay.format(day);
}

// A channel's logo, or its first two letters when it has none or the image
// won't load.
function ChannelLogo({ channel }: { channel: Channel }) {
  const [broken, setBroken] = useState(false);
  if (!channel.logo || broken) {
    return (
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-md bg-foreground/8 text-small font-medium uppercase"
      >
        {channel.name.slice(0, 2)}
      </span>
    );
  }
  return (
    <img
      decoding="async"
      alt=""
      src={viaProxy(channel.logo)}
      loading="lazy"
      className="size-9 rounded-md object-contain"
      onError={() => setBroken(true)}
    />
  );
}

// One programme on a channel's row: a click plays the channel when it's on
// and there's nothing to choose, and opens its details otherwise. A programme
// that can be played again is marked, and isn't dimmed like other past ones.
function ProgrammeBlock({
  block,
  now,
  replayable,
  onPlay,
  onOpen,
}: {
  block: GuideBlock;
  now: number;
  replayable: boolean;
  onPlay: () => void;
  onOpen: (programme: Programme) => void;
}) {
  const { programme, left, width } = block;
  const on = isOnNow(programme, now);
  const past = programme.stop <= now;
  const start = clockLabel(programme.start);
  const stop = clockLabel(programme.stop);
  // A programme that is on can't also be past.
  const named = { title: programme.title, start, stop };
  const label = on
    ? t("{title}, {start} to {stop}, on now", named)
    : past && replayable
      ? t("{title}, {start} to {stop}, replay", named)
      : t("{title}, {start} to {stop}", named);
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() => (on && !replayable ? onPlay() : onOpen(programme))}
      // Clip, not hidden: nothing here may become a scroll container.
      className={cn(
        "absolute top-1.5 bottom-1.5 overflow-clip rounded-lg pe-2 text-start text-small",
        on ? "bg-foreground/15 ring-1 ring-sun/40" : "bg-foreground/8 hover:bg-foreground/12",
        past && !replayable && "opacity-60",
      )}
      style={
        {
          left,
          width: Math.max(width - 4, 0),
          "--block-left": `${left}px`,
          "--block-width": `${width}px`,
        } as CSSProperties
      }
    >
      {/* Padded past whatever of the block is under the channel column, as
      far as leaves some of the title room. */}
      <span className="block ps-[clamp(0.5rem,calc(var(--guide-scroll,0px)_-_var(--block-left)_+_0.5rem),max(0.5rem,var(--block-width)_-_4rem))]">
        <span className="flex items-center gap-1">
          {past && replayable && <RotateCcw aria-hidden className="size-3 shrink-0" />}
          <span className="truncate font-medium">{programme.title}</span>
        </span>
        {width > 90 && (
          <span className="block truncate text-muted-foreground tnum">
            {start}–{stop}
          </span>
        )}
      </span>
    </button>
  );
}
