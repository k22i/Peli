import { Slider } from "@base-ui/react/slider";
import { Pause, Play, RotateCcw, RotateCw, Tv, Volume2, VolumeX, X } from "lucide-react";
import { useState, type ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { viaProxy } from "@/lib/artwork-url";
import { castProblem, useCast, useCastActions, type CastState } from "@/lib/cast";
import { t, tn } from "@/lib/i18n";
import { formatTime, latestOnly, useAhead } from "@/lib/player";
import { cn } from "@/lib/utils";

// What's playing on a TV, floating over the pages while it does (ADR-0068).
export function CastBar() {
  const state = useCast();
  if (state.status === "idle") return null;
  return <Bar state={state} />;
}

const skip = 10;

// Above the floating tab bar while that shows, else just off the bottom edge.
// The bar also gives its room up: toasts stand above it, and a page's last
// row scrolls clear of it.
const layout = `
:root { --cast-bar-bottom: max(env(safe-area-inset-bottom), 1rem); }
:root[data-tabs] { --cast-bar-bottom: var(--tabs-float); }
:root[data-cast-bar] [data-slot="toast-viewport"][data-position*="bottom"] {
  bottom: calc(var(--cast-bar-bottom) + var(--cast-bar-h, 7rem) + 0.5rem);
}
:root[data-cast-bar] #content::after {
  content: "";
  display: block;
  height: calc(var(--cast-bar-h, 7rem) + 1rem);
}
`;

// Tells the styles above that the bar is up, and how tall it is.
function measure(node: HTMLElement | null) {
  if (!node) return undefined;
  const root = document.documentElement;
  root.setAttribute("data-cast-bar", "");
  const observer =
    typeof ResizeObserver === "function"
      ? new ResizeObserver(() => root.style.setProperty("--cast-bar-h", `${node.offsetHeight}px`))
      : undefined;
  observer?.observe(node);
  return () => {
    observer?.disconnect();
    root.removeAttribute("data-cast-bar");
    root.style.removeProperty("--cast-bar-h");
  };
}

function Bar({ state }: { state: CastState }) {
  const actions = useCastActions();
  const [paused, setPaused] = useAhead(state.status === "paused", Object.is);
  const [position, setPosition] = useAhead(state.position, (a, b) => Math.abs(a - b) < 2);
  const [volume, setVolume] = useAhead(state.volume, (a, b) => Math.abs(a - b) < 0.02);
  const [muted, setMuted] = useAhead(state.muted, Object.is);
  // Where a drag of the seek bar is, until it's let go.
  const [dragged, setDragged] = useState<number>();
  const [sendVolume] = useState(() => latestOnly(async (to: number) => actions.setVolume(to)));

  const tv = state.device?.name;
  const failed = state.status === "error";
  const over = failed || state.status === "ended";
  const connecting = state.status === "connecting" || state.status === "loading";
  const waiting = connecting || state.status === "buffering";
  const status = failed
    ? castProblem(state.error)
    : state.status === "ended"
      ? tv === undefined
        ? t("Finished on the TV")
        : t("Finished on {tv}", { tv })
      : state.status === "connecting"
        ? tv === undefined
          ? t("Connecting to the TV…")
          : t("Connecting to {tv}…", { tv })
        : state.status === "loading"
          ? tv === undefined
            ? t("Loading on the TV…")
            : t("Loading on {tv}…", { tv })
          : state.status === "buffering"
            ? tv === undefined
              ? t("Buffering on the TV…")
              : t("Buffering on {tv}…", { tv })
            : tv === undefined
              ? t("Playing on the TV")
              : t("Playing on {tv}", { tv });
  const known = state.duration > 0;
  const at = dragged ?? position;
  const seek = (to: number) => {
    const clamped = Math.min(Math.max(0, to), state.duration);
    setPosition(clamped);
    actions.seek(clamped);
  };

  return (
    <section
      ref={measure}
      aria-label={t("Playing on a TV")}
      className={cn(
        "material-bar hairline fixed end-3 start-[calc(var(--ipad-sidebar,0px)+0.75rem)] bottom-(--cast-bar-bottom) z-30 mx-auto flex max-w-2xl flex-col gap-2 rounded-3xl p-3 shadow-pop",
        "starting:opacity-0 motion-safe:transition-[translate,opacity] motion-safe:duration-300 motion-safe:starting:translate-y-4",
      )}
    >
      <style>{layout}</style>
      <div className="flex items-center gap-3">
        {state.poster ? (
          <img
            src={viaProxy(state.poster)}
            alt=""
            className="h-14 w-10 shrink-0 rounded-lg object-cover"
          />
        ) : (
          <Tv aria-hidden className="size-6 shrink-0 text-muted-foreground" />
        )}
        <div className="min-w-0 flex-1">
          <p className="truncate font-semibold">
            {state.title}
            {state.subtitle && (
              <span className="font-normal text-muted-foreground">{` · ${state.subtitle}`}</span>
            )}
          </p>
          <p
            role={failed ? "alert" : "status"}
            className={cn(
              "flex items-center gap-1.5 text-small",
              failed ? "text-destructive" : "text-muted-foreground",
            )}
          >
            {waiting && <Spinner aria-hidden className="size-3.5 shrink-0" />}
            {status}
          </p>
        </div>
        {failed && actions.canRetry() && (
          <Button variant="secondary" onClick={() => actions.retry(state.position)}>
            {t("Try again")}
          </Button>
        )}
        <Control label={over ? t("Close") : t("Stop playing on the TV")} onClick={actions.stop}>
          <X />
        </Control>
      </div>
      {!over && (
        <>
          <div className="flex items-center gap-2 text-small tnum">
            <span className="min-w-[5ch]">{formatTime(at)}</span>
            <Range
              label={t("Seek")}
              value={known ? Math.min(at, state.duration) : 0}
              max={known ? state.duration : 1}
              step={skip}
              disabled={!known || connecting}
              text={(value) =>
                t("{position} of {duration}", {
                  position: formatTime(value),
                  duration: formatTime(state.duration),
                })
              }
              onChange={setDragged}
              onCommit={(to) => {
                setDragged(undefined);
                seek(to);
              }}
              className="flex-1"
            />
            <span className="min-w-[6ch] text-end text-muted-foreground">
              {known ? `-${formatTime(state.duration - at)}` : ""}
            </span>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2">
            <Control
              label={tn(skip, "Back {count} second", "Back {count} seconds")}
              onClick={() => seek(position - skip)}
              disabled={!known || connecting}
            >
              <RotateCcw />
            </Control>
            <Control
              label={paused ? t("Play") : t("Pause")}
              disabled={connecting}
              onClick={() => {
                setPaused(!paused);
                if (paused) actions.resume();
                else actions.pause();
              }}
            >
              {paused ? <Play className="fill-current" /> : <Pause className="fill-current" />}
            </Control>
            <Control
              label={tn(skip, "Forward {count} second", "Forward {count} seconds")}
              onClick={() => seek(position + skip)}
              disabled={!known || connecting}
            >
              <RotateCw />
            </Control>
            <div className="ms-auto flex items-center gap-1">
              <Control
                label={muted ? t("Unmute") : t("Mute")}
                onClick={() => {
                  setMuted(!muted);
                  actions.setMuted(!muted);
                }}
              >
                {muted ? <VolumeX /> : <Volume2 />}
              </Control>
              <Range
                label={t("TV volume")}
                value={muted ? 0 : volume}
                max={1}
                step={0.05}
                text={(value) => t("{percent} %", { percent: Math.round(value * 100) })}
                onChange={(to) => {
                  setVolume(to);
                  sendVolume(to);
                }}
                className="w-24"
              />
            </div>
          </div>
        </>
      )}
    </section>
  );
}

function Control({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className="rounded-full"
    >
      {children}
    </Button>
  );
}

function Range({
  label,
  value,
  max,
  step,
  disabled,
  text,
  onChange,
  onCommit,
  className,
}: {
  label: string;
  value: number;
  max: number;
  step: number;
  disabled?: boolean;
  text: (value: number) => string;
  onChange: (value: number) => void;
  onCommit?: (value: number) => void;
  className?: string;
}) {
  return (
    <Slider.Root
      value={value}
      min={0}
      max={max}
      step={step}
      largeStep={step * 3}
      disabled={disabled}
      onValueChange={(next) => onChange(next)}
      onValueCommitted={(next) => onCommit?.(next)}
      className={cn("data-disabled:opacity-40", className)}
    >
      <Slider.Control className="relative flex h-6 cursor-pointer touch-none items-center select-none">
        <Slider.Track className="relative h-1.5 w-full rounded-full bg-foreground/16">
          <Slider.Indicator className="rounded-full bg-foreground" />
          <Slider.Thumb
            aria-label={label}
            getAriaValueText={(_, current) => text(current)}
            className="size-3.5 rounded-full bg-foreground outline-none has-focus-visible:ring-2 has-focus-visible:ring-ring"
          />
        </Slider.Track>
      </Slider.Control>
    </Slider.Root>
  );
}
