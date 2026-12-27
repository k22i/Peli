import { useNavigate, type HistoryState } from "@tanstack/react-router";
import { AlertCircle, Pause, Play } from "lucide-react";

import {
  BackGestureIndicator,
  HoldPill,
  LevelHud,
  LockPill,
  SkipRipple,
} from "@/components/player/touch-chrome";
import type { NextUp } from "@/components/player/use-next-up";
import type { TouchGestures } from "@/components/player/use-touch-gestures";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { feature } from "@/lib/features";
import { haptic } from "@/lib/haptics";
import { t } from "@/lib/i18n";
import { streamsPath, streamsSearch } from "@/lib/playback";
import { episodeCode } from "@/lib/title";
import { torrentStatusText, type useTorrentStatus } from "@/lib/torrent";
import { cn } from "@/lib/utils";

// What the touch gestures show over the video, and the Lock's pill.
export function GestureOverlays({
  gestures: { insetProbe, hud, backDrag, holding, lockedNow, lockPill, setLocked },
  ripple,
}: {
  gestures: TouchGestures;
  ripple: { side: -1 | 1; total: number } | undefined;
}) {
  return (
    <>
      {/* Reads the safe-area insets for the gestures' dead zones. */}
      <div
        ref={insetProbe}
        aria-hidden
        className="pointer-events-none invisible absolute pt-[env(safe-area-inset-top)] pe-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] ps-[env(safe-area-inset-left)]"
      />
      {ripple && <SkipRipple side={ripple.side} seconds={ripple.total} />}
      {hud && <LevelHud side={hud.side} value={hud.value} shown={hud.shown} />}
      {backDrag && <BackGestureIndicator progress={backDrag.progress} armed={backDrag.armed} />}
      {holding && <HoldPill />}
      {lockedNow && (
        <LockPill
          shown={lockPill}
          onUnlock={() => {
            haptic("medium");
            setLocked(false);
          }}
        />
      )}
    </>
  );
}

// What a key just changed.
export function KeyNotice({ text, mini }: { text: string; mini: boolean }) {
  return (
    <div
      aria-live="polite"
      className={cn(
        "pointer-events-none absolute inset-x-0 flex justify-center",
        mini ? "top-14" : "top-24",
      )}
    >
      <p className="rounded-full bg-black/65 px-4 py-2 text-small font-[600] text-white shadow-float backdrop-blur-xl motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95">
        {text}
      </p>
    </div>
  );
}

// A click or key on the video: the state it went to, for a moment. The
// button's own label already says it, so this is for the eye. Keyed by the
// press, so each one starts afresh.
export function PlaybackFlash({ paused }: { paused: boolean }) {
  return (
    <div
      aria-hidden
      data-testid="playback-flash"
      className="pointer-events-none absolute inset-0 grid place-items-center"
    >
      <div className="grid size-24 place-items-center rounded-full bg-black/40 text-white opacity-0 backdrop-blur-md transition-[opacity,scale] duration-500 ease-out starting:scale-75 starting:opacity-100 motion-reduce:starting:scale-100">
        {paused ? (
          <Pause className="size-10 fill-current" />
        ) : (
          <Play className="size-10 translate-x-0.5 fill-current" />
        )}
      </div>
    </div>
  );
}

// The failure overlay, or the spinner while the file loads or waits.
export function PlayerStatus({
  failure,
  waiting,
  retrying,
  onRetry,
  playing,
  openSwitcher,
  onLeave: leave,
  starting,
  next,
  waitingText,
  torrentStatus,
  bufferPercent,
}: {
  failure: { title: string; description: string; retry: boolean } | undefined;
  waiting: boolean;
  retrying: boolean;
  onRetry: () => void;
  playing: HistoryState["player"];
  openSwitcher: () => void;
  onLeave: () => void;
  starting: boolean;
  next: NextUp["next"];
  // The spinner says why it waits.
  waitingText: boolean;
  torrentStatus: ReturnType<typeof useTorrentStatus>;
  bufferPercent: number;
}) {
  const navigate = useNavigate();
  const watching = playing?.watching;
  return failure ? (
    <div role="alert" className="absolute inset-0 grid place-items-center bg-black/80 p-6">
      <div className="flex w-full max-w-md flex-col items-center gap-4 text-center">
        <AlertCircle className="size-9 text-[#ffc46b]" />
        <p className="font-display text-[2.25rem] leading-none">{failure.title}</p>
        <p className="text-body text-white/70">{failure.description}</p>
        <div className="mt-3 flex gap-2.5">
          {failure.retry && playing?.source && (
            <Button variant="light" size="lg" onClick={onRetry} disabled={retrying}>
              {retrying && <Spinner />}
              {t("Try again")}
            </Button>
          )}
          <Button
            variant="media"
            size="lg"
            onClick={
              watching
                ? feature("streamSwitcher")
                  ? openSwitcher
                  : () => {
                      void navigate({
                        to: streamsPath,
                        params: {
                          type: watching.contentType,
                          id: watching.contentId,
                        },
                        search: streamsSearch({
                          video: watching.videoId,
                          choose: true,
                        }),
                        state: (current) => ({
                          ...current,
                          play: {
                            type: watching.contentType,
                            id: watching.contentId,
                            title: playing?.title ?? watching.name ?? watching.title ?? "",
                            videoId: watching.videoId,
                            season: watching.season ?? undefined,
                            episode: watching.episode ?? undefined,
                          },
                        }),
                        replace: true,
                      });
                    }
                : leave
            }
            disabled={retrying}
          >
            {t("Choose another stream")}
          </Button>
        </div>
      </div>
    </div>
  ) : (
    waiting && (
      <div className="pointer-events-none absolute inset-0 grid place-items-center">
        <div className="flex flex-col items-center gap-3">
          <Spinner className="size-11 text-white drop-shadow-[0_2px_12px_rgb(0_0_0/0.6)]" />
          {waitingText && (
            <p className="rounded-full bg-black/55 px-3.5 py-1.5 text-small font-[560] tnum backdrop-blur-md">
              {starting && next
                ? t("Opening {episode}…", { episode: episodeCode(next) })
                : torrentStatus?.active
                  ? torrentStatusText(torrentStatus)
                  : t("Buffering {percent} %", { percent: bufferPercent })}
            </p>
          )}
        </div>
      </div>
    )
  );
}
