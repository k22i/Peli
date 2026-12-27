import { useQuery } from "@tanstack/react-query";
import { useCanGoBack, useNavigate, useRouter, useRouterState } from "@tanstack/react-router";
import {
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Maximize,
  Minimize,
  Pause,
  Play,
  Volume2,
  VolumeX,
} from "lucide-react";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";

import { AddonStreamMenu } from "@/components/livetv/addon-channels";
import { SeekBar } from "@/components/player/seek-bar";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { locale, t } from "@/lib/i18n";
import {
  channelsIn,
  clockLabel,
  neighbourChannel,
  nowNextFor,
  nowNextQuery,
  useFavourites,
  useLiveChannels,
  usePlayCatchUp,
  usePlayChannel,
  type LivePlay,
} from "@/lib/livetv";
import { isIOS, isTouch } from "@/lib/platform";
import {
  latestOnly,
  Player,
  useAhead,
  useIdle,
  usePlayerEnded,
  usePlayerState,
} from "@/lib/player";
import { useCurrentProfile } from "@/lib/profile";
import { cn } from "@/lib/utils";

// The player screen for a live channel (ADR-0066, W7). It is deliberately
// small: a live stream has no progress, resume, watched marks, next episode,
// skip markers, downloads, seek previews, stream switcher or party, and none
// of them belong here. What it has is the channel, what it shows now, the
// group's neighbours (Page Up and Page Down) and, when mpv reports a DVR
// window, a seek bar with Go live.
//
// The stream was already loaded (Player.Load) by usePlayChannel before this
// screen opened, so nothing here loads a channel except a channel change.
// A programme played from its start (catch-up) is titled with the programme,
// has no LIVE badge, and offers Go live. A channel from an addon (live.addon)
// is known only by the player state's title, with no guide and no neighbours.
//
// A channel change replaces the history entry; PlayerPage keys this screen on
// the channel id, so a new one mounts with its own state.

// How long the pointer and keys can be still before the controls hide.
const idleAfter = 3000;

// A swipe on the touch channel strip, in px: up is the next channel.
const swipeStep = 40;

// The arrows' steps: volume in percent, and a seek in seconds.
const volumeStep = 5;
const skipBy = 10;

// "Go live" hides near the live edge: a seek under this many seconds behind
// it would move the picture by nothing worth a button.
const liveEdge = 10;

export function LivePlayer({ live }: { live: LivePlay }) {
  const router = useRouter();
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const profileId = useCurrentProfile().id ?? 0;

  const { channels } = useLiveChannels(profileId);
  const favourites = useFavourites(profileId);
  const channel = channels.find((each) => each.id === live.channelId);
  // The channels Page Up and Page Down move through: the group the /live page
  // opened this channel from (all of them for "").
  const strip = useMemo(
    () => (live.addon ? [] : channelsIn(channels, live.group, favourites, "")),
    [channels, live.addon, live.group, favourites],
  );
  const stateTitle = useRouterState({ select: (at) => at.location.state.player?.title });
  const sourceUrl = useRouterState({
    select: (at) => at.location.state.player?.source?.url,
  });
  const catchUp = live.catchUp;
  const previous = useMemo(
    () => neighbourChannel(strip, live.channelId, -1),
    [strip, live.channelId],
  );
  const next = useMemo(() => neighbourChannel(strip, live.channelId, 1), [strip, live.channelId]);

  const nowNext = nowNextFor(
    useQuery(nowNextQuery(profileId, catchUp || live.addon ? [] : [live.channelId])).data,
    live.channelId,
  );
  const now = nowNext?.now ?? undefined;
  const upcoming = nowNext?.next ?? undefined;
  // The programme being replayed, else the guide's title when there is one,
  // else the channel. An addon channel's name is the state's title.
  const heading =
    (catchUp || live.addon ? stateTitle : now?.title || channel?.name) || t("Live TV");
  const channelName = channel?.name ?? "";

  const state = usePlayerState();
  const play = usePlayChannel();
  const replay = usePlayCatchUp();
  const goLive = () => {
    if (channel) void play(channel, live.group, { replace: true });
  };

  // A live stream that ends — eof or error — has stopped playing: the channel
  // went away. It is never the film player's error screen.
  // Kept with the stream it happened to, so another one (Go live, an addon's
  // other stream) starts clean.
  const [failure, setFailure] = useState<{ url: string | undefined }>();
  const failed = failure !== undefined && failure.url === sourceUrl;
  usePlayerEnded(({ reason }) => {
    // A replay that runs out carries on with what the channel shows now.
    if (catchUp && reason === "eof" && channel) goLive();
    else setFailure({ url: sourceUrl });
  });

  const [idle, wake, hideControls] = useIdle(idleAfter);
  // The controls show while the pointer is about, and stay up while paused or
  // failed: there is nothing else to look at then.
  const shown = !idle || state.paused || failed;

  const touch = isTouch();
  const ios = isIOS();
  const seekable = state.seekable && state.duration > 0;

  // The volume the user just set, shown until the player's own catches up.
  const [volume, setVolume] = useAhead(state.volume, (a, b) => Math.abs(a - b) < 1.5);
  // A drag or a key burst sends one call at a time, the newest next.
  const [scrub] = useState(() => latestOnly((position: number) => Player.Scrub(position)));
  const [seek] = useState(() => latestOnly((position: number) => Player.Seek(position)));
  const [volumer] = useState(() => latestOnly(Player.SetVolume));

  const leave = () => (canGoBack ? router.history.back() : void navigate({ to: "/live" }));
  const togglePause = () => void Player.SetPaused(!state.paused).catch(() => {});
  const toggleMute = () => void Player.SetMuted(!state.muted).catch(() => {});
  const toggleFullscreen = () => void Player.SetFullscreen(!state.fullscreen).catch(() => {});
  // A channel change loads the new stream and replaces the history entry, so
  // Back leaves the player rather than walking back through the channels.
  const playNeighbour = (step: 1 | -1) => {
    const wanted = neighbourChannel(strip, live.channelId, step);
    if (wanted) void play(wanted, live.group, { replace: true });
  };
  const changeVolume = (to: number) => {
    setVolume(to);
    volumer(to);
  };
  const stepVolume = (by: number) => changeVolume(Math.max(0, Math.min(100, volume + by)));

  // What the OS shows as playing, and what its media keys play and pause.
  useEffect(() => {
    Player.SetNowPlaying({ title: heading, subtitle: channelName }).catch(() => {});
  }, [heading, channelName]);

  const onKey = useEffectEvent((event: KeyboardEvent) => {
    wake();
    // A field keeps its own keys: the volume slider's arrows move it, as the
    // browser does.
    if (event.target instanceof HTMLInputElement) return;
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    const key = event.key.toLowerCase();
    // Held down, the arrows go on; a press acts once.
    if (key === "arrowup" || key === "arrowdown") {
      event.preventDefault();
      return stepVolume(key === "arrowup" ? volumeStep : -volumeStep);
    }
    if (key === "arrowleft" || key === "arrowright") {
      if (!state.seekable) return;
      event.preventDefault();
      void Player.SeekBy(key === "arrowleft" ? -skipBy : skipBy).catch(() => {});
      return;
    }
    if (event.repeat) return;
    switch (key) {
      case " ":
      case "k":
        event.preventDefault();
        return togglePause();
      case "m":
        event.preventDefault();
        return toggleMute();
      case "f":
        // iOS has no full screen: the picture is the whole app already.
        if (ios) return;
        event.preventDefault();
        return toggleFullscreen();
      case "escape":
        if (state.fullscreen) Player.SetFullscreen(false).catch(() => {});
        else leave();
        return;
      case "pageup":
        event.preventDefault();
        return playNeighbour(-1);
      case "pagedown":
        event.preventDefault();
        return playNeighbour(1);
      default:
        return undefined;
    }
  });
  // The one listener, attached after each render so it always sees the
  // current channel, state and group (as the film player's keys do).
  useEffect(() => {
    const listener = (event: KeyboardEvent) => onKey(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  });

  // The picture itself, as the film player has it: a button, so a tap on the
  // picture is not a click on a static element (jsx-a11y) and the touch
  // layouts can tell the picture from the controls. The keyboard is the
  // window listener's, so it takes no focus of its own.
  const surface = useRef<HTMLButtonElement>(null);
  // The channel strip's swipe: up for the next channel, down for the previous
  // one, as the list reads.
  const downY = useRef(0);

  return (
    <div
      className={cn("fixed inset-0 select-none text-white", !shown && "cursor-none")}
      onPointerMove={wake}
      // A touch on the picture is the tap's to judge (onClick below): woken
      // here first, the controls it should show would be up already, and the
      // tap hid them again.
      onPointerDown={(event) => {
        if (event.pointerType !== "touch" || event.target !== surface.current) wake();
      }}
    >
      {/* A tap on the picture shows or hides the controls on touch; a mouse
          wakes them by moving. */}
      <button
        ref={surface}
        type="button"
        tabIndex={-1}
        aria-hidden
        className={cn("absolute inset-0 outline-none", !shown && "cursor-none")}
        onClick={() => {
          if (!touch) return;
          if (shown) hideControls();
          else wake();
        }}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 top-0 h-40 bg-linear-to-b from-black/70 to-transparent"
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-40 bg-linear-to-t from-black/70 to-transparent"
      />

      {failed && (
        <div className="absolute inset-0 grid place-items-center p-6">
          <div className="rounded-2xl bg-black/70 p-6 text-center backdrop-blur">
            <h2 className="text-lg font-semibold">{t("Channel unavailable")}</h2>
            <p className="mt-1 text-white/70">
              {t("{name} isn’t playing right now.", { name: channelName || heading })}
            </p>
            {!live.addon && (
              <div className="mt-4 flex justify-center gap-2">
                <Button
                  variant="light"
                  onClick={() => {
                    // The same channel again can be the same link, so the
                    // failure has to be cleared here.
                    setFailure(undefined);
                    if (!catchUp) goLive();
                    else if (channel)
                      void replay(channel, { ...catchUp, title: heading }, live.group, {
                        replace: true,
                      });
                  }}
                  disabled={channel === undefined}
                >
                  {t("Try again")}
                </Button>
                {next && (
                  <Button variant="outline" onClick={() => playNeighbour(1)}>
                    {t("Next channel")}
                  </Button>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {(state.loading || state.buffering) && !failed && (
        <div className="pointer-events-none absolute inset-0 grid place-items-center">
          <Spinner aria-label={t("Loading")} className="size-8" />
        </div>
      )}

      <div className={cn("transition-opacity", !shown && "pointer-events-none opacity-0")}>
        {/* The top row is a drag strip, clear of the window's buttons on the
        left, as the film player's is. */}
        <div
          className={cn(
            "drag-region absolute inset-x-0 top-0 flex items-start gap-4",
            touch
              ? "pt-[calc(0.5rem+env(safe-area-inset-top))] pr-[calc(0.75rem+env(safe-area-inset-right))] pl-[calc(0.75rem+env(safe-area-inset-left))]"
              : "pt-3 pr-5 pl-[5.75rem]",
          )}
        >
          <Button variant="ghost" size="icon" aria-label={t("Back")} onClick={leave}>
            <ChevronLeft />
          </Button>
          <div className="flex min-w-0 flex-col gap-1">
            <p className="flex items-center gap-2 text-small font-medium">
              {!catchUp && (
                <span className="rounded-sm bg-red-600 px-1.5 py-0.5 text-[0.6875rem] font-bold tracking-wide">
                  {t("LIVE")}
                </span>
              )}
              {channel && (
                <>
                  <span className="tnum">{channel.number}</span>
                  <span className="truncate">{channel.name}</span>
                </>
              )}
            </p>
            <h1 className="truncate text-xl font-semibold">{heading}</h1>
            {catchUp && (
              <p className="text-small text-white/70 tnum">
                {weekday.format(catchUp.start)} {clockLabel(catchUp.start)}–
                {clockLabel(catchUp.stop)}
              </p>
            )}
            {now && (
              <p className="text-small text-white/70 tnum">
                {upcoming
                  ? t("{start}–{stop} · Next {nextStart} {title}", {
                      start: clockLabel(now.start),
                      stop: clockLabel(now.stop),
                      nextStart: clockLabel(upcoming.start),
                      title: upcoming.title,
                    })
                  : `${clockLabel(now.start)}–${clockLabel(now.stop)}`}
              </p>
            )}
          </div>
        </div>

        <div className="absolute inset-x-0 bottom-0 flex flex-col gap-3 p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))]">
          {touch && !live.addon && (
            <nav
              aria-label={t("Channels")}
              className="mx-auto flex items-center gap-3 rounded-full bg-black/50 px-4 py-2 backdrop-blur"
              onPointerDown={(event) => {
                event.stopPropagation();
                downY.current = event.clientY;
              }}
              onPointerUp={(event) => {
                event.stopPropagation();
                const dy = event.clientY - downY.current;
                if (dy < -swipeStep) playNeighbour(1);
                else if (dy > swipeStep) playNeighbour(-1);
              }}
            >
              {previous && <span className="text-white/60">{previous.name}</span>}
              <span className="font-semibold">{channelName || heading}</span>
              {next && <span className="text-white/60">{next.name}</span>}
            </nav>
          )}

          {/* A DVR window or a replay: mpv can seek, so the picture can go back
          and catch up. A plain live stream has nothing to seek through. */}
          {(seekable || catchUp) && (
            <div className="flex items-center justify-end gap-4">
              {seekable && (
                <div className="min-w-0 flex-1">
                  <SeekBar
                    position={state.position}
                    duration={state.duration}
                    buffered={state.buffered}
                    segments={[]}
                    playing={!state.paused}
                    onScrub={scrub}
                    onSeek={seek}
                    onDraggingChange={noDragging}
                    touch={touch}
                  />
                </div>
              )}
              {/* A replay's live is the channel; a DVR window's is its end. */}
              {(catchUp || state.duration - state.position > liveEdge) && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={catchUp !== undefined && channel === undefined}
                  onClick={() =>
                    catchUp ? goLive() : void Player.Seek(state.duration).catch(() => {})
                  }
                >
                  {t("Go live")}
                </Button>
              )}
            </div>
          )}

          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="icon"
              aria-label={state.paused ? t("Play") : t("Pause")}
              onClick={togglePause}
            >
              {state.paused ? <Play /> : <Pause />}
            </Button>
            {!live.addon && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("Previous channel")}
                onClick={() => playNeighbour(-1)}
                disabled={previous === undefined}
              >
                <ChevronUp />
              </Button>
            )}
            {!live.addon && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("Next channel")}
                onClick={() => playNeighbour(1)}
                disabled={next === undefined}
              >
                <ChevronDown />
              </Button>
            )}
            <Button
              variant="ghost"
              size="icon"
              aria-label={state.muted ? t("Unmute") : t("Mute")}
              onClick={toggleMute}
            >
              {state.muted ? <VolumeX /> : <Volume2 />}
            </Button>
            {/* A finger changes the device's volume instead (iOS), so the
            slider is the desktop's. */}
            {!touch && (
              <input
                type="range"
                min={0}
                max={100}
                step={1}
                aria-label={t("Volume")}
                value={volume}
                onChange={(event) => changeVolume(Number(event.target.value))}
                className="w-24 accent-white"
              />
            )}
            <div className="flex-1" />
            {live.addon && <AddonStreamMenu />}
            {!ios && (
              <Button
                variant="ghost"
                size="icon"
                aria-label={state.fullscreen ? t("Exit full screen") : t("Full screen")}
                onClick={toggleFullscreen}
              >
                {state.fullscreen ? <Minimize /> : <Maximize />}
              </Button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

const weekday = new Intl.DateTimeFormat(locale(), { weekday: "short" });

// The seek bar asks when a drag begins and ends; nothing here fades for a
// scrub.
const noDragging = () => {};
