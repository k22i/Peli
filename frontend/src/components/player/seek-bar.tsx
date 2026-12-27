import { Slider } from "@base-ui/react/slider";
import { useEffect, useEffectEvent, useRef, useState, type PointerEvent } from "react";

import type { Loop } from "@/lib/ab-loop";
import { chapterAt, type Chapter } from "@/lib/chapters";
import { haptic } from "@/lib/haptics";
import { t } from "@/lib/i18n";
import { segmentNames, type Segment } from "@/lib/markers";
import { PreviewFrame } from "@/components/player/preview-frame";
import { formatTime } from "@/lib/player";
import type { PreviewImage } from "@/lib/previews";
import { cn } from "@/lib/utils";

export type ScrubRate = 1 | 0.5 | 0.25;

// Vertical distance above the touch seek bar that slows scrubbing, like
// AVPlayer's variable-speed scrubbing (half-speed, then quarter-speed).
export function scrubRateFor(above: number): ScrubRate {
  if (above >= 108) return 0.25;
  if (above >= 48) return 0.5;
  return 1;
}

// The seek bar: what's played (white), what's buffered ahead of it (a
// fainter white), and the time under the pointer. The intro, recap and
// credits never touch the progress itself: they are short amber dashes in a
// lane of their own above the track, so "played" and "skippable" can't be
// mistaken for each other, and the hover label names the one under the
// pointer. Dragging scrubs (keyframe seeks, so the picture keeps up) and
// lands exactly when let go; arrow keys step a second, Page Up and Down ten.
// Between the ~4 a second time events the played part glides on, so it moves
// smoothly. The track is 4 px and grows to 8 px under the pointer or a drag;
// the thumb only shows then, or on keyboard focus. An A–B loop shows as
// sun-coloured ticks at its ends on the track and its span in the lane. When
// previews are on (debrid streams), the time bubble carries the nearest
// thumbnail already made, dimmed while it's a neighbouring bucket's.
export function SeekBar({
  position,
  duration,
  buffered,
  segments,
  chapters = noChapters,
  loop = noLoop,
  playing,
  onScrub,
  onSeek,
  onDraggingChange,
  onScrubRateChange,
  touch = false,
  allowHover,
  scrubAt,
  preview,
  onPreviewWant,
}: {
  position: number;
  duration: number;
  // Seconds of cache ahead of position.
  buffered: number;
  // What there is to skip (skipSegments): marked on the track.
  segments: readonly Segment[];
  // Optional chapter markers: drawn as subtle notches on the track.
  chapters?: readonly Chapter[] | undefined;
  // The A–B loop, as far as it's set.
  loop?: Loop;
  playing: boolean;
  onScrub: (position: number) => void;
  onSeek: (position: number) => void;
  onDraggingChange: (dragging: boolean) => void;
  onScrubRateChange?: ((rate: ScrubRate) => void) | undefined;
  // The touch player's sizes (#130): a 3 pt track that grows to 6 pt while
  // touched, a 12 pt thumb (18 pt dragging) and an invisible 44 pt target.
  touch?: boolean;
  // Whether pointer hover previews show (defaults to !touch; iPad enables
  // this when a trackpad/mouse is attached).
  allowHover?: boolean | undefined;
  // A scrub driven from outside the bar (#131's swipe): the thumb and the
  // time bubble follow it as they follow a drag.
  scrubAt?: number | undefined;
  // Seek previews (lib/previews): the thumbnail for a time, and asking for one.
  preview?: ((seconds: number) => PreviewImage | undefined) | undefined;
  onPreviewWant?: ((seconds: number) => void) | undefined;
}) {
  const [drag, setDrag] = useState<number>();
  const dragging = useRef<number>(undefined);
  const fine = useRef<{
    active: boolean;
    used: boolean;
    rate: ScrubRate;
    lastX: number;
    barTop: number;
    width: number;
  }>({ active: false, used: false, rate: 1, lastX: 0, barTop: 0, width: 0 });
  const lastBoundary = useRef<string | undefined>(undefined);
  const [hover, setHover] = useState<number>();
  const known = duration > 0;
  const at = scrubAt ?? drag ?? Math.min(position, duration);
  const held = scrubAt !== undefined || drag !== undefined;
  const hoverOn = allowHover ?? !touch;
  const percent = (seconds: number) => (known ? (Math.min(seconds, duration) / duration) * 100 : 0);
  const pointerAt = (event: PointerEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    if (box.width === 0) return 0;
    return Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)) * duration;
  };
  // On touch, ScrubLabel at the centre owns the active scrub readout so we
  // don't render two time bubbles at once; hover previews still show on iPad
  // when a trackpad/mouse is attached.
  const label = touch ? (held || !hoverOn ? undefined : hover) : (scrubAt ?? drag ?? hover);
  const labelSegment =
    label === undefined
      ? undefined
      : segments.find((segment) => label >= segment.start && label < segment.end);
  const thumb = label === undefined ? undefined : preview?.(label);
  // Ask for the time under the pointer as it moves: the nearest thumbnail
  // already made shows at once, and the right one swaps in when it lands.
  // An effect event, so the effect is keyed on the time alone and asking
  // happens once per time, not once more for every render that hands over a
  // new function.
  const wantPreview = useEffectEvent((seconds: number) => onPreviewWant?.(seconds));
  useEffect(() => {
    if (label !== undefined) wantPreview(label);
  }, [label]);
  const checkBoundary = (value: number) => {
    if (!touch) return;
    const ch = chapters.length > 1 ? chapterAt(chapters, value) : -1;
    const seg = segments.find((s) => value >= s.start && value < s.end);
    const key = `${ch}:${seg ? `${seg.kind}-${seg.start}` : ""}`;
    if (lastBoundary.current !== undefined && lastBoundary.current !== key) {
      haptic("selection");
    }
    lastBoundary.current = key;
  };
  const start = (value: number) => {
    if (dragging.current === undefined) {
      onDraggingChange(true);
      lastBoundary.current = undefined;
    }
    dragging.current = value;
    setDrag(value);
    checkBoundary(value);
    onScrub(value);
  };
  const finish = (value: number) => {
    const finalValue =
      fine.current.used && dragging.current !== undefined ? dragging.current : value;
    if (fine.current.rate !== 1) onScrubRateChange?.(1);
    fine.current.active = false;
    fine.current.used = false;
    fine.current.rate = 1;
    lastBoundary.current = undefined;
    if (dragging.current !== undefined) onDraggingChange(false);
    dragging.current = undefined;
    setDrag(undefined);
    onSeek(finalValue);
  };
  // Base UI commits nothing when a drag ends where it began: end it on the
  // pointer's release anyway, after the commit had its turn.
  useEffect(() => {
    if (drag === undefined) return undefined;
    const onMove = (event: globalThis.PointerEvent) => {
      if (!touch || !fine.current.active || !known || fine.current.width <= 0) return;
      const rate = scrubRateFor(fine.current.barTop - event.clientY);
      if (rate !== fine.current.rate) {
        fine.current.rate = rate;
        if (rate < 1) fine.current.used = true;
        onScrubRateChange?.(rate);
        haptic("light");
      }
      const dx = event.clientX - fine.current.lastX;
      fine.current.lastX = event.clientX;
      if (fine.current.used && dragging.current !== undefined) {
        const next = Math.min(
          duration,
          Math.max(0, dragging.current + (dx / fine.current.width) * duration * rate),
        );
        start(next);
      }
    };
    let releaseTimer: ReturnType<typeof setTimeout> | undefined;
    const release = () => {
      if (releaseTimer !== undefined) clearTimeout(releaseTimer);
      releaseTimer = setTimeout(() => {
        releaseTimer = undefined;
        if (dragging.current !== undefined) finish(dragging.current);
      });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      if (releaseTimer !== undefined) clearTimeout(releaseTimer);
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  });

  return (
    <Slider.Root
      value={known ? at : 0}
      min={0}
      max={known ? duration : 1}
      disabled={!known}
      onValueChange={(value, { reason }) => {
        if (reason === "drag" || reason === "track-press") {
          if (touch && fine.current.used) return;
          start(value);
        }
      }}
      onValueCommitted={finish}
      className="group/seek w-full"
      data-held={(touch && held) || undefined}
    >
      <Slider.Control
        data-testid="seek-bar"
        className={cn(
          "relative flex cursor-pointer touch-none items-center select-none data-disabled:cursor-default",
          touch
            ? "h-6 before:absolute before:inset-x-0 before:-inset-y-2.5 before:content-['']"
            : "h-7 pt-1.5",
        )}
        onPointerDown={(event) => {
          if (!touch || !known) return;
          const box = event.currentTarget.getBoundingClientRect();
          fine.current = {
            active: true,
            used: false,
            rate: 1,
            lastX: event.clientX,
            barTop: box.top,
            width: box.width,
          };
        }}
        onPointerMove={(event) => known && hoverOn && setHover(pointerAt(event))}
        onPointerLeave={() => setHover(undefined)}
      >
        {/* The time under the pointer, over its thumbnail when previews are on.
            A bubble with a thumbnail is ~200 px wide, so its centre would
            spill past the ends of the bar: hold it 6.5rem inside them. */}
        {known && label !== undefined && (
          <span
            aria-hidden
            style={{
              left: thumb
                ? `clamp(6.5rem, ${percent(label)}%, calc(100% - 6.5rem))`
                : `${percent(label)}%`,
            }}
            data-testid="seek-time"
            className={cn(
              "pointer-events-none absolute bottom-full flex -translate-x-1/2 flex-col items-center gap-0.5 rounded-xl bg-black/80 text-white shadow-float backdrop-blur-md",
              thumb ? "p-1.5" : "px-2.5 py-1.5",
              touch ? "mb-3" : "mb-5",
            )}
          >
            {/* 192 px wide: the 320 px JPEG at 1.67× density. */}
            {thumb && (
              <PreviewFrame preview={thumb} testId="seek-thumb" className="mb-1 w-48 rounded-lg" />
            )}
            {labelSegment && (
              <span className="type-eyebrow text-[0.625rem] text-[#ffc46b]">
                {segmentNames[labelSegment.kind] ?? labelSegment.kind}
              </span>
            )}
            <span className="text-small font-semibold tnum">{formatTime(label)}</span>
          </span>
        )}
        {/* The chapters lane: above the track, apart from the progress. */}
        {known && segments.length > 0 && (
          <div
            aria-hidden
            className={cn(
              "pointer-events-none absolute inset-x-0 h-1",
              touch ? "top-[calc(50%-0.625rem)]" : "top-0",
            )}
          >
            {segments.map((segment) => (
              <div
                key={`${segment.kind}-${segment.start}`}
                data-testid="segment"
                data-kind={segment.kind}
                style={{
                  left: `${percent(segment.start)}%`,
                  width: `max(4px, ${percent(segment.end) - percent(segment.start)}%)`,
                }}
                className={cn(
                  "absolute inset-y-0 rounded-full bg-[#ffb547] transition-opacity",
                  labelSegment === segment ? "opacity-100" : "opacity-75",
                )}
              />
            ))}
          </div>
        )}
        {known && loop.a !== undefined && loop.b !== undefined && (
          <div
            aria-hidden
            data-testid="loop-span"
            style={{
              left: `${percent(loop.a)}%`,
              width: `max(4px, ${percent(loop.b) - percent(loop.a)}%)`,
            }}
            className={cn(
              "pointer-events-none absolute h-1 rounded-full bg-sun",
              touch ? "top-[calc(50%-0.625rem)]" : "top-0",
            )}
          />
        )}
        <Slider.Track
          className={
            touch
              ? "relative h-[3px] w-full rounded-full bg-white/25 transition-[height] duration-300 ease-bounce motion-reduce:transition-none group-data-dragging/seek:h-1.5 group-data-held/seek:h-1.5"
              : "relative h-1 w-full rounded-full bg-white/18 transition-[height] duration-300 ease-bounce motion-reduce:transition-none group-hover/seek:h-2 group-data-dragging/seek:h-2"
          }
        >
          <div
            data-testid="buffered"
            style={{
              left: `${percent(at)}%`,
              width: `${Math.max(0, percent(at + buffered) - percent(at))}%`,
            }}
            className={cn("absolute inset-y-0 rounded-full bg-white/30", smooth(playing && !held))}
          />
          <Slider.Indicator className={cn("rounded-full bg-white", smooth(playing && !held))} />
          {known &&
            chapters.length > 1 &&
            chapters.map(
              (chapter) =>
                chapter.time > 0 &&
                chapter.time < duration && (
                  <div
                    key={chapter.time}
                    aria-hidden
                    data-testid="chapter-notch"
                    style={{ left: `${percent(chapter.time)}%` }}
                    className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-black/55"
                  />
                ),
            )}
          {known &&
            (["a", "b"] as const).map(
              (end) =>
                loop[end] !== undefined && (
                  <div
                    key={end}
                    aria-hidden
                    data-testid={`loop-${end}`}
                    style={{ left: `${percent(loop[end])}%` }}
                    className="pointer-events-none absolute -inset-y-1 w-0.5 -translate-x-1/2 rounded-full bg-sun shadow-[0_0_0_1px_rgb(0_0_0/0.35)]"
                  />
                ),
            )}
          <Slider.Thumb
            aria-label={t("Seek")}
            getAriaValueText={(_, value) =>
              t("{position} of {duration}", {
                position: formatTime(value),
                duration: formatTime(duration),
              })
            }
            className={cn(
              touch
                ? "size-3 rounded-full bg-white shadow-[0_1px_6px_rgb(0_0_0/0.5)] outline-none transition-[width,height] duration-200 group-data-dragging/seek:size-4.5 group-data-held/seek:size-4.5 has-focus-visible:ring-2 has-focus-visible:ring-white/60"
                : "size-4 rounded-full bg-white opacity-0 shadow-[0_0_0_4px_rgb(255_255_255/0.18),0_2px_8px_rgb(0_0_0/0.5)] outline-none transition-opacity group-hover/seek:opacity-100 group-data-dragging/seek:opacity-100 has-focus-visible:opacity-100 has-focus-visible:ring-2 has-focus-visible:ring-white/60",
              smooth(playing && !held),
            )}
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}

const noLoop: Loop = {};
const noChapters: readonly Chapter[] = [];

// Glides between time events (250 ms apart) while playing.
const smooth = (on: boolean) =>
  on && "transition-[left,width,inset-inline-start,opacity,height] duration-250 ease-linear";
