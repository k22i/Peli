import { History as Resumed, RotateCcw, SkipForward, Users } from "lucide-react";

import { NextEpisode } from "@/components/player/next-episode";
import { Prompt, promptEnter } from "@/components/player/prompt";
import type { NextUp } from "@/components/player/use-next-up";
import type { PlayerParty } from "@/components/player/use-player-party";
import { Button } from "@/components/ui/button";
import { t, tx } from "@/lib/i18n";
import { skipLabels, type Segment } from "@/lib/markers";
import type { PreparedNext } from "@/lib/next-episode";
import { mediaLabel, Party } from "@/lib/party";
import { formatTime, type PlayerState } from "@/lib/player";
import type { ProfileSettings } from "@/lib/settings";
import { cn } from "@/lib/utils";

// The prompts (resume, skip, up next) share one place: right above the
// dock's right end while the controls show, and down in the corner when
// they hide, so they never jump about or cover the controls.
export function PlayerPrompts({
  profileId,
  settings,
  state,
  position: { shown, scrubbing, mini, touch, touchLayout },
  hold,
  party: { party, media, partyElsewhere, partyIsNext, watchWithParty },
  resume: { offered: offerStartOver, at: resumedAt, startOver },
  skip: { segment, skipSegment },
  nextUp: { meta, next, from, counting, starting, setCancelled, startNext },
  onPlayNext: playNext,
}: {
  profileId: number;
  settings: ProfileSettings | undefined;
  state: PlayerState;
  // Where they sit.
  position: {
    shown: boolean;
    scrubbing: boolean;
    mini: boolean;
    touch: boolean;
    touchLayout: boolean;
  };
  hold: { onPointerEnter: () => void; onPointerLeave: () => void };
  party: PlayerParty;
  resume: { offered: boolean; at: number; startOver: () => void };
  skip: { segment: Segment | undefined; skipSegment: (skipping: Segment) => void };
  nextUp: NextUp;
  onPlayNext: (prepared: PreparedNext) => Promise<void>;
}) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute end-0 flex flex-col items-end gap-2.5 transition-[bottom] duration-300 ease-out-soft *:pointer-events-auto",
        mini
          ? "inset-x-2 bottom-16 items-stretch"
          : touch
            ? "pe-[calc(1rem+env(safe-area-inset-right))]"
            : "pe-8",
        // The touch chrome's (#130): bottom right, just above the seek row
        // (Netflix), and out of the way of a scrub.
        touchLayout &&
          (shown
            ? "bottom-[calc(var(--touch-chrome)+0.5rem)]"
            : "bottom-[calc(1rem+env(safe-area-inset-bottom))]"),
        touchLayout && scrubbing && "opacity-0 *:pointer-events-none",
        !mini &&
          !touchLayout &&
          (shown
            ? "bottom-[calc(var(--dock-h)+1.25rem)]"
            : "bottom-[calc(2rem+env(safe-area-inset-bottom))]"),
      )}
    >
      {partyElsewhere && !mini && (
        <Prompt
          {...hold}
          icon={<Users />}
          action={
            party?.isHost && media ? (
              <Button
                size="sm"
                variant="light"
                onClick={() => void Party.SwitchTo(media).catch(() => {})}
              >
                {t("Switch the party to this")}
              </Button>
            ) : partyIsNext ? (
              <Button size="sm" variant="light" onClick={startNext}>
                {t("Play it")}
              </Button>
            ) : (
              <Button
                size="sm"
                variant="light"
                onClick={() => watchWithParty(partyElsewhere, true)}
              >
                {t("Watch with the party")}
              </Button>
            )
          }
        >
          {t("The party is watching {title}", { title: mediaLabel(partyElsewhere) })}
        </Prompt>
      )}
      {offerStartOver && !mini && !touchLayout && (
        <Prompt
          {...hold}
          icon={<Resumed />}
          action={
            <Button size="sm" variant="light" onClick={startOver}>
              <RotateCcw />
              {t("Start over")}
            </Button>
          }
        >
          {tx("Resumed at {time}", {
            time: <span className="tnum">{formatTime(resumedAt)}</span>,
          })}
        </Prompt>
      )}
      {segment && !(segment.kind === "credits" && meta && next && (counting || starting)) && (
        <div {...hold} className={promptEnter}>
          <Button
            size={mini ? "sm" : "lg"}
            variant="light"
            className="shadow-[0_18px_48px_-12px_rgb(0_0_0/0.7)]"
            onClick={() => skipSegment(segment)}
          >
            {skipLabels[segment.kind]}
            <SkipForward className="fill-current" />
          </Button>
        </div>
      )}
      {meta && next && (counting || starting) && (
        <NextEpisode
          profileId={profileId}
          meta={meta}
          next={next}
          settings={settings}
          remaining={Math.max(0, state.duration - state.position)}
          share={from === undefined ? 0 : (state.position - from) / (state.duration - from)}
          starting={starting}
          mini={mini}
          compact={touchLayout}
          onPlay={startNext}
          onCancel={() => setCancelled(true)}
          onStart={(prepared) => void playNext(prepared)}
        />
      )}
    </div>
  );
}

// "Resumed at 12:34 · Start over" on touch: a small quiet pill in the top
// corner under the top row, so it stays out of the picture.
export function ResumePill({
  faded,
  hold,
  resumedAt,
  onStartOver: startOver,
}: {
  faded: string | false;
  hold: { onPointerEnter: () => void; onPointerLeave: () => void };
  resumedAt: number;
  onStartOver: () => void;
}) {
  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-x-0 top-[calc(3.5rem+env(safe-area-inset-top))] flex justify-start ps-[max(1rem,env(safe-area-inset-left))] pe-4 *:pointer-events-auto",
        faded,
      )}
    >
      <Prompt
        {...hold}
        className="gap-2 rounded-full py-1 ps-3 pe-1"
        action={
          <Button
            size="sm"
            variant="light"
            className="h-7 rounded-full px-2.5 text-xs"
            onClick={startOver}
          >
            <RotateCcw className="size-3" />
            {t("Start over")}
          </Button>
        }
      >
        <span className="text-xs text-white/80">
          {tx("Resumed at {time}", {
            time: <span className="tnum">{formatTime(resumedAt)}</span>,
          })}
        </span>
      </Prompt>
    </div>
  );
}
