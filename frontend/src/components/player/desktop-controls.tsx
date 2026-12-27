import type { ReactNode } from "react";
import type { HistoryState } from "@tanstack/react-router";
import {
  AudioLines,
  Captions,
  ChevronLeft,
  Keyboard,
  Layers,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Users,
} from "lucide-react";

import { ReactionBar } from "@/components/party/reaction-bar";
import { ControlButton, PanelButton, VolumeControl } from "@/components/player/control-button";
import { PlayerEndsAt } from "@/components/player/ends-at";
import { MoreMenu } from "@/components/player/more-menu";
import { SeekBar } from "@/components/player/seek-bar";
import { SpeedMenu } from "@/components/player/speed-menu";
import type { NextUp } from "@/components/player/use-next-up";
import type { PictureAndSound } from "@/components/player/use-picture-and-sound";
import { skip, type PlaybackControls } from "@/components/player/use-playback-controls";
import type { PlayerParty } from "@/components/player/use-player-party";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import type { SleepControls } from "@/components/player/use-sleep-timer";
import type { SubtitleTracks } from "@/components/player/use-subtitle-tracks";
import { chapterAt } from "@/lib/chapters";
import { feature } from "@/lib/features";
import { t } from "@/lib/i18n";
import { formatTime, type PlayerState } from "@/lib/player";
import type { useSeekPreviews } from "@/lib/previews";
import { sleepChoiceOf, sleepHint } from "@/lib/sleep-timer";
import { torrentStatusText, type useTorrentStatus } from "@/lib/torrent";
import { cn } from "@/lib/utils";

// The desktop's controls, and the mini player's: the top bar and the dock
// with the timeline across and the transport under it.
export function DesktopControls({
  playing,
  state,
  ready,
  hold,
  layout: { mini, touch, reactionRow, hours },
  desktopControls,
  sheets,
  transport,
  subtitles: { audioTracks, subtitleId, subtitlesMenu },
  picture,
  nextUp: { segments, episodeList },
  party: { party, partyChat },
  sleeping: { sleep, sleepFor, changeSleep },
  previews,
  torrentStatus,
  onBack: leave,
  castButton,
}: {
  playing: HistoryState["player"];
  state: PlayerState;
  ready: boolean;
  hold: { onPointerEnter: () => void; onPointerLeave: () => void };
  layout: { mini: boolean; touch: boolean; reactionRow: boolean; hours: boolean };
  desktopControls: boolean;
  sheets: PlayerSheets;
  transport: PlaybackControls;
  subtitles: SubtitleTracks;
  picture: PictureAndSound;
  nextUp: NextUp;
  party: PlayerParty;
  sleeping: SleepControls;
  previews: ReturnType<typeof useSeekPreviews>;
  torrentStatus: ReturnType<typeof useTorrentStatus>;
  onBack: () => void;
  // The way to a TV (ADR-0068).
  castButton: ReactNode;
}) {
  const watching = playing?.watching;
  const {
    fullscreen,
    panel,
    setPanel,
    pictureOpen,
    setPictureOpen,
    helpOpen,
    setHelpOpen,
    speedOpen,
    setSpeedOpen,
    moreOpen,
    setMoreOpen,
    statsOpen,
    setStatsOpen,
    switcherOpen,
    episodesOpen,
    partyOpen,
    openSwitcher,
    openEpisodes,
    openParty,
    openPanel,
    openPicture,
    toggleFullscreen,
    toggleMini,
  } = sheets;
  const {
    known,
    paused,
    position,
    volume,
    volumeMax,
    muted,
    speed,
    loop,
    seeker,
    setDragging,
    chapters,
    togglePause,
    seek,
    changeVolume,
    toggleMute,
    changeSpeed,
    changeLoop,
    stepLoop,
    goToChapter,
    takeScreenshot,
  } = transport;
  const timeShown = known && !mini;

  const playButton = (
    <ControlButton
      label={paused ? t("Play") : t("Pause")}
      icon={paused ? Play : Pause}
      onClick={togglePause}
      aria-keyshortcuts="Space K"
      disabled={!ready}
      fill
      large={!mini}
    />
  );
  const volumeControl = (
    <VolumeControl
      muted={muted}
      volume={volume}
      volumeMax={volumeMax}
      mini={mini}
      onToggleMute={toggleMute}
      onChange={changeVolume}
    />
  );
  const miniButton = feature("miniPlayer") && (
    <ControlButton
      label={mini ? t("Exit mini player") : t("Mini player")}
      icon={PictureInPicture2}
      onClick={toggleMini}
      aria-keyshortcuts="I"
      disabled={!mini && !ready}
    />
  );

  return (
    <>
      {/* Scrims: a band at the top for the title, a deeper one at the
        bottom for the dock. */}
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 bg-linear-to-b from-black/60 via-black/20 to-transparent",
          mini ? "h-16" : "h-36",
        )}
      />
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t from-black/75 via-black/30 to-transparent",
          mini ? "h-24" : "h-64",
        )}
      />

      {/* The top: Back and what's playing on the left; the window's
        actions on the right. A drag strip, clear of the traffic lights. */}
      <div
        {...hold}
        className={cn(
          "drag-region absolute inset-x-0 top-0 flex items-start gap-4",
          mini
            ? "h-14 pt-2 pr-3 pl-2"
            : touch
              ? "pt-[calc(0.5rem+env(safe-area-inset-top))] pr-[calc(0.75rem+env(safe-area-inset-right))] pl-[calc(0.75rem+env(safe-area-inset-left))]"
              : "pt-3 pr-5 pl-[5.75rem]",
        )}
      >
        <ControlButton label={t("Back")} icon={ChevronLeft} onClick={leave} raised />
        {playing?.title && (
          <div
            className={cn(
              "flex min-w-0 flex-col drop-shadow-[0_1px_8px_rgb(0_0_0/0.6)]",
              mini ? "h-10 justify-center" : "gap-1.5 pt-0.5",
            )}
          >
            <h1
              className={cn(
                "truncate",
                mini
                  ? "text-sm font-semibold"
                  : touch
                    ? "font-display text-[1.5rem] leading-none font-normal"
                    : "font-display text-[1.875rem] leading-none font-normal",
              )}
            >
              {playing.title}
            </h1>
            {playing.episode &&
              (!mini && episodeList.length > 0 ? (
                <button
                  type="button"
                  onClick={openEpisodes}
                  className="self-start truncate rounded text-start text-small text-white/75 outline-none transition-colors hover:text-white focus-visible:ring-2 focus-visible:ring-white/70"
                >
                  {playing.episode}
                </button>
              ) : (
                <p className={cn("truncate", mini ? "text-small" : "text-small text-white/75")}>
                  {playing.episode}
                </p>
              ))}
          </div>
        )}
        {!mini && (
          <div className="ms-auto flex shrink-0 items-center gap-1">
            {torrentStatus?.active && (
              <p
                aria-label={t("Torrent status")}
                className="me-2 rounded-full bg-black/45 px-3 py-1.5 text-small text-white/85 tnum backdrop-blur-md"
              >
                {torrentStatusText(torrentStatus)}
              </p>
            )}
            {feature("party") && (watching || party) && (
              <ControlButton
                label={party ? t("Watch party") : t("Start a watch party")}
                icon={Users}
                onClick={openParty}
                aria-keyshortcuts="W"
                aria-expanded={partyOpen}
                className={cn(
                  party && "bg-white/12",
                  partyChat.unread > 0 &&
                    "after:absolute after:top-1.5 after:right-1.5 after:size-2 after:rounded-full after:bg-[#ffb547]",
                )}
              />
            )}
            {episodeList.length > 0 && (
              <ControlButton
                label={t("Episodes")}
                icon={Layers}
                onClick={openEpisodes}
                aria-keyshortcuts="E"
                aria-expanded={episodesOpen}
              />
            )}
            {watching && feature("streamSwitcher") && (
              <ControlButton
                label={t("Streams")}
                icon={ListVideo}
                onClick={openSwitcher}
                aria-keyshortcuts="S"
                aria-expanded={switcherOpen}
              />
            )}
            {desktopControls && (
              <ControlButton
                label={t("Keyboard shortcuts")}
                icon={Keyboard}
                onClick={() => {
                  setPanel(undefined);
                  setPictureOpen(false);
                  setHelpOpen(!helpOpen);
                }}
                aria-keyshortcuts="Shift+?"
                aria-expanded={helpOpen}
              />
            )}
            {miniButton}
            {desktopControls && (
              <ControlButton
                label={fullscreen ? t("Exit full screen") : t("Full screen")}
                icon={fullscreen ? Minimize : Maximize}
                onClick={toggleFullscreen}
                aria-keyshortcuts="F"
              />
            )}
          </div>
        )}
      </div>

      {/* The dock: the timeline across, and the transport under it. */}
      <div
        {...hold}
        className={cn(
          "absolute flex flex-col",
          mini
            ? "inset-x-2 bottom-2 gap-1 rounded-2xl px-3 py-2 material-media"
            : touch
              ? "inset-x-0 bottom-0 h-(--dock-h) justify-end gap-1 ps-[calc(1rem+env(safe-area-inset-left))] pe-[calc(1rem+env(safe-area-inset-right))] pb-[calc(0.75rem+env(safe-area-inset-bottom))]"
              : "inset-x-0 bottom-0 h-(--dock-h) justify-end gap-1 px-8 pb-5",
        )}
      >
        {/* The party's reactions (ADR-0051): centred over the timeline,
              so reacting is a move of the cursor and a click. Inside the
              dock, they fade with it. */}
        {reactionRow && <ReactionBar chrome />}
        <div className="flex items-center gap-4">
          {timeShown && (
            <p
              data-testid="elapsed"
              className={cn(
                "shrink-0 text-small font-[590] text-white tnum",
                hours ? "w-[7ch]" : "w-[5ch]",
              )}
            >
              {formatTime(position)}
            </p>
          )}
          <div className="min-w-0 flex-1">
            <SeekBar
              position={position}
              duration={state.duration}
              buffered={state.buffered}
              segments={segments}
              loop={loop}
              playing={!paused && ready}
              preview={previews.near}
              onPreviewWant={previews.want}
              onScrub={(to) => ready && seeker({ to, exact: false })}
              onSeek={seek}
              onDraggingChange={setDragging}
            />
          </div>
          {timeShown && (
            <p
              data-testid="remaining"
              className={cn(
                "shrink-0 text-end text-small font-[590] text-white/70 tnum",
                hours ? "w-[8ch]" : "w-[6ch]",
              )}
            >
              -{formatTime(Math.max(0, state.duration - position))}
            </p>
          )}
          {timeShown && !mini && (
            <PlayerEndsAt
              remaining={Math.max(0, state.duration - position)}
              speed={speed}
              className="-ms-2 text-small font-[590]"
            />
          )}
        </div>
        {mini ? (
          <div className="flex items-center gap-1">
            {playButton}
            {volumeControl}
            {known && (
              <p className="ms-1 truncate text-small text-white tnum">
                {formatTime(position)} / {formatTime(state.duration)}
              </p>
            )}
            <div className="ms-auto flex items-center gap-1">{miniButton}</div>
          </div>
        ) : (
          <div
            className={cn(
              touch
                ? "flex flex-col items-center gap-1"
                : "grid grid-cols-[1fr_auto_1fr] items-center",
            )}
          >
            {!touch && <div className="flex items-center gap-1">{volumeControl}</div>}
            <div className="flex items-center gap-4">
              <ControlButton
                label={t("Back 10 seconds")}
                icon={RotateCcw}
                aria-keyshortcuts="ArrowLeft"
                onClick={() => seek(position - skip)}
                disabled={!ready || !known}
                badge={skip}
              />
              {playButton}
              <ControlButton
                label={t("Forward 10 seconds")}
                icon={RotateCw}
                aria-keyshortcuts="ArrowRight"
                onClick={() => seek(position + skip)}
                disabled={!ready || !known}
                badge={skip}
              />
            </div>
            <div
              className={cn(
                "flex items-center gap-1.5",
                touch ? "justify-center" : "justify-self-end",
              )}
            >
              {castButton}
              {ready && (
                <SpeedMenu
                  speed={speed}
                  onChange={changeSpeed}
                  open={speedOpen}
                  onOpenChange={setSpeedOpen}
                />
              )}
              {ready && subtitlesMenu && (
                <PanelButton
                  label={t("Subtitles")}
                  icon={Captions}
                  active={panel !== undefined && panel !== "audio"}
                  on={subtitleId > 0}
                  onClick={() => openPanel("subtitles")}
                  shortcut="V"
                />
              )}
              {ready && audioTracks.length > 1 && (
                <PanelButton
                  label={t("Audio")}
                  icon={AudioLines}
                  active={panel === "audio"}
                  onClick={() => openPanel("audio")}
                />
              )}
              {ready && feature("playerPanels") && (
                <PanelButton
                  label={t("Picture and sound")}
                  icon={SlidersHorizontal}
                  active={pictureOpen}
                  on={picture.changed}
                  onClick={openPicture}
                  shortcut="P"
                />
              )}
              {ready && feature("playerPanels") && (
                <MoreMenu
                  open={moreOpen}
                  onOpenChange={setMoreOpen}
                  chapters={{
                    chapters,
                    current: chapterAt(chapters, position),
                    onPick: (index) =>
                      goToChapter(chapters[index] && { index, chapter: chapters[index] }),
                  }}
                  loop={{
                    loop,
                    onNext: stepLoop,
                    onClear: () => changeLoop({}, t("A–B loop off")),
                  }}
                  onScreenshot={takeScreenshot}
                  stats={{ open: statsOpen, onToggle: () => setStatsOpen(!statsOpen) }}
                  sleep={{
                    choice: sleepChoiceOf(sleep),
                    hint: sleepHint(sleep, sleepFor),
                    episodeKnown: known,
                    onChange: changeSleep,
                  }}
                />
              )}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
