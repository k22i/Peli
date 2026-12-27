import { Events } from "@wailsio/runtime";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { PlaybackControls } from "@/components/player/use-playback-controls";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import { haptic } from "@/lib/haptics";
import { latestOnly, Player } from "@/lib/player";
import {
  holdAfter,
  idle as gestureIdle,
  reduce as reduceGesture,
  type GestureEvent,
  type GestureOutput,
  type GestureState,
  type Side as LevelSide,
} from "@/lib/player-gestures";
import type { ProfileSettings } from "@/lib/settings";

// A computed length in CSS pixels, 0 when there is none.
const px = (v: string | undefined) => Number.parseFloat(v ?? "") || 0;

// The touch player's gestures (#131) and what they show: the level HUD, the
// hold for 2×, the back drag, and the Lock.
export function useTouchGestures({
  touchLayout,
  failed,
  settings: gestureSettings,
  ready,
  duration,
  transport: { known, paused, speed, positionRef, seeker, seek, setScrub },
  sheets: {
    panel,
    setPanel,
    pictureOpen,
    episodesOpen,
    setEpisodesOpen,
    setMoreOpen,
    setSpeedOpen,
    setChaptersOpen,
  },
  changeFill,
  leave,
}: {
  touchLayout: boolean;
  // The failure overlay is up.
  failed: boolean;
  settings: ProfileSettings["gestures"] | undefined;
  ready: boolean;
  duration: number;
  transport: PlaybackControls;
  sheets: PlayerSheets;
  changeFill: (to: boolean) => void;
  leave: () => void;
}) {
  const [backDrag, setBackDrag] = useState<{ progress: number; armed: boolean }>();
  // The Lock hides every control and turns the gestures off until its pill is
  // held.
  const [locked, setLocked] = useState(false);
  const [lockPill, setLockPill] = useState(false);
  useEffect(() => {
    if (!lockPill) return undefined;
    const timer = setTimeout(() => setLockPill(false), 2000);
    return () => clearTimeout(timer);
  }, [lockPill]);
  const lockedNow = locked && !failed;
  // The picture's gestures on touch (#131, lib/player-gestures.ts): level
  // swipes on the sides, swipe to seek, hold for 2×, pinch to fill. Off
  // while locked, while a sheet is open (a tap closes it) and when the
  // stream failed. VoiceOver never reaches them: the picture is aria-hidden
  // and VoiceOver turns touches into its own gestures, so the buttons do it
  // all.
  const gesturesOn =
    touchLayout && !lockedNow && !failed && !panel && !episodesOpen && !pictureOpen;
  const gestureRef = useRef<{
    state: GestureState;
    points: Map<number, { x: number; y: number }>;
    holdTimer?: ReturnType<typeof setTimeout>;
    // The touch was a pan, hold or pinch: the click that may follow isn't a tap.
    notTap: boolean;
  }>({ state: gestureIdle, points: new Map(), notTap: false });
  const insetProbe = useRef<HTMLDivElement>(null);
  const cachedBox = useRef<DOMRect | null>(null);
  const cachedInsets = useRef<{ top: number; right: number; bottom: number; left: number } | null>(
    null,
  );
  useEffect(() => {
    const invalidate = () => {
      cachedBox.current = null;
      cachedInsets.current = null;
    };
    window.addEventListener("resize", invalidate);
    return () => window.removeEventListener("resize", invalidate);
  }, []);
  const pendingGestureFrame = useRef<number | null>(null);
  const pendingScrub = useRef<{ from: number; to: number; cancelling?: boolean } | undefined>(
    undefined,
  );
  const pendingHud = useRef<{ side: LevelSide; value: number; fadeSoon: boolean } | undefined>(
    undefined,
  );
  const pendingBackDrag = useRef<{ progress: number; armed: boolean } | undefined>(undefined);
  const applyGestureUpdates = () => {
    if (pendingScrub.current !== undefined) {
      const scrubUpdate = pendingScrub.current;
      pendingScrub.current = undefined;
      setScrub(scrubUpdate);
    }
    if (pendingHud.current !== undefined) {
      const hudUpdate = pendingHud.current;
      pendingHud.current = undefined;
      showHud(hudUpdate.side, hudUpdate.value, hudUpdate.fadeSoon);
    }
    if (pendingBackDrag.current !== undefined) {
      const backDragUpdate = pendingBackDrag.current;
      pendingBackDrag.current = undefined;
      setBackDrag(backDragUpdate);
    }
  };
  const flushGestureUpdates = () => {
    if (pendingGestureFrame.current !== null) {
      cancelAnimationFrame(pendingGestureFrame.current);
      pendingGestureFrame.current = null;
    }
    applyGestureUpdates();
  };
  const scheduleGestureFlush = () => {
    if (typeof requestAnimationFrame !== "function") {
      flushGestureUpdates();
      return;
    }
    if (pendingGestureFrame.current !== null) return;
    pendingGestureFrame.current = requestAnimationFrame(() => {
      pendingGestureFrame.current = null;
      applyGestureUpdates();
    });
  };
  useEffect(
    () => () => {
      if (pendingGestureFrame.current !== null) cancelAnimationFrame(pendingGestureFrame.current);
    },
    [],
  );
  // The levels a swipe starts from; Go reads them, and the system volume's
  // changes come as an event (the hardware buttons' too).
  const levels = useRef({ brightness: -1, volume: -1 });
  const [hud, setHud] = useState<{ side: LevelSide; value: number; shown: boolean }>();
  const hudTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(hudTimer.current), []);
  const showHud = (side: LevelSide, value: number, fadeSoon: boolean) => {
    clearTimeout(hudTimer.current);
    setHud({ side, value, shown: true });
    if (fadeSoon) {
      hudTimer.current = setTimeout(() => setHud((was) => was && { ...was, shown: false }), 600);
    }
  };
  const [brightener] = useState(() => latestOnly(Player.SetBrightness));
  const [systemVolumer] = useState(() => latestOnly(Player.SetSystemVolume));
  const onSystemVolume = useEffectEvent((level: number) => {
    levels.current.volume = level;
    const g = gestureRef.current.state;
    // A swipe's own change comes back here too; the swipe shows it already.
    if (g.kind === "level" && g.side === "volume") return;
    showHud("volume", level, true);
  });
  useEffect(() => {
    if (!touchLayout) return undefined;
    Player.Brightness()
      .then((v) => {
        levels.current.brightness = v;
      })
      .catch(() => {});
    Player.SystemVolume()
      .then((v) => {
        levels.current.volume = v;
      })
      .catch(() => {});
    return Events.On("player:system-volume", (event) => onSystemVolume(event.data));
  }, [touchLayout]);
  const [holding, setHolding] = useState(false);
  const heldSpeed = useRef<number>(undefined);
  const readInsets = () => {
    if (!cachedInsets.current) {
      const probe = insetProbe.current && getComputedStyle(insetProbe.current);
      cachedInsets.current = {
        top: px(probe?.paddingTop),
        right: px(probe?.paddingRight),
        bottom: px(probe?.paddingBottom),
        left: px(probe?.paddingLeft),
      };
    }
    return cachedInsets.current;
  };
  const gestureContext = (box: DOMRect) => ({
    width: box.width,
    height: box.height,
    insets: readInsets(),
    brightness: levels.current.brightness >= 0 ? levels.current.brightness : 0.5,
    volume: levels.current.volume >= 0 ? levels.current.volume : 0.5,
    position: positionRef.current,
    duration: known ? duration : 0,
    levels: ready && gestureSettings?.levelSwipes !== false,
    seek: ready && known && gestureSettings?.seekSwipe !== false,
    hold: ready && !paused && gestureSettings?.holdForSpeed !== false,
  });
  const actOn = (out: GestureOutput | undefined) => {
    if (!out) return;
    switch (out.type) {
      case "level":
        levels.current[out.side] = out.value;
        pendingHud.current = { side: out.side, value: out.value, fadeSoon: false };
        scheduleGestureFlush();
        if (out.side === "brightness") brightener(out.value);
        else systemVolumer(out.value);
        if (out.bump) haptic("light");
        return;
      case "level-end":
        flushGestureUpdates();
        if (hud) showHud(out.side, levels.current[out.side], true);
        return;
      case "scrub":
        pendingScrub.current = { from: out.from, to: out.to, cancelling: out.cancelling };
        scheduleGestureFlush();
        seeker({ to: out.to, exact: false });
        return;
      case "seek":
        pendingScrub.current = undefined;
        flushGestureUpdates();
        setScrub(undefined);
        seek(out.to);
        return;
      case "seek-cancel":
        pendingScrub.current = undefined;
        flushGestureUpdates();
        setScrub(undefined);
        seek(out.from);
        return;
      case "back-drag":
        pendingBackDrag.current = { progress: out.progress, armed: out.armed };
        scheduleGestureFlush();
        if (out.bump) haptic("light");
        return;
      case "back":
        pendingBackDrag.current = undefined;
        flushGestureUpdates();
        setBackDrag(undefined);
        haptic("medium");
        leave();
        return;
      case "back-cancel":
        pendingBackDrag.current = undefined;
        flushGestureUpdates();
        setBackDrag(undefined);
        return;
      case "hold":
        heldSpeed.current = speed;
        setHolding(true);
        haptic("light");
        Player.SetSpeed(2).catch(() => {});
        return;
      case "hold-end":
        if (heldSpeed.current !== undefined) {
          Player.SetSpeed(heldSpeed.current).catch(() => {});
          heldSpeed.current = undefined;
        }
        setHolding(false);
        return;
      case "pinch":
        if (ready) changeFill(out.fill);
        return;
      case "tap":
        return;
    }
  };
  const feed = (event: GestureEvent, box: DOMRect) => {
    const g = gestureRef.current;
    const step = reduceGesture(g.state, g.points, event, gestureContext(box));
    g.state = step.state;
    g.points = step.points;
    if (step.state.kind !== "pending" && step.state.kind !== "idle") g.notTap = true;
    clearTimeout(g.holdTimer);
    if (step.state.kind === "pending") {
      g.holdTimer = setTimeout(
        () => feed({ type: "tick", t: performance.now() }, box),
        // oxlint-disable-next-line react/purity -- pointer events and timers call this, never a render
        Math.max(0, step.state.t0 + holdAfter - performance.now()),
      );
    }
    actOn(step.out);
  };
  // Lifting off a hold or a swipe when the gestures turn off mid-touch.
  useEffect(() => {
    if (gesturesOn) return;
    const g = gestureRef.current;
    clearTimeout(g.holdTimer);
    if (g.state.kind === "hold" && heldSpeed.current !== undefined) {
      Player.SetSpeed(heldSpeed.current).catch(() => {});
      heldSpeed.current = undefined;
      setHolding(false);
    }
    if (g.state.kind === "back") setBackDrag(undefined);
    g.state = gestureIdle;
    g.points = new Map();
  }, [gesturesOn]);
  useEffect(() => () => clearTimeout(gestureRef.current.holdTimer), []);
  const pointer = (type: "down" | "move" | "up" | "cancel", event: React.PointerEvent) => {
    if (type === "down" || !cachedBox.current) {
      cachedBox.current = event.currentTarget.getBoundingClientRect();
      cachedInsets.current = null;
    }
    const box = cachedBox.current;
    const x = event.clientX - box.left;
    const y = event.clientY - box.top;
    const t = performance.now();
    if (type === "down") {
      if (gestureRef.current.points.size === 0) gestureRef.current.notTap = false;
      event.currentTarget.setPointerCapture?.(event.pointerId);
      feed({ type, id: event.pointerId, x, y, t }, box);
    } else if (type === "move") feed({ type, id: event.pointerId, x, y }, box);
    else if (type === "up") {
      feed({ type, id: event.pointerId, t }, box);
      if (gestureRef.current.points.size === 0) cachedBox.current = null;
    } else {
      feed({ type, id: event.pointerId }, box);
      if (gestureRef.current.points.size === 0) cachedBox.current = null;
    }
  };
  const lock = () => {
    haptic("medium");
    setPanel(undefined);
    setEpisodesOpen(false);
    setMoreOpen(false);
    setSpeedOpen(false);
    setChaptersOpen(false);
    setLocked(true);
    setLockPill(true);
  };

  return {
    lockedNow,
    lockPill,
    setLockPill,
    setLocked,
    lock,
    backDrag,
    hud,
    holding,
    gesturesOn,
    gestureRef,
    insetProbe,
    pointer,
  };
}

export type TouchGestures = ReturnType<typeof useTouchGestures>;
