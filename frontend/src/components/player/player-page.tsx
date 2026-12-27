import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCanGoBack, useLocation, useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState, type RefObject } from "react";

import { PartyPill } from "@/components/party/party-sheet";
import { PartyReactionLayer } from "@/components/party/reaction-bar";
import { DesktopControls } from "@/components/player/desktop-controls";
import { LivePlayer } from "@/components/player/live-player";
import {
  PlayerStatus,
  GestureOverlays,
  KeyNotice,
  PlaybackFlash,
} from "@/components/player/player-overlays";
import { PlayerPanels } from "@/components/player/player-panels";
import { PlayerPrompts, ResumePill } from "@/components/player/player-prompts";
import { SecondSubtitles } from "@/components/player/second-subtitles";
import { ShortcutsOverlay } from "@/components/player/shortcuts";
import { StatsOverlay } from "@/components/player/stats-overlay";
import { StillWatching } from "@/components/player/still-watching";
import { TouchControls } from "@/components/player/touch-controls";
import { useFileEnd } from "@/components/player/use-file-end";
import { useNextUp } from "@/components/player/use-next-up";
import { usePictureAndSound } from "@/components/player/use-picture-and-sound";
import { usePlaybackControls, useNotice, skip } from "@/components/player/use-playback-controls";
import { usePlayerKeys } from "@/components/player/use-player-keys";
import { usePlayerParty, useDockInset } from "@/components/player/use-player-party";
import { CastButton } from "@/components/cast/cast-button";
import { usePlayerSheets } from "@/components/player/use-player-sheets";
import { useStartOver, useSegmentSkip, useTapSkip } from "@/components/player/use-skips";
import { useSleepTimer } from "@/components/player/use-sleep-timer";
import { useStreamSwitching } from "@/components/player/use-stream-switching";
import { useSubtitleStyle, useSubtitleLift } from "@/components/player/use-subtitle-style";
import {
  useAddedSubtitles,
  useSubtitleSources,
  useSubtitleTracks,
} from "@/components/player/use-subtitle-tracks";
import { useTouchGestures } from "@/components/player/use-touch-gestures";
import { VideoSurface } from "@/components/player/video-surface";
import { feature, useFeature } from "@/lib/features";
import { t } from "@/lib/i18n";
import { useHardwareKeyboard, usePointerAttached } from "@/lib/input-devices";
import { Party } from "@/lib/party";
import { castMedia } from "@/lib/cast";
import type { Meta } from "@/lib/addon-protocol";
import { isIOS, isTouch } from "@/lib/platform";
import { isDownloadSource } from "@/lib/playback";
import { Player, useIdle, usePlayerState, type Ended, type Track } from "@/lib/player";
import { useSeekPreviews } from "@/lib/previews";
import { profileKnown, useCurrentProfile } from "@/lib/profile";
import {
  deviceSettingsQuery,
  profileSettingsQuery,
  useSaveDeviceSettings,
  useSaveProfileSettings,
} from "@/lib/settings";
import { useCompactShell } from "@/lib/shell-mode";
import { sleepOff, type SleepTimer } from "@/lib/sleep-timer";
import { useEpisodesWithoutInput } from "@/lib/still-watching";
import { invalidateWatching } from "@/lib/sync";
import { keepWindowClear, repaintWindow } from "@/lib/theme";
import { isTorrentSource, Torrents, useTorrentStatus } from "@/lib/torrent";
import { cn } from "@/lib/utils";

// What a failed file says, by internal/player's end codes, and whether
// trying the same stream again can help.
const failures: Record<string, { title: string; description: string; retry: boolean }> = {
  expired: {
    title: t("The link expired"),
    description: t("Try again for a new link from the addon, or choose another stream."),
    retry: true,
  },
  unsupported: {
    title: t("Peli can’t play this file"),
    description: t("Its format isn’t one Peli’s player reads. Choose another stream."),
    retry: false,
  },
};
// How long the pointer and keys stay still before the controls and the
// cursor hide, while playing.
const idleAfter = 3000;
const failed = {
  title: t("The stream stopped"),
  description: t("It couldn’t be loaded. Try again, or choose another stream."),
  retry: true,
};

// How long the pointer and keys stay still before the controls and the
// cursor hide, while playing.

// The player screen: the video under a transparent page, with no app shell,
// and the controls over it (#61). They show on any move or key and hide
// after a few still seconds while playing, with the cursor. Everything the
// user does shows at once and catches up with mpv after (useAhead): round
// trips reach 100 ms and more on slow machines. A click or Space pauses, a
// double click goes fullscreen, Esc leaves fullscreen or the screen. A
// torrent (#55) shows its peers, speed and buffer at the top, and under the
// spinner while it waits for pieces. The Audio and Subtitles menus (#62)
// switch tracks, size subtitles (saved as the profile's size) and time them,
// as do Z (earlier) and X (later). Subtitles from addons (#63) are listed by
// language under the file's own; one in the profile's language is added by
// itself when captions are on and the file has none in it. The language of
// subtitles picked here becomes the profile's. Go keeps the profile's
// progress as it plays (#64); a file that resumed offers "Start over" for its
// first few seconds, and leaving refreshes Continue Watching and the marks.
// Once an episode counts as watched, a card offers the next (#65), which
// plays in the same session at the end, as a new file of the screen. The
// keys (#67) are in shortcuts.tsx, listed by ? over the video; the OS's
// media controls (Go, media.go) name what plays from the heading. Streams
// (or S) lists the film's or episode's other streams, ranked, and plays the
// one picked from where this one is, as a new file of the screen (#68).
// Where the file's chapters or IntroDB say an intro, recap or credits are
// (#69), a button skips them; intros and recaps skip by themselves when the
// profile says so, once each. With a next episode, the card stands in for
// Skip credits, and waits for them when they start after the watched mark.
// Mini player (or I) makes the window small and keeps it above other
// windows (#70; Go's SetMini): the controls shrink to play, mute and the
// seek bar, and a double click or Esc makes it the app window again.
export function PlayerPage() {
  const queryClient = useQueryClient();
  const playing = useLocation({ select: (location) => location.state.player });
  // The source playing now: the next episode replaces it in history state.
  // Leaving renders this once more with the next screen's state, without it.
  const playingSource = useRef(playing?.source);
  useEffect(() => {
    if (playing?.source) playingSource.current = playing.source;
  });
  // iOS: the video is a native view under the webview, so the window stays
  // clear while this screen is up (the cleanup below paints it again).
  useEffect(() => (isIOS() ? keepWindowClear() : undefined), []);
  // Leaving the screen, however it happens, ends the session, and lets the
  // torrent go once mpv no longer reads it. Go has kept where it stopped by
  // the time Stop returns, so the screens behind show it.
  useEffect(
    () => () => {
      const streamed = isTorrentSource(playingSource.current);
      // A watch party (ADR-0051) sees this member stop watching; the next
      // episode or another stream, as a new file of the screen, doesn't.
      if (feature("party")) Party.Watch(null, null).catch(() => {});
      Player.Stop()
        .catch(() => {})
        .finally(() => {
          repaintWindow();
          invalidateWatching(queryClient);
          if (streamed) Torrents.Release().catch(() => {});
        });
    },
    [queryClient],
  );
  // Episodes that started by themselves since the last key or pointer
  // input ("Still watching?"), and the sleep timer: both outlive a file.
  const streakRef = useEpisodesWithoutInput();
  const [sleep, setSleep] = useState<SleepTimer>(sleepOff);
  // A live channel (ADR-0066) has its own screen: no progress, no next
  // episode, no markers, previews, downloads or party. A channel change is a
  // new one.
  if (playing?.live) return <LivePlayer key={playing.live.channelId} live={playing.live} />;
  // One file at a time: the next episode starts afresh.
  return (
    <PlayerFile
      key={playing?.source?.url ?? ""}
      streakRef={streakRef}
      sleep={sleep}
      onSleepChange={setSleep}
    />
  );
}

function PlayerFile({
  streakRef,
  sleep,
  onSleepChange,
}: {
  streakRef: RefObject<number>;
  sleep: SleepTimer;
  onSleepChange: (timer: SleepTimer) => void;
}) {
  const router = useRouter();
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const playing = useLocation({ select: (location) => location.state.player });
  const watching = playing?.watching;
  const queryClient = useQueryClient();
  const state = usePlayerState();
  const [error, setError] = useState<Ended>();
  // The source now playing, and where a failed file stopped.
  const sourceRef = useRef(playing?.source);
  const stoppedAtRef = useRef(0);
  const torrent = isTorrentSource(playing?.source);
  const torrentStatus = useTorrentStatus(torrent);
  // The profile in use, or 0 until the store has answered: a launch, or a
  // webview reload after WebKit kills the page, can land on this screen
  // before CurrentProfile comes back. Ids start at 1, so 0 is no profile at
  // all, and every store call below waits for a real one (lib/profile's
  // profileKnown): asking about 0 is refused ("store: profile not found: 0").
  const profileId = useCurrentProfile().id ?? 0;
  const settings = useQuery({
    ...profileSettingsQuery(profileId),
    enabled: profileKnown(profileId),
  }).data;
  const saveSettings = useSaveProfileSettings(profileId);
  // This device's settings: how hard the renderer works, its output, and its
  // subtitles when they're always on.
  const device = useQuery(deviceSettingsQuery).data;
  const saveDevice = useSaveDeviceSettings();
  // The tracks last playing: mpv empties the list when a file fails, and
  // trying it again should keep what the user picked.
  const lastTracksRef = useRef<Track[]>([]);
  useEffect(() => {
    if (state.tracks?.length) lastTracksRef.current = state.tracks;
  }, [state.tracks]);
  const addedSubtitles = useAddedSubtitles();
  const { added, reloaded } = addedSubtitles;
  // A downloaded file (ADR-0064) is its own.
  const downloaded = isDownloadSource(playing?.source);
  const sources = useSubtitleSources({ profileId, watching, downloaded });
  const [notice, setNotice] = useNotice();
  const ready = state.active && !error;
  const sheets = usePlayerSheets({ state, ready });
  const {
    mini,
    panel,
    partyOpen,
    menuOpen,
    helpOpen,
    setHelpOpen,
    statsOpen,
    setStatsOpen,
    switcherOpen,
    episodesOpen,
    dockMenuOpen,
  } = sheets;
  const [over, setOver] = useState(false);
  const [idle, wake, hideControls] = useIdle(idleAfter);
  // A finger: tap shows or hides the controls, a double tap on a side skips
  // 10 s, and the dock is two rows (iOS).
  const touch = isTouch();
  const touchLayout = touch && !mini;
  // The desktop shortcuts and their list: an iPad's while a hardware
  // keyboard is attached (#138).
  const desktopControls = useFeature("desktopControls");
  const keyboard = useHardwareKeyboard();
  const pointerAttached = usePointerAttached();
  const compactWindow = useCompactShell();
  // The touch player's gestures (#131): how far a double tap and the skip
  // buttons go (Settings › Playback › Gestures).
  const gestureSettings = touchLayout ? settings?.gestures : undefined;
  const skipBy = gestureSettings?.doubleTapSkip ?? skip;
  const surface = useRef<HTMLButtonElement>(null);

  // What the OS's media controls name: the heading.
  const heading = { title: playing?.title ?? "", subtitle: playing?.episode ?? "" };
  useEffect(() => {
    Player.SetNowPlaying({ title: heading.title, subtitle: heading.subtitle }).catch(() => {});
  }, [heading.title, heading.subtitle]);

  const leave = () => (canGoBack ? router.history.back() : void navigate({ to: "/" }));

  const nextUp = useNextUp({
    profileId,
    watching,
    downloaded,
    savedSegments: sources.saved.data?.segments,
    state,
    failed: error !== undefined,
  });
  const { series, meta, next, segments, starting, startNext, episodeList } = nextUp;
  // The bottom row always shows there (Speed moves into it from More), and
  // a volume slider joins it while a keyboard or a pointer is attached.
  // An iPad window at regular width (#138): #130's chrome with more room.
  const roomy = touchLayout && isIOS() && !compactWindow;
  const bottomRow = series !== undefined || roomy;
  const volumeSlider = roomy && (keyboard || pointerAttached);
  const partying = usePlayerParty({
    playing,
    heading,
    torrent,
    downloaded,
    failed: error !== undefined,
    mini,
    nextUp,
  });
  const { party, reactionRow } = partying;
  const file = { sourceRef, stoppedAtRef, error, setError, reloaded };
  const playback = { settings, device, lastTracksRef };
  const switching = useStreamSwitching({
    profileId,
    playback,
    file,
    title: { playing, meta, series, next },
    sheets,
    leave,
  });
  const { asking, setAsking, retrying, retry } = useFileEnd({
    watching,
    state,
    playback,
    file,
    switchingRef: switching.switchingRef,
    sleep: { timer: sleep, onChange: onSleepChange },
    streakRef,
    nextUp,
    leave,
  });
  const transport = usePlaybackControls({
    state,
    ready,
    partyWatching: party?.watching === true,
    setNotice,
  });
  const { known, paused, position, scrub, flash, togglePause, seek } = transport;
  // Seek previews (docs/spikes/seek-previews.md): thumbnails over the seek bar
  // for debrid streams only. A torrent would make a second reader fetch its
  // pieces from the swarm, and a plain link has no service to ask; the mini
  // player has no seek bar to hover.
  const previews = useSeekPreviews({
    source: playing?.source,
    stream: playing?.stream,
    duration: state.duration,
    watching,
    device,
    enabled: ready && !torrent && !downloaded && !mini,
  });
  // The scrub in flight asks for its own thumbnail: on touch the big label
  // shows it instead of the seek bar's bubble. An effect event, as the bar
  // uses, so the effect is keyed on the scrub's time alone and it asks once
  // per time the scrub reaches, not once per render.
  const previewAt = scrub?.to;
  const wantPreview = useEffectEvent((at: number) => previews.want(at));
  useEffect(() => {
    if (previewAt !== undefined) wantPreview(previewAt);
  }, [previewAt]);
  // The file is ready, loaded and of known length.
  const started = ready && !state.loading && known;
  const resumedAt = playing?.resumedAt ?? 0;
  const { offerStartOver, startOver } = useStartOver({ resumedAt, started, seek });
  const { segment, skipSegment } = useSegmentSkip({
    segments,
    started,
    position,
    skipIntros: settings?.skipIntros === true,
    dragging: transport.dragging,
    seek,
    setNotice,
  });
  const { sleepFor, changeSleep } = useSleepTimer({
    sleep,
    onSleepChange,
    fileKey: playing?.source?.url ?? "",
    duration: state.duration,
    playbackSpeed: state.speed,
    ready,
    transport,
    setNotice,
  });
  const subtitles = useSubtitleTracks({
    settings,
    saveSettings,
    device,
    state,
    ready,
    sources,
    addedSubtitles,
    setNotice,
  });
  const styling = useSubtitleStyle({
    settings,
    saveSettings,
    device,
    saveDevice,
    ready,
    mini,
    hasSubtitles: subtitles.subtitleTracks.length > 0,
    setNotice,
  });
  const picture = usePictureAndSound({
    profileId,
    watching,
    settings,
    saveSettings,
    device,
    saveDevice,
    state,
    ready,
    touchLayout,
    load: added.load,
    sheets,
    setNotice,
  });
  // Whether the controls show, for timers that fire after a render.
  const shownRef = useRef(false);
  const { ripple, tapPicture } = useTapSkip({
    skipBy,
    touchLayout,
    transport,
    toggleControls: () => (shownRef.current ? hideControls() : wake()),
    setNotice,
  });
  const { dockRef, dockStyle } = useDockInset(sheets.dockShown);
  usePlayerKeys({
    screen: { wake, leave, asking, error, ready, dockRef, watching, party, episodeList },
    sheets,
    transport,
    subtitles,
    styling,
    picture,
  });

  const failure = error && ((!torrent && failures[error.code ?? ""]) || failed);
  const seekingLate = useLate(state.seeking, 300);
  const waiting = starting || (!failure && (state.loading || state.buffering || seekingLate));
  const gestures = useTouchGestures({
    touchLayout,
    failed: Boolean(failure),
    settings: gestureSettings,
    ready,
    duration: state.duration,
    transport,
    sheets,
    changeFill: picture.changeFill,
    leave,
  });
  const { lockedNow } = gestures;
  const shown =
    !lockedNow &&
    (!idle ||
      paused ||
      !ready ||
      state.loading ||
      transport.dragging ||
      over ||
      menuOpen ||
      helpOpen ||
      switcherOpen ||
      partyOpen ||
      dockMenuOpen ||
      episodesOpen ||
      scrub !== undefined);
  // oxlint-disable-next-line react/refs -- read by timers and handlers, never in render
  shownRef.current = shown;
  const lifted = useSubtitleLift({
    styling,
    state,
    settingsLoaded: settings !== undefined,
    added,
    ready,
    shown,
    panel,
    layout: { mini, touch, touchLayout, bottomRow, reactionRow },
  });
  // Read when the list opens and when a TV is picked. Once the TV has it,
  // leaving stops the player here (PlayerPage's cleanup).
  const castMediaNow = () => {
    const source = sourceRef.current;
    if (!source) return undefined;
    // Only a series' details are asked for here: a film's poster is the one
    // its page left in the cache.
    const cached = watching
      ? queryClient
          .getQueriesData<{ meta?: Meta }>({ queryKey: ["addon-meta"] })
          .find(([key]) => key[3] === watching.contentId && key[2] === watching.contentType)
      : undefined;
    return castMedia({
      source,
      stream: playing?.stream,
      state,
      target: playing?.subtitles,
      watching,
      title: playing?.title ?? "",
      episode: playing?.episode,
      poster: meta?.poster ?? cached?.[1]?.meta?.poster,
      subtitles: subtitles.addonSubtitles.subtitles,
      showing: subtitles.addonKey,
      position,
    });
  };
  const castButton = ready && !mini && (
    <CastButton
      touch={touchLayout}
      media={castMediaNow}
      onStarted={leave}
      onOpenChange={sheets.setCastOpen}
    />
  );
  const hold = { onPointerEnter: () => setOver(true), onPointerLeave: () => setOver(false) };
  // Hours show once the file is that long; the times keep one width so the
  // seek bar between them doesn't shift as they count.
  const hours = state.duration >= 3600;
  const waitingText =
    (starting && next !== undefined) ||
    (!starting && ((state.buffering && state.bufferPercent > 0) || torrentStatus?.active));

  const scrubbing = scrub !== undefined;
  const faded = scrubbing && "pointer-events-none opacity-0";
  const resumeShown = offerStartOver && !failure && asking === undefined;
  // The party's line (ADR-0063): at the top of the picture as on the desktop,
  // but under the touch player's own top row, and under the resume pill
  // when that is up.
  const partyPillTop = touchLayout
    ? resumeShown
      ? "top-[calc(6.5rem+env(safe-area-inset-top))]"
      : "top-[calc(3.75rem+env(safe-area-inset-top))]"
    : undefined;

  return (
    <div
      // --above-bar is where the overlays sit: above the dock.
      className={cn(
        // Narrowed by the docked party, which sits to its right: everything
        // the player draws (the bar, the top, the flash, the cards, the
        // subtitle lift) is inside this box and moves in with it.
        "fixed inset-y-0 left-0 right-(--party-dock-w) text-white select-none",
        // The party's reactions are a row of the controls while it runs, so
        // the dock (and --above-bar and the prompts with it) and the touch
        // chrome grow by that row rather than the row growing into them.
        reactionRow ? "[--party-row:2.75rem]" : "[--party-row:0rem]",
        // env() is the home indicator on iOS (the webview fills the screen,
        // build/ios/main.m) and 0 elsewhere.
        touch
          ? "[--dock-h:calc(10rem+var(--party-row)+env(safe-area-inset-bottom))]"
          : "[--dock-h:calc(7.5rem+var(--party-row))]",
        // The touch chrome's height (#130): the seek row, and the bottom row
        // for a series, over the home indicator.
        touchLayout &&
          (bottomRow
            ? "[--touch-chrome:calc(max(0.5rem,env(safe-area-inset-bottom))+4rem+var(--party-row))]"
            : "[--touch-chrome:calc(max(0.5rem,env(safe-area-inset-bottom))+2rem+var(--party-row))]"),
        mini ? "[--above-bar:6.25rem]" : "[--above-bar:calc(var(--dock-h)+1.5rem)]",
        !shown && "cursor-none",
      )}
      style={dockStyle}
      onPointerMove={(event) => {
        // A swipe on the picture changes a level or seeks: the controls
        // stay as they were (#131).
        if (touchLayout && event.pointerType === "touch" && event.target === surface.current)
          return;
        wake();
      }}
      // A touch on the picture is the tap's to judge (tapPicture): woken
      // here first, the controls it should show were up already, and the
      // tap hid them again.
      onPointerDown={(event) => {
        if (event.pointerType !== "touch" || event.target !== surface.current) wake();
      }}
    >
      <VideoSurface
        ref={surface}
        layout={{ touch, touchLayout, mini }}
        ready={ready}
        shown={shown}
        sheets={sheets}
        picture={picture}
        gestures={gestures}
        tapPicture={tapPicture}
        togglePause={togglePause}
      />
      {/* The second line of subtitles, over the video and under the
          controls. The mini player has no room for it. */}
      {ready && !mini && !failure && !state.loading && subtitles.secondaryId > 0 && (
        <SecondSubtitles
          text={state.secondarySubtitleText ?? ""}
          mainText={state.subtitleText ?? ""}
          mainOn={subtitles.subtitleId > 0}
          style={styling.style}
          lift={lifted}
        />
      )}
      <div
        data-testid="controls"
        data-shown={shown || undefined}
        className={cn(
          "transition-opacity duration-300",
          shown ? "opacity-100" : "pointer-events-none opacity-0",
        )}
      >
        {touchLayout ? (
          <TouchControls
            playing={playing}
            state={state}
            ready={ready}
            shown={shown}
            faded={faded}
            hold={hold}
            layout={{ reactionRow, roomy, bottomRow, volumeSlider, mini, hours }}
            devices={{ desktopControls, pointerAttached }}
            skipBy={skipBy}
            sheets={sheets}
            transport={transport}
            subtitles={subtitles}
            picture={picture}
            nextUp={nextUp}
            party={partying}
            sleeping={{ sleep, sleepFor, changeSleep }}
            previews={previews}
            onLock={gestures.lock}
            onBack={leave}
            setNotice={setNotice}
            castButton={castButton}
          />
        ) : (
          <DesktopControls
            playing={playing}
            state={state}
            ready={ready}
            hold={hold}
            layout={{ mini, touch, reactionRow, hours }}
            desktopControls={desktopControls}
            sheets={sheets}
            transport={transport}
            subtitles={subtitles}
            picture={picture}
            nextUp={nextUp}
            party={partying}
            sleeping={{ sleep, sleepFor, changeSleep }}
            previews={previews}
            torrentStatus={torrentStatus}
            onBack={leave}
            castButton={castButton}
          />
        )}
      </div>
      {!lockedNow && !failure && asking === undefined && (
        <PlayerPrompts
          profileId={profileId}
          settings={settings}
          state={state}
          position={{ shown, scrubbing, mini, touch, touchLayout }}
          hold={hold}
          party={partying}
          resume={{ offered: offerStartOver, at: resumedAt, startOver }}
          skip={{ segment, skipSegment }}
          nextUp={nextUp}
          onPlayNext={switching.playNext}
        />
      )}
      {touchLayout && !lockedNow && resumeShown && (
        <ResumePill faded={faded} hold={hold} resumedAt={resumedAt} onStartOver={startOver} />
      )}
      {touchLayout && <GestureOverlays gestures={gestures} ripple={ripple} />}
      {asking !== undefined && !failure && (
        <StillWatching
          title={meta?.name ?? playing?.title ?? ""}
          episodes={asking}
          mini={mini}
          onContinue={() => {
            streakRef.current = 0;
            setAsking(undefined);
            startNext();
          }}
          onStop={leave}
        />
      )}
      <PlayerPanels
        profileId={profileId}
        settings={settings}
        state={state}
        playing={playing}
        failed={Boolean(failure)}
        touchLayout={touchLayout}
        downloaded={downloaded}
        sheets={sheets}
        transport={transport}
        subtitles={subtitles}
        styling={styling}
        picture={picture}
        nextUp={nextUp}
        party={partying}
        switching={switching}
        dockRef={dockRef}
      />
      {party && !mini && <PartyReactionLayer />}
      {!mini && !failure && (
        <PartyPill
          state={partying.partyState}
          notice={partying.partyNotice}
          onCatchUp={() => void Party.CatchUp().catch(() => {})}
          className={partyPillTop}
        />
      )}
      {helpOpen && !failure && !mini && desktopControls && (
        <ShortcutsOverlay onClose={() => setHelpOpen(false)} />
      )}
      {statsOpen && ready && !mini && <StatsOverlay onClose={() => setStatsOpen(false)} />}
      {notice && !failure && <KeyNotice text={notice.text} mini={mini} />}
      {flash && !failure && <PlaybackFlash key={flash.id} paused={flash.paused} />}
      <PlayerStatus
        failure={failure}
        waiting={waiting}
        retrying={retrying}
        onRetry={() => error && void retry(error)}
        playing={playing}
        openSwitcher={sheets.openSwitcher}
        onLeave={leave}
        starting={starting}
        next={next}
        waitingText={Boolean(waitingText)}
        torrentStatus={torrentStatus}
        bufferPercent={state.bufferPercent}
      />
    </div>
  );
}

// on, once it has been on for ms: a seek that lands at once shows nothing.
function useLate(on: boolean, ms: number) {
  const [late, setLate] = useState(false);
  if (!on && late) setLate(false);
  useEffect(() => {
    if (!on) return undefined;
    const timer = setTimeout(() => setLate(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && late;
}
