import { useEffect, useRef, useState } from "react";

import { same, near } from "@/components/player/compare";
import type { ScrubRate } from "@/components/player/seek-bar";
import { toastManager } from "@/components/ui/toast";
import { loopArgs, loopOf, nextLoop, sameLoop, type Loop } from "@/lib/ab-loop";
import { chapterName, type nextChapter } from "@/lib/chapters";
import { t } from "@/lib/i18n";
import { isIOS } from "@/lib/platform";
import { latestOnly, Player, useAhead, type PlayerState } from "@/lib/player";
import { clampVolume } from "@/lib/sound";
import { normalSpeed, speedLabel } from "@/lib/speed";

// ±10 s.
export const skip = 10;
// How long the play/pause mark at the centre takes to fade out.
const flashFor = 450;
// Where a screenshot's toast shows it.
const fileManager = navigator.userAgent.includes("Mac")
  ? t("Show in Finder")
  : t("Show in File Explorer");

// What a key just changed, shown over the video for a moment.
export function useNotice() {
  const [notice, setNotice] = useState<{ text: string }>();
  useEffect(() => {
    if (!notice) return undefined;
    const timer = setTimeout(() => setNotice(undefined), 1500);
    return () => clearTimeout(timer);
  }, [notice]);
  return [notice, setNotice] as const;
}

// The transport: play and pause, seeking and scrubbing, volume, speed, the
// A–B loop, chapters and screenshots. Each shows at once and catches up with
// mpv after (useAhead).
export function usePlaybackControls({
  state,
  ready,
  partyWatching,
  setNotice,
}: {
  state: PlayerState;
  ready: boolean;
  // The watch party watches this file too.
  partyWatching: boolean;
  setNotice: (notice: { text: string }) => void;
}) {
  const known = state.duration > 0;
  const [paused, setPaused] = useAhead(state.paused, same);
  const [position, setPosition] = useAhead(state.position, near);
  const [volume, setVolume] = useAhead(state.volume, near);
  // 100, or 150 with this device's volume boost (Sound tab).
  const volumeMax = (state.volumeMax ?? 0) > 0 ? state.volumeMax : 100;
  const [muted, setMuted] = useAhead(state.muted, same);
  const [speed, setSpeed] = useAhead(state.speed, (a, b) => Math.abs(a - b) < 0.001);
  const [loop, setLoop] = useAhead(loopOf(state), sameLoop);
  // One seek and one volume change at a time, the newest next.
  const [seeker] = useState(() =>
    latestOnly(({ to, exact }: { to: number; exact: boolean }) =>
      exact ? Player.Seek(to) : Player.Scrub(to),
    ),
  );
  const [volumer] = useState(() => latestOnly(Player.SetVolume));
  const [dragging, setDragging] = useState(false);
  // A scrub in progress: where it started and where it's going. The seek
  // bar's drag drives it, and #131's horizontal swipe will through
  // scrubTo/endScrub; everything but the seek row fades meanwhile.
  const [scrub, setScrub] = useState<{ from: number; to: number; cancelling?: boolean }>();
  const [scrubRate, setScrubRate] = useState<ScrubRate>(1);
  // A click or key that pauses or plays, shown at the centre for a moment.
  const [flash, setFlash] = useState<{ id: number; paused: boolean }>();
  const flashes = useRef(0);
  useEffect(() => {
    if (!flash) return undefined;
    const timer = setTimeout(() => setFlash(undefined), flashFor);
    return () => clearTimeout(timer);
  }, [flash]);
  const togglePause = () => {
    if (!ready) return;
    setFlash({ id: ++flashes.current, paused: !paused });
    setPaused(!paused);
    Player.SetPaused(!paused).catch(() => {});
  };
  const seek = (to: number) => {
    if (!ready || !known) return;
    const at = Math.min(Math.max(0, to), state.duration);
    setPosition(at);
    seeker({ to: at, exact: true });
  };
  // A scrub: the picture follows (keyframe seeks), and the end lands exactly.
  const scrubTo = (to: number) => {
    if (!ready || !known) return;
    const at = Math.min(Math.max(0, to), state.duration);
    setScrub((current) => ({ from: current?.from ?? position, to: at }));
    seeker({ to: at, exact: false });
  };
  // #131's swipe ends its scrubs here too; a drag's release seeks itself.
  const endScrub = (commit = true) => {
    if (scrub && commit) seek(scrub.to);
    setScrub(undefined);
  };
  // The newest position and seek, for timers that fire after a render.
  const positionRef = useRef(position);
  // oxlint-disable-next-line react/refs -- read by timers and handlers, never in render
  positionRef.current = position;
  const seekRef = useRef(seek);
  // oxlint-disable-next-line react/refs -- read by timers and handlers, never in render
  seekRef.current = seek;
  const changeVolume = (to: number) => {
    setVolume(to);
    volumer(to);
    if (muted && to > 0) toggleMute();
  };
  // The speed (the Speed menu, [ ] and Backspace), through the watch
  // party's gate in Go: a party that only its host controls refuses it.
  const changeSpeed = (to: number) => {
    if (!ready) return;
    setSpeed(to);
    Player.SetSpeed(to).catch(() => {});
    setNotice({
      text: to === normalSpeed ? t("Normal speed") : t("Speed {speed}", { speed: speedLabel(to) }),
    });
  };
  // , and . step a frame back or on (Go), and leave it paused: a file that
  // plays pauses first. In a watch party it's a pause and a seek.
  const stepFrame = (back: boolean) => {
    if (!ready || !known || state.loading) return;
    if (!paused) setPaused(true);
    Player.FrameStep(back).catch(() => {});
  };
  // The A–B loop (L, More): set A, set B, clear. Not while a watch party
  // watches this too: Go's gate would refuse it.
  const changeLoop = (to: Loop, text: string) => {
    if (!ready || !known) return;
    if (partyWatching && to.a !== undefined) {
      return setNotice({ text: t("A–B loops are off in a watch party") });
    }
    setLoop(to);
    Player.SetLoop(...loopArgs(to)).catch(() => {});
    setNotice({ text });
  };
  const stepLoop = () => {
    const step = nextLoop(loop, position);
    changeLoop(step.loop, step.text);
  };
  // Page Up and Page Down, and More › Chapters: seeks to a chapter's start.
  const chapters = state.chapters ?? [];
  const goToChapter = (to: ReturnType<typeof nextChapter>) => {
    if (!to || !ready || !known) return;
    seek(to.chapter.time);
    setNotice({ text: `${to.index + 1}. ${chapterName(to.chapter, to.index)}` });
  };
  // Shift+S, or More: the frame as a PNG in ~/Pictures/Peli (Go), with
  // the subtitles showing or without them, and a toast to find it.
  const takeScreenshot = (subtitles: boolean) => {
    if (!ready || state.loading) return;
    Player.Screenshot(subtitles).then(
      (path) =>
        toastManager.add({
          type: "success",
          title: t("Screenshot saved"),
          description: path.split(/[\\/]/).pop(),
          actionProps: {
            children: isIOS() ? t("Share") : fileManager,
            onClick: () => void Player.ShowScreenshot(path).catch(() => {}),
          },
        }),
      () => toastManager.add({ type: "error", title: t("Couldn’t take a screenshot") }),
    );
  };
  const toggleMute = () => {
    setMuted(!muted);
    Player.SetMuted(!muted).catch(() => {});
  };
  // Muted, up unmutes at the volume it had.
  const stepVolume = (by: number) => {
    if (muted) {
      if (by < 0) return;
      toggleMute();
      return setNotice({ text: t("Volume {percent} %", { percent: Math.round(volume) }) });
    }
    const to = clampVolume(volume + by, volumeMax);
    changeVolume(to);
    setNotice({ text: t("Volume {percent} %", { percent: to }) });
  };

  return {
    known,
    paused,
    setPaused,
    position,
    positionRef,
    volume,
    volumer,
    volumeMax,
    muted,
    speed,
    loop,
    seeker,
    dragging,
    setDragging,
    scrub,
    setScrub,
    scrubRate,
    setScrubRate,
    flash,
    chapters,
    togglePause,
    seek,
    seekRef,
    scrubTo,
    endScrub,
    changeVolume,
    toggleMute,
    stepVolume,
    changeSpeed,
    stepFrame,
    changeLoop,
    stepLoop,
    goToChapter,
    takeScreenshot,
  };
}

export type PlaybackControls = ReturnType<typeof usePlaybackControls>;
