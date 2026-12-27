import { useQuery } from "@tanstack/react-query";
import { Eye, Play, X } from "lucide-react";
import { useEffect, useEffectEvent } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import type { Meta } from "@/lib/addon-protocol";
import { sharper, viaProxy } from "@/lib/artwork-url";
import { t, tn, tx } from "@/lib/i18n";
import { usePreparedNext, type PreparedNext } from "@/lib/next-episode";
import { isIOS } from "@/lib/platform";
import { formatTime } from "@/lib/player";
import type { ProfileSettings } from "@bindings/store";
import { resolutionLabel } from "@/lib/stream-labels";
import { useSpoilers } from "@/lib/spoilers";
import {
  episodeCode,
  titleProgressQuery,
  titleState,
  titleWatchedQuery,
  type Episode,
} from "@/lib/title";
import { promptEnter, promptSurface } from "@/components/player/prompt";
import { cn } from "@/lib/utils";

// The next-episode card (#65): mounted from where the episode counts as
// watched, it gets the next one ready and counts down to the end. Play now
// (or the end) sets `starting`; once the next is ready, or there's no
// stream for it, onStart gets what was found and the card hides. In the
// mini player (#70) it's smaller, without the thumbnail. A strong media-glass
// card (#121): the player lays it out above the control bar, at the end, and
// its text is plain white so it reads over a white frame too.
export function NextEpisode({
  profileId,
  meta,
  next,
  settings,
  remaining,
  share,
  starting,
  mini = false,
  compact = false,
  onPlay,
  onCancel,
  onStart,
}: {
  profileId: number;
  meta: Meta;
  next: Episode;
  settings: ProfileSettings | undefined;
  // Seconds to the end, and how far through the countdown, 0 to 1.
  remaining: number;
  share: number;
  starting: boolean;
  mini?: boolean;
  // The touch player's (#130): 240 pt wide, without the thumbnail.
  compact?: boolean;
  onPlay: () => void;
  onCancel: () => void;
  onStart: (prepared: PreparedNext) => void;
}) {
  const prepared = usePreparedNext(profileId, meta, next, settings);
  const spoilers = useSpoilers(profileId);
  const marks = useQuery(titleWatchedQuery(profileId, meta.id)).data ?? [];
  const progress = useQuery(titleProgressQuery(profileId, meta.id)).data ?? [];
  const state = titleState(meta, marks, progress);
  const spoiler = spoilers.hidden(next.id, state.watched(next), state.progress(next) !== undefined);
  // Once: what was found when it was due.
  const start = useEffectEvent(() => onStart(prepared));
  const finding = prepared.status === "finding";
  useEffect(() => {
    if (starting && !finding) start();
  }, [starting, finding]);
  if (starting) return null;

  const name = next.title ? `${episodeCode(next)} · ${next.title}` : episodeCode(next);
  // The countdown runs out along the Play button: it fills as the card waits.
  const fill = Math.round(Math.min(Math.max(share, 0), 1) * 100);
  return (
    <section
      aria-label={t("Next episode")}
      className={cn(
        promptSurface,
        promptEnter,
        "dark flex overflow-hidden",
        mini ? "w-64 flex-col" : compact ? "w-60 flex-col" : "w-[26rem] max-w-full items-stretch",
      )}
    >
      {next.thumbnail && !mini && !compact && (
        <div className="relative w-40 shrink-0 overflow-hidden bg-white/5">
          <img
            decoding="async"
            src={viaProxy(sharper(next.thumbnail, "landscape", isIOS() ? "ios" : "desktop"))}
            alt=""
            className={cn(
              "absolute inset-0 size-full object-cover",
              spoiler && "scale-110 blur-xl",
            )}
            onError={(event) => {
              event.currentTarget.hidden = true;
            }}
          />
          {spoiler && (
            // Spoiler protection: the still stays blurred until revealed.
            <button
              type="button"
              aria-label={t("Reveal {episode}’s picture", { episode: episodeCode(next) })}
              onClick={() => spoilers.reveal(next.id)}
              className="absolute inset-0 grid cursor-pointer place-items-center text-white/80 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <Eye aria-hidden className="size-5" />
            </button>
          )}
        </div>
      )}
      <div
        className={cn("flex min-w-0 flex-1 flex-col", mini || compact ? "gap-2 p-3" : "gap-3 p-4")}
      >
        <div className="flex min-w-0 flex-col gap-1">
          <p className="type-eyebrow text-[#ffc46b]">
            {tx("Up next · {time}", {
              time: (
                <span
                  className="tnum"
                  aria-label={tn(Math.ceil(remaining), "in {count} seconds", "in {count} seconds")}
                >
                  {formatTime(Math.ceil(remaining))}
                </span>
              ),
            })}
          </p>
          <p className="line-clamp-2 text-[0.9375rem] leading-snug font-[620]">{name}</p>
          <p aria-live="polite" className="flex items-center gap-1.5 text-small text-white/60">
            {preparedText(prepared)}
          </p>
        </div>
        <div className="flex gap-2">
          <Button
            size="sm"
            variant="light"
            className="relative flex-1 overflow-hidden"
            onClick={onPlay}
          >
            <span
              aria-hidden
              className="absolute inset-y-0 start-0 bg-black/10"
              style={{ width: `${fill}%` }}
            />
            <Play className="relative fill-current" />
            <span className="relative">
              {prepared.status === "none" ? t("Choose a stream") : t("Play now")}
            </span>
          </Button>
          <Button
            size="icon-sm"
            variant="ghost"
            aria-label={t("Cancel")}
            className="text-white/70 hover:bg-white/12 hover:text-white"
            onClick={onCancel}
          >
            <X />
          </Button>
        </div>
      </div>
    </section>
  );
}

function preparedText(prepared: PreparedNext) {
  if (prepared.status === "finding") {
    return (
      <>
        <Spinner className="size-3" />
        {t("Finding a stream…")}
      </>
    );
  }
  if (prepared.status === "none") return t("No stream found yet");
  if (prepared.status === "downloaded") return t("Downloaded");
  const { candidate, names } = prepared;
  const quality = resolutionLabel(candidate.parsed);
  const addon = names.get(candidate.source);
  if (addon === undefined) {
    return quality ? t("{quality} from an addon", { quality }) : t("From an addon");
  }
  return quality ? t("{quality} from {addon}", { quality, addon }) : t("From {addon}", { addon });
}
