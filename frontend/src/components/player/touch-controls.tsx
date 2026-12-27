import type { ReactNode } from "react";
import type { HistoryState } from "@tanstack/react-router";
import {
  Layers,
  ListVideo,
  Maximize,
  Minimize,
  Pause,
  Play,
  RotateCcw,
  RotateCw,
  SkipForward,
  SlidersHorizontal,
} from "lucide-react";

import { ReactionBar } from "@/components/party/reaction-bar";
import { VolumeControl } from "@/components/player/control-button";
import { PlayerEndsAt } from "@/components/player/ends-at";
import { SeekBar } from "@/components/player/seek-bar";
import {
  GlassButton,
  RowButton,
  ScrubLabel,
  TouchChaptersMenu,
  TouchMoreMenu,
  TouchSpeedMenu,
  TouchTopRow,
} from "@/components/player/touch-chrome";
import type { NextUp } from "@/components/player/use-next-up";
import type { PictureAndSound } from "@/components/player/use-picture-and-sound";
import type { PlaybackControls } from "@/components/player/use-playback-controls";
import type { PlayerParty } from "@/components/player/use-player-party";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import type { SleepControls } from "@/components/player/use-sleep-timer";
import type { SubtitleTracks } from "@/components/player/use-subtitle-tracks";
import { chapterAt, chapterName } from "@/lib/chapters";
import { feature } from "@/lib/features";
import { haptic } from "@/lib/haptics";
import { t, tn } from "@/lib/i18n";
import { segmentAt, segmentNames } from "@/lib/markers";
import { isIOS } from "@/lib/platform";
import { formatTime, Player, type PlayerState } from "@/lib/player";
import type { useSeekPreviews } from "@/lib/previews";
import { sleepChoiceOf, sleepHint } from "@/lib/sleep-timer";
import { cn } from "@/lib/utils";
import { Service as Diagnostics } from "@bindings/diagnostics";

// The touch chrome (#130), after YouTube, Netflix and Infuse: a 44 pt top
// row, the transport at the centre, a thin seek row at the bottom and, for
// a series, a row of text buttons under it. While scrubbing only the seek
// row stays, with the time it goes to large at the centre.
export function TouchControls({
  playing,
  state,
  ready,
  shown,
  faded,
  hold,
  layout: { reactionRow, roomy, bottomRow, volumeSlider, mini, hours },
  devices: { desktopControls, pointerAttached },
  skipBy,
  sheets,
  transport,
  subtitles: { audioTracks, subtitleId, subtitlesMenu },
  picture: { fill, changeFill },
  nextUp: { segments, next, starting, startNext, episodeList },
  party: { party, partyChat },
  sleeping: { sleep, sleepFor, changeSleep },
  previews,
  onLock: lock,
  onBack: leave,
  setNotice,
  castButton,
}: {
  playing: HistoryState["player"];
  state: PlayerState;
  ready: boolean;
  // The controls show.
  shown: boolean;
  // Classes that fade everything but the seek row while scrubbing.
  faded: string | false;
  hold: { onPointerEnter: () => void; onPointerLeave: () => void };
  layout: {
    reactionRow: boolean;
    roomy: boolean;
    bottomRow: boolean;
    volumeSlider: boolean;
    mini: boolean;
    // Hours show in the times.
    hours: boolean;
  };
  devices: { desktopControls: boolean; pointerAttached: boolean };
  skipBy: number;
  sheets: PlayerSheets;
  transport: PlaybackControls;
  subtitles: SubtitleTracks;
  picture: PictureAndSound;
  nextUp: NextUp;
  party: PlayerParty;
  sleeping: SleepControls;
  previews: ReturnType<typeof useSeekPreviews>;
  onLock: () => void;
  onBack: () => void;
  setNotice: (notice: { text: string }) => void;
  // The way to a TV (ADR-0068).
  castButton: ReactNode;
}) {
  const watching = playing?.watching;
  const {
    panel,
    setPanel,
    helpOpen,
    setHelpOpen,
    speedOpen,
    setSpeedOpen,
    chaptersOpen,
    setChaptersOpen,
    showTotal,
    setShowTotal,
    moreOpen,
    setMoreOpen,
    statsOpen,
    setStatsOpen,
    episodesOpen,
    partyOpen,
    openSwitcher,
    openEpisodes,
    openParty,
    openPanel,
    openPicture,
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
    scrub,
    setScrub,
    scrubRate,
    setScrubRate,
    setDragging,
    chapters,
    togglePause,
    seek,
    scrubTo,
    endScrub,
    changeVolume,
    toggleMute,
    changeSpeed,
    changeLoop,
    stepLoop,
    goToChapter,
    takeScreenshot,
  } = transport;
  const scrubbing = scrub !== undefined;
  const reportProblem = () => {
    Diagnostics.ShareLogs().catch(() => setNotice({ text: t("Couldn’t share the logs") }));
  };
  // The top row's Watch party (ADR-0063): the sheet the desktop's W key and
  // Users button open, under the same conditions (a party, or something
  // playing to start one with).
  const touchParty =
    feature("party") && (watching || party)
      ? {
          open: partyOpen,
          inParty: party !== undefined,
          unread: partyChat.unread > 0,
          onOpen: openParty,
        }
      : undefined;

  return (
    <>
      <div
        aria-hidden
        className={cn(
          "pointer-events-none absolute inset-x-0 top-0 h-24 bg-linear-to-b from-black/55 to-transparent transition-opacity duration-200",
          faded,
        )}
      />
      <div
        aria-hidden
        className="pointer-events-none absolute inset-x-0 bottom-0 h-30 bg-linear-to-t from-black/65 to-transparent"
      />
      <TouchTopRow
        {...hold}
        className={faded}
        title={playing?.title}
        episode={playing?.episode}
        onBack={leave}
        onPip={ready && isIOS() ? () => void Player.SetMini(true).catch(() => {}) : undefined}
        onLock={ready ? lock : undefined}
        tracks={
          ready && (subtitlesMenu || audioTracks.length > 1)
            ? {
                open: panel !== undefined,
                on: subtitleId > 0,
                onOpen: () => openPanel("subtitles"),
              }
            : undefined
        }
        party={touchParty}
        more={
          <>
            {castButton}
            {ready && (
              <TouchMoreMenu
                open={moreOpen}
                onOpenChange={setMoreOpen}
                speed={bottomRow ? undefined : { speed, onChange: changeSpeed }}
                chapters={
                  roomy
                    ? undefined
                    : {
                        chapters,
                        current: chapterAt(chapters, position),
                        onPick: (index) =>
                          goToChapter(chapters[index] && { index, chapter: chapters[index] }),
                      }
                }
                fill={bottomRow ? undefined : { active: fill, onToggle: () => changeFill(!fill) }}
                loop={{
                  loop,
                  onNext: stepLoop,
                  onClear: () => changeLoop({}, t("A–B loop off")),
                }}
                onScreenshot={takeScreenshot}
                sleep={{
                  choice: sleepChoiceOf(sleep),
                  hint: sleepHint(sleep, sleepFor),
                  episodeKnown: known,
                  onChange: changeSleep,
                }}
                stats={{ open: statsOpen, onToggle: () => setStatsOpen(!statsOpen) }}
                // The sheet's way in on touch: on iPad (roomy) Picture & sound
                // and Streams live directly in the bottom row.
                onPicture={ready && !roomy ? openPicture : undefined}
                onStreams={watching && !roomy ? openSwitcher : undefined}
                shortcuts={
                  desktopControls
                    ? {
                        open: helpOpen,
                        onToggle: () => {
                          setPanel(undefined);
                          setHelpOpen(!helpOpen);
                        },
                      }
                    : undefined
                }
                onReport={isIOS() ? reportProblem : undefined}
              />
            )}
          </>
        }
      />
      <div
        className={cn(
          "pointer-events-none absolute inset-0 flex items-center justify-center gap-14 transition-opacity duration-200",
          shown && !scrubbing && "*:pointer-events-auto",
          faded,
        )}
      >
        <GlassButton
          label={tn(skipBy, "Back {count} second", "Back {count} seconds")}
          size="skip"
          aria-keyshortcuts="ArrowLeft"
          onClick={() => {
            haptic("light");
            seek(position - skipBy);
          }}
          disabled={!ready || !known}
        >
          <RotateCcw />
          <span aria-hidden className="absolute text-[0.5625rem] font-semibold">
            {skipBy}
          </span>
        </GlassButton>
        <GlassButton
          label={paused ? t("Play") : t("Pause")}
          size="play"
          aria-keyshortcuts="Space K"
          onClick={() => {
            haptic("light");
            togglePause();
          }}
          disabled={!ready}
        >
          {paused ? (
            <Play className="translate-x-0.5 fill-current" />
          ) : (
            <Pause className="fill-current" />
          )}
        </GlassButton>
        <GlassButton
          label={tn(skipBy, "Forward {count} second", "Forward {count} seconds")}
          size="skip"
          aria-keyshortcuts="ArrowRight"
          onClick={() => {
            haptic("light");
            seek(position + skipBy);
          }}
          disabled={!ready || !known}
        >
          <RotateCw />
          <span aria-hidden className="absolute text-[0.5625rem] font-semibold">
            {skipBy}
          </span>
        </GlassButton>
      </div>
      <div
        {...hold}
        className="absolute inset-x-0 bottom-0 flex flex-col ps-[calc(1rem+env(safe-area-inset-left))] pe-[calc(1rem+env(safe-area-inset-right))] pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      >
        {/* The party's reactions (ADR-0051): a row above the seek bar, so
            reacting is a tap on the picture, not a trip to the chat. It fades
            while scrubbing, when the seek row has the room. */}
        {reactionRow && <ReactionBar chrome className={cn("mb-1", faded)} />}
        <div data-testid="seek-row" className="flex h-8 items-center gap-3">
          {known && (
            <p
              data-testid="elapsed"
              className={cn(
                "shrink-0 text-[0.75rem] font-[600] text-white tnum",
                hours ? "w-[7ch]" : "w-[5ch]",
              )}
            >
              {formatTime(scrub?.to ?? position)}
            </p>
          )}
          <div className="min-w-0 flex-1">
            <SeekBar
              touch
              allowHover={pointerAttached}
              scrubAt={scrub?.to}
              position={position}
              duration={state.duration}
              buffered={state.buffered}
              segments={segments}
              chapters={chapters}
              loop={loop}
              playing={!paused && ready}
              preview={previews.near}
              onPreviewWant={previews.want}
              onScrub={scrubTo}
              onScrubRateChange={setScrubRate}
              onSeek={(to) => {
                seek(to);
                endScrub(false);
              }}
              onDraggingChange={(on) => {
                setDragging(on);
                if (!on) {
                  setScrub(undefined);
                  setScrubRate(1);
                }
              }}
            />
          </div>
          {known && (
            <button
              type="button"
              data-testid="remaining"
              aria-label={showTotal ? t("Show remaining time") : t("Show total duration")}
              onClick={() => {
                haptic("selection");
                setShowTotal((was) => !was);
              }}
              className={cn(
                "shrink-0 rounded-md py-1 text-end text-[0.75rem] font-[600] text-white/70 outline-none tnum active:text-white focus-visible:ring-2 focus-visible:ring-white/70",
                hours ? "w-[8ch]" : "w-[6ch]",
              )}
            >
              {showTotal
                ? formatTime(state.duration)
                : `-${formatTime(Math.max(0, state.duration - (scrub?.to ?? position)))}`}
            </button>
          )}
          {known && (
            <PlayerEndsAt
              remaining={Math.max(0, state.duration - (scrub?.to ?? position))}
              speed={speed}
              className="text-[0.75rem] font-[600]"
            />
          )}
        </div>
        {bottomRow && (
          <div
            data-testid="bottom-row"
            className={cn(
              "-ms-2.5 flex h-8 items-center gap-1 transition-opacity duration-200",
              faded,
            )}
          >
            {ready && (
              <TouchSpeedMenu
                speed={speed}
                onChange={changeSpeed}
                open={speedOpen}
                onOpenChange={setSpeedOpen}
              />
            )}
            {episodeList.length > 0 && (
              <RowButton
                icon={<Layers aria-hidden />}
                aria-expanded={episodesOpen}
                onClick={openEpisodes}
              >
                {t("Episodes")}
              </RowButton>
            )}
            {ready && next && !starting && (
              <RowButton
                icon={<SkipForward aria-hidden className="fill-current" />}
                onClick={startNext}
              >
                {t("Next episode")}
              </RowButton>
            )}
            {ready && chapters.length > 1 && roomy && (
              <TouchChaptersMenu
                chapters={{
                  chapters,
                  current: chapterAt(chapters, position),
                  onPick: (index) =>
                    goToChapter(chapters[index] && { index, chapter: chapters[index] }),
                }}
                open={chaptersOpen}
                onOpenChange={setChaptersOpen}
              />
            )}
            {ready && (
              <RowButton
                icon={fill ? <Minimize aria-hidden /> : <Maximize aria-hidden />}
                onClick={() => {
                  haptic("light");
                  changeFill(!fill);
                }}
              >
                {fill ? t("Original") : t("Fill")}
              </RowButton>
            )}
            {ready && roomy && (
              <RowButton icon={<SlidersHorizontal aria-hidden />} onClick={openPicture}>
                {t("Picture & sound")}
              </RowButton>
            )}
            {watching && roomy && (
              <RowButton icon={<ListVideo aria-hidden />} onClick={openSwitcher}>
                {t("Streams")}
              </RowButton>
            )}
            {volumeSlider && (
              <div className="ms-auto">
                <VolumeControl
                  muted={muted}
                  volume={volume}
                  volumeMax={volumeMax}
                  mini={mini}
                  wide={volumeSlider}
                  onToggleMute={toggleMute}
                  onChange={changeVolume}
                />
              </div>
            )}
          </div>
        )}
      </div>
      {scrub && (
        <ScrubLabel
          from={scrub.from}
          to={scrub.to}
          thumb={previews.near(scrub.to)}
          chapter={(() => {
            if (chapters.length <= 1) return undefined;
            const idx = chapterAt(chapters, scrub.to);
            const ch = idx >= 0 ? chapters[idx] : undefined;
            return ch ? chapterName(ch, idx) : undefined;
          })()}
          segment={(() => {
            const seg = segmentAt(segments, scrub.to);
            return seg ? (segmentNames[seg.kind] ?? seg.kind) : undefined;
          })()}
          rate={scrubRate}
          cancelling={scrub.cancelling}
        />
      )}
    </>
  );
}
