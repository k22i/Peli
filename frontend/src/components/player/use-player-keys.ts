import { useEffect, type RefObject } from "react";

import type { NextUp } from "@/components/player/use-next-up";
import type { PictureAndSound } from "@/components/player/use-picture-and-sound";
import { skip, type PlaybackControls } from "@/components/player/use-playback-controls";
import type { PlayerParty } from "@/components/player/use-player-party";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import type { SubtitleStyling } from "@/components/player/use-subtitle-style";
import { type SubtitleTracks, delayStep } from "@/components/player/use-subtitle-tracks";
import { nextChapter, previousChapter } from "@/lib/chapters";
import { panBy } from "@/lib/framing";
import { isIOS } from "@/lib/platform";
import type { Ended, Watching } from "@/lib/player";
import { normalSpeed, stepSpeed } from "@/lib/speed";
import { liftStep, sizeStep } from "@/lib/subtitle-position";

// The keys the iOS player leaves alone (#138): their controls are the
// desktop's only (ErrDesktopOnly in internal/player/service_ios.go, or a
// feature that's off on iOS). shortcuts.tsx leaves them out of the list. W
// (the watch party) is not one of them any more: parties are in the iOS app
// (ADR-0063), so an iPad with a keyboard opens the same sheet.
const iosKeysOff: ReadonlySet<string> = new Set(["f", "i", "p", "b", ",", ".", "=", "+", "-", "0"]);
const iosShiftedOff: ReadonlySet<string> = new Set(["F", "A"]);
// One press of ↑ or ↓ moves the volume this much, of 100.
const volumeStep = 5;

// The player's keys (#67).
export function usePlayerKeys({
  screen: { wake, leave, asking, error, ready, dockRef, watching, party, episodeList },
  sheets,
  transport,
  subtitles,
  styling: { nudgeSubtitles },
  picture,
}: {
  screen: {
    wake: () => void;
    leave: () => void;
    // "Still watching?" is up.
    asking: number | undefined;
    error: Ended | undefined;
    ready: boolean;
    dockRef: RefObject<HTMLDivElement | null>;
    watching: Watching | undefined;
    party: PlayerParty["party"];
    episodeList: NextUp["episodeList"];
  };
  sheets: PlayerSheets;
  transport: PlaybackControls;
  subtitles: SubtitleTracks;
  styling: SubtitleStyling;
  picture: PictureAndSound;
}) {
  const {
    mini,
    fullscreen,
    panel,
    setPanel,
    pictureOpen,
    setPictureOpen,
    helpOpen,
    setHelpOpen,
    statsOpen,
    setStatsOpen,
    switcherOpen,
    episodesOpen,
    partyOpen,
    dockShown,
    dockMenuOpen,
    openSwitcher,
    openEpisodes,
    openParty,
    openPanel,
    openPicture,
    toggleFullscreen,
    toggleMini,
  } = sheets;
  const {
    position,
    speed,
    chapters,
    togglePause,
    seek,
    toggleMute,
    stepVolume,
    changeSpeed,
    stepFrame,
    stepLoop,
    goToChapter,
    takeScreenshot,
  } = transport;
  const {
    audioTracks,
    cycleAudio,
    subtitleTracks,
    cycleSubtitles,
    cycleSecondary,
    subtitlesMenu,
    subtitleDelay,
    timeSubtitles,
    timeSubtitlesBy,
  } = subtitles;
  const { framing, changeFraming, cycleFit, cycleAspect, zoom, toggleDialogue } = picture;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // R and G nudge the subtitles: the controls staying hidden shows where
      // they really go.
      const nudging =
        !event.metaKey &&
        !event.ctrlKey &&
        !event.altKey &&
        (event.key === "r" || event.key === "R" || event.key === "g" || event.key === "G");
      if (!nudging) wake();
      // The switcher has the keys: Esc closes it, Space picks. The panel
      // keeps them too, but for Z and X (timing) and Esc (closes it).
      // "Still watching?" has the keys: Enter answers, Esc leaves.
      if (asking !== undefined) {
        if (event.type === "keydown" && event.key === "Escape") leave();
        return;
      }
      if (error || switcherOpen || episodesOpen || (partyOpen && !dockShown) || dockMenuOpen)
        return;
      // The docked party leaves the player its keys, but not while typing in
      // its chat (Esc leaves the field first), nor a press a focused control
      // of its own takes.
      const focused = event.target instanceof Element ? event.target : null;
      if (dockShown && focused && dockRef.current?.contains(focused)) {
        const typing =
          focused instanceof HTMLInputElement ||
          focused instanceof HTMLTextAreaElement ||
          (focused instanceof HTMLElement && focused.isContentEditable);
        if (typing) {
          if (event.type === "keydown" && event.key === "Escape") focused.blur();
          return;
        }
        if (
          (event.key === " " || event.key === "Enter") &&
          focused.closest("button, a, [role=switch], [role=checkbox], [role=menuitem]")
        )
          return;
      }
      if (event.metaKey || event.ctrlKey) return;
      // The iPad's keyboard (#138): what the iOS player can't do (framing,
      // full screen, the mini player, the switcher, frame steps, A–B loops,
      // screenshots, the picture and sound panels) takes no key, so a press
      // never opens state with nothing on screen. A watch party can, since
      // it is in the iOS app too (ADR-0063).
      const ios = isIOS();
      if (ios && event.altKey) return;
      // Option and the arrows pan the picture (mpv's keys); Option changes
      // event.key on macOS, so these go by event.code. Nothing else takes
      // Option, so the OS keeps its own.
      if (event.altKey) {
        const pans: Record<string, [number, number]> = {
          ArrowLeft: [-0.05, 0],
          ArrowRight: [0.05, 0],
          ArrowUp: [0, -0.05],
          ArrowDown: [0, 0.05],
        };
        const by = pans[event.code];
        if (!by || panel || pictureOpen || !ready || mini) return;
        event.preventDefault();
        if (event.type === "keydown") changeFraming(panBy(framing, by[0], by[1]));
        return;
      }
      if (panel || pictureOpen) {
        const key = event.key.toLowerCase();
        if (event.type !== "keydown") return;
        if (key === "escape") {
          setPanel(undefined);
          setPictureOpen(false);
        }
        // P closes the sheet it opened, unless it's typed (a preset's name).
        const typing = event.target instanceof HTMLInputElement;
        if (pictureOpen && key === "p" && !typing) setPictureOpen(false);
        if (!panel) return;
        if ((key === "z" || key === "x") && ready && subtitleTracks.length > 0) {
          event.preventDefault();
          timeSubtitles(subtitleDelay + (key === "z" ? -delayStep : delayStep));
        }
        return;
      }
      // Not a click on the focused button too, as its key comes up.
      if (event.key === " ") event.preventDefault();
      if (event.type !== "keydown") return;
      // Shift and a letter: its own key, unless it has none (then the
      // letter's, as before).
      const shifted: Record<string, () => void> = {
        F: () => ready && !mini && cycleFit(),
        A: () => ready && !mini && cycleAspect(),
        C: () => ready && !mini && cycleSecondary(),
        S: () => takeScreenshot(true),
        I: () => ready && !mini && setStatsOpen(!statsOpen),
      };
      // Held down, these go on.
      const shiftedRepeating: Record<string, () => void> = {
        R: () => nudgeSubtitles(-liftStep, 0),
        G: () => nudgeSubtitles(0, sizeStep),
      };
      const shiftedAction =
        event.shiftKey && !(ios && iosShiftedOff.has(event.key))
          ? (shiftedRepeating[event.key] ?? (event.repeat ? undefined : shifted[event.key]))
          : undefined;
      if (shiftedAction) {
        event.preventDefault();
        shiftedAction();
        return;
      }
      // Keys held down repeat these; the rest act once a press.
      const repeating: Record<string, () => void> = {
        "=": () => ready && !mini && zoom(1),
        "+": () => ready && !mini && zoom(1),
        "-": () => ready && !mini && zoom(-1),
        arrowleft: () => seek(position - skip),
        arrowright: () => seek(position + skip),
        arrowup: () => stepVolume(volumeStep),
        arrowdown: () => stepVolume(-volumeStep),
        z: () => ready && subtitleTracks.length > 0 && timeSubtitlesBy(-delayStep),
        x: () => ready && subtitleTracks.length > 0 && timeSubtitlesBy(delayStep),
        ",": () => stepFrame(true),
        ".": () => stepFrame(false),
        r: () => nudgeSubtitles(liftStep, 0),
        g: () => nudgeSubtitles(0, -sizeStep),
      };
      const once: Record<string, () => void> = {
        " ": togglePause,
        k: togglePause,
        m: toggleMute,
        f: toggleFullscreen,
        i: toggleMini,
        c: () => ready && subtitleTracks.length > 0 && cycleSubtitles(),
        v: () => ready && subtitlesMenu && openPanel("subtitles"),
        p: () => ready && openPicture(),
        b: () => ready && toggleDialogue(),
        "0": () => picture.resetZoom(),
        a: () => ready && audioTracks.length > 1 && cycleAudio(),
        l: stepLoop,
        pageup: () => goToChapter(previousChapter(chapters, position)),
        pagedown: () => goToChapter(nextChapter(chapters, position)),
        "[": () => changeSpeed(stepSpeed(speed, -1)),
        "]": () => changeSpeed(stepSpeed(speed, 1)),
        backspace: () => speed !== normalSpeed && changeSpeed(normalSpeed),
        e: () => episodeList.length > 0 && openEpisodes(),
        s: () => watching && openSwitcher(),
        w: () => (watching || party) && openParty(),
        "?": () => !mini && setHelpOpen(!helpOpen),
        escape: () => {
          if (helpOpen) setHelpOpen(false);
          else if (statsOpen && !mini) setStatsOpen(false);
          else if (mini) toggleMini();
          else if (fullscreen) toggleFullscreen();
          else leave();
        },
      };
      const key = event.key.toLowerCase();
      if (ios && iosKeysOff.has(key)) return;
      // A focused slider moves itself with the arrows and Page Up/Down.
      if ((key.startsWith("arrow") || key.startsWith("page")) && event.defaultPrevented) return;
      const action = repeating[key] ?? (event.repeat ? undefined : once[key]);
      if (!action) return;
      event.preventDefault();
      action();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  });
}
