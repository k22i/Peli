import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { PlaybackControls } from "@/components/player/use-playback-controls";
import { t } from "@/lib/i18n";
import { Player } from "@/lib/player";
import {
  fadeFor,
  fadedVolume,
  sleepLeft,
  sleepOff,
  sleepTimerFor,
  type SleepChoice,
  type SleepTimer,
} from "@/lib/sleep-timer";

// What picking a choice says.
const picked: Record<SleepChoice, string> = {
  off: t("Sleep timer off"),
  episode: t("Sleep timer: end of episode"),
  "15": t("Sleep timer: 15 minutes"),
  "30": t("Sleep timer: 30 minutes"),
  "60": t("Sleep timer: 60 minutes"),
};

// The sleep timer (More): the volume fades over its last seconds, then
// playback pauses and the volume comes back for the next play.
export function useSleepTimer({
  sleep,
  onSleepChange,
  fileKey,
  duration,
  playbackSpeed,
  ready,
  transport: { position, paused, setPaused, muted, volume, volumer },
  setNotice,
}: {
  sleep: SleepTimer;
  onSleepChange: (timer: SleepTimer) => void;
  // The file a "end of this episode" timer was set in.
  fileKey: string;
  duration: number;
  // mpv's own speed, not the one still being asked for.
  playbackSpeed: number;
  ready: boolean;
  transport: PlaybackControls;
  setNotice: (notice: { text: string }) => void;
}) {
  useEffect(() => {
    // The end of an episode means the one it was set in.
    if (sleep.kind === "episode" && sleep.file !== fileKey) onSleepChange(sleepOff);
    // oxlint-disable-next-line react/exhaustive-deps -- once per file
  }, []);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (sleep.kind !== "minutes") return undefined;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [sleep]);
  const sleepFor = sleepLeft(sleep, now, {
    position,
    duration,
    speed: playbackSpeed,
  });
  const fadeFrom = useRef<number>(undefined);
  const unfade = () => {
    if (fadeFrom.current === undefined) return;
    volumer(fadeFrom.current);
    fadeFrom.current = undefined;
  };
  const sleepTick = useEffectEvent((left: number | undefined) => {
    if (left === undefined || !ready) return unfade();
    if (left <= 0) {
      onSleepChange(sleepOff);
      if (!paused) {
        setPaused(true);
        Player.SetPaused(true).catch(() => {});
      }
      unfade();
      setNotice({ text: t("The sleep timer paused playback") });
      return;
    }
    if (left > fadeFor || paused || muted) return unfade();
    fadeFrom.current ??= volume;
    volumer(fadedVolume(fadeFrom.current, left));
  });
  useEffect(() => sleepTick(sleepFor), [sleepFor]);
  // Leaving mid-fade, the next file plays at the volume from before it.
  useEffect(
    () => () => {
      if (fadeFrom.current !== undefined) Player.SetVolume(fadeFrom.current).catch(() => {});
    },
    [],
  );
  const changeSleep = (choice: SleepChoice) => {
    onSleepChange(sleepTimerFor(choice, fileKey, Date.now()));
    setNotice({ text: picked[choice] });
  };
  return { sleepFor, changeSleep };
}

export type SleepControls = ReturnType<typeof useSleepTimer> & { sleep: SleepTimer };
