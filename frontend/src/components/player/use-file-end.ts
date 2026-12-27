import { useRef, useState, type RefObject } from "react";

import type { NextUp } from "@/components/player/use-next-up";
import { isDownloadSource } from "@/lib/playback";
import {
  loadOptions,
  Player,
  reloadExpired,
  usePlayerEnded,
  type Ended,
  type Track,
  type PlayerState,
  type Watching,
} from "@/lib/player";
import type { ProfileSettings, DeviceSettings } from "@/lib/settings";
import { sleepOff, type SleepTimer } from "@/lib/sleep-timer";
import { stillWatchingDue } from "@/lib/still-watching";
import { isTorrentSource } from "@/lib/torrent";
import type { Source } from "@bindings/streams";

// What happens when the file ends or fails: the next episode or "Still
// watching?", a fresh link for an expired one, or the failure overlay.
export function useFileEnd({
  watching,
  state,
  playback: { settings, device, lastTracksRef },
  file: { sourceRef, stoppedAtRef, setError, reloaded },
  switchingRef,
  sleep: { timer: sleep, onChange: onSleepChange },
  streakRef,
  nextUp: { counting, startNext },
  leave,
}: {
  watching: Watching | undefined;
  state: PlayerState;
  playback: {
    settings: ProfileSettings | undefined;
    device: DeviceSettings | undefined;
    lastTracksRef: RefObject<Track[]>;
  };
  file: {
    sourceRef: RefObject<Source | undefined>;
    stoppedAtRef: RefObject<number>;
    setError: (error: Ended | undefined) => void;
    reloaded: () => void;
  };
  switchingRef: RefObject<boolean>;
  sleep: { timer: SleepTimer; onChange: (timer: SleepTimer) => void };
  streakRef: RefObject<number>;
  nextUp: NextUp;
  leave: () => void;
}) {
  const [retrying, setRetrying] = useState(false);
  const reloadedAt = useRef(0);
  // "Still watching?", with how many episodes played in a row.
  const [asking, setAsking] = useState<number>();

  usePlayerEnded((ended) => {
    if (switchingRef.current) return;
    if (ended.reason === "eof") {
      // The sleep timer missed the end it was waiting for: stop here.
      if (sleep.kind === "episode") {
        onSleepChange(sleepOff);
        return leave();
      }
      if (counting) {
        // Enough episodes in a row with nobody touching anything: ask.
        if (stillWatchingDue(settings?.stillWatchingAfter, streakRef.current)) {
          return setAsking(streakRef.current + 1);
        }
        streakRef.current += 1;
        return startNext();
      }
      return leave();
    }
    stoppedAtRef.current = state.position;
    // A link that expired mid-play is asked for again, at most once a
    // minute, and plays on from where it stopped. A torrent's loopback link
    // doesn't expire.
    const expired = sourceRef.current;
    if (
      ended.code === "expired" &&
      expired &&
      !isTorrentSource(expired) &&
      !isDownloadSource(expired) &&
      Date.now() - reloadedAt.current > 60_000
    ) {
      reloadedAt.current = Date.now();
      reloadExpired(
        expired,
        loadOptions(state.position, settings, lastTracksRef.current, watching, device),
      ).then(
        (fresh) => {
          sourceRef.current = fresh;
          reloaded();
        },
        () => setError(ended),
      );
      return;
    }
    setError(ended);
  });
  const retry = async (ended: Ended) => {
    const current = sourceRef.current;
    if (!current) return;
    setRetrying(true);
    try {
      const options = loadOptions(
        stoppedAtRef.current,
        settings,
        lastTracksRef.current,
        watching,
        device,
      );
      if (ended.code === "expired" && !isTorrentSource(current) && !isDownloadSource(current))
        sourceRef.current = await reloadExpired(current, options);
      else await Player.Load(current, options);
      reloaded();
      setError(undefined);
    } catch {
      // Still failed: the overlay stays.
    } finally {
      setRetrying(false);
    }
  };

  return { asking, setAsking, retrying, retry };
}
