import { useEffect, useEffectEvent, useRef, useState } from "react";

import { skip, type PlaybackControls } from "@/components/player/use-playback-controls";
import { haptic } from "@/lib/haptics";
import { t } from "@/lib/i18n";
import { segmentAt, type Segment } from "@/lib/markers";

// How long "Start over" is offered once a resumed file plays.
const startOverFor = 10_000;

// "Start over", while a resumed file has played less than startOverFor.
export function useStartOver({
  resumedAt,
  started,
  seek,
}: {
  resumedAt: number;
  // The file is ready, loaded and of known length.
  started: boolean;
  seek: (to: number) => void;
}) {
  const [startOverDone, setStartOverDone] = useState(false);
  useEffect(() => {
    if (!started || startOverDone) return undefined;
    const timer = setTimeout(() => setStartOverDone(true), startOverFor);
    return () => clearTimeout(timer);
  }, [started, startOverDone]);
  const offerStartOver = resumedAt > 0 && started && !startOverDone;
  const startOver = () => {
    setStartOverDone(true);
    seek(0);
  };
  return { offerStartOver, startOver };
}

// The intro, recap or credits playing (#69), and skipping them.
export function useSegmentSkip({
  segments,
  started,
  position,
  skipIntros,
  dragging,
  seek,
  setNotice,
}: {
  segments: Segment[];
  started: boolean;
  position: number;
  skipIntros: boolean;
  dragging: boolean;
  seek: (to: number) => void;
  setNotice: (notice: { text: string }) => void;
}) {
  // The segment playing, and those skipped already, by kind and start.
  const segment = started ? segmentAt(segments, position) : undefined;
  const skipped = useRef(new Set<string>());
  const skipSegment = (skipping: Segment) => {
    skipped.current.add(`${skipping.kind}:${skipping.start}`);
    seek(skipping.end);
  };
  const autoSkip = skipIntros && !dragging;
  const skipNow = useEffectEvent((skipping: Segment) => {
    skipSegment(skipping);
    setNotice({
      text: skipping.kind === "recap" ? t("Skipped the recap") : t("Skipped the intro"),
    });
  });
  const autoSkipping = segment && autoSkip && segment.kind !== "credits" ? segment : undefined;
  const autoKey = autoSkipping && `${autoSkipping.kind}:${autoSkipping.start}`;
  useEffect(() => {
    if (!autoSkipping || !autoKey || skipped.current.has(autoKey)) return;
    skipNow(autoSkipping);
    // oxlint-disable-next-line react/exhaustive-deps -- once per segment
  }, [autoKey]);
  return { segment, skipSegment };
}

// Taps on the picture, on touch: the controls, and the double-tap skips.
export function useTapSkip({
  skipBy,
  touchLayout,
  transport: { position, positionRef, seek, seekRef },
  toggleControls,
  setNotice,
}: {
  skipBy: number;
  touchLayout: boolean;
  transport: PlaybackControls;
  toggleControls: () => void;
  setNotice: (notice: { text: string }) => void;
}) {
  // A run of double-tap skips on one side, sent as one seek 400 ms after
  // the last tap, and its ripple.
  const [ripple, setRipple] = useState<{ side: -1 | 1; total: number }>();
  const skipRunRef = useRef<{
    side: -1 | 1;
    total: number;
    sent: number;
    at: number;
    seekTimer?: ReturnType<typeof setTimeout>;
    hideTimer?: ReturnType<typeof setTimeout>;
  }>(undefined);
  useEffect(
    () => () => {
      clearTimeout(skipRunRef.current?.seekTimer);
      clearTimeout(skipRunRef.current?.hideTimer);
    },
    [],
  );
  const lastTapRef = useRef<{ at: number; side: number; timer: ReturnType<typeof setTimeout> }>(
    undefined,
  );
  useEffect(() => () => clearTimeout(lastTapRef.current?.timer), []);
  // One more double-tap skip on side: a new run, or one more step of the
  // run on that side (YouTube's "20 seconds", "30 seconds").
  const addSkip = (side: -1 | 1) => {
    const now = Date.now();
    let run = skipRunRef.current;
    if (!run || run.side !== side || now - run.at > 600) {
      clearTimeout(run?.seekTimer);
      clearTimeout(run?.hideTimer);
      run = { side, total: 0, sent: 0, at: now };
      skipRunRef.current = run;
    }
    const current = run;
    // oxlint-disable-next-line react/immutability -- the run is a ref's, not render state
    current.total += skipBy;
    current.at = now;
    haptic("light");
    setRipple({ side, total: current.total });
    clearTimeout(current.seekTimer);
    clearTimeout(current.hideTimer);
    current.seekTimer = setTimeout(() => {
      const by = current.total - current.sent;
      current.sent = current.total;
      if (by) seekRef.current(positionRef.current + side * by);
    }, 400);
    current.hideTimer = setTimeout(() => {
      if (skipRunRef.current === current) skipRunRef.current = undefined;
      setRipple(undefined);
    }, 600);
  };
  // A tap on the picture, on touch: the second tap of a pair on the left or
  // right third skips that way (and on the touch chrome, each further tap
  // within 600 ms adds as much again). A centre tap toggles the controls at
  // once (no 280 ms wait, since the 64 pt Play/Pause button sits right there).
  const tapPicture = (x: number, box: DOMRect) => {
    const side = x < box.left + box.width / 3 ? -1 : x > box.right - box.width / 3 ? 1 : 0;
    if (side === 0) {
      clearTimeout(lastTapRef.current?.timer);
      lastTapRef.current = undefined;
      toggleControls();
      return;
    }
    const run = skipRunRef.current;
    if (touchLayout && run && side === run.side && Date.now() - run.at < 600) {
      clearTimeout(lastTapRef.current?.timer);
      lastTapRef.current = undefined;
      addSkip(side);
      return;
    }
    const last = lastTapRef.current;
    if (last && last.side === side && Date.now() - last.at < 300) {
      clearTimeout(last.timer);
      lastTapRef.current = undefined;
      if (touchLayout) {
        addSkip(side);
        return;
      }
      seek(position + side * skip);
      setNotice({ text: side < 0 ? t("−10 s") : t("+10 s") });
      return;
    }
    clearTimeout(last?.timer);
    lastTapRef.current = {
      at: Date.now(),
      side,
      timer: setTimeout(() => {
        lastTapRef.current = undefined;
        toggleControls();
      }, 280),
    };
  };
  return { ripple, tapPicture };
}
