import { useEffect, useRef, useState } from "react";

import { usePartyDock } from "@/components/party/party-dock";
import { same } from "@/components/player/compare";
import type { PictureSheetTab } from "@/components/player/picture-sheet";
import type { PanelTab } from "@/components/player/subtitle-panel";
import { feature } from "@/lib/features";
import { Player, useAhead, type PlayerState } from "@/lib/player";

// The window's mode (full screen, the mini player) and which of the player's
// sheets, menus and panels are open. Opening one closes what it covers.
export function usePlayerSheets({ state, ready }: { state: PlayerState; ready: boolean }) {
  const [fullscreen, setFullscreen] = useAhead(state.fullscreen, same);
  const [mini, setMini] = useAhead(state.mini, same);
  // The audio and subtitles panel, by tab, or closed.
  const [panel, setPanel] = useState<PanelTab>();
  const [pictureOpen, setPictureOpen] = useState(false);
  const menuOpen = panel !== undefined || pictureOpen;
  const [helpOpen, setHelpOpen] = useState(false);
  // The dock's menus (Speed, More) have the keys while open.
  const [speedOpen, setSpeedOpen] = useState(false);
  const [chaptersOpen, setChaptersOpen] = useState(false);
  const [showTotal, setShowTotal] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  // The player’s list of TVs (ADR-0068).
  const [castOpen, setCastOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [switcherOpen, setSwitcherOpen] = useState(false);
  // The stream being opened from the switcher, or why it couldn't be.
  const [switchStatus, setSwitchStatus] = useState<{ text: string; failed?: string }>();
  const pickAbortRef = useRef<AbortController>(null);
  useEffect(() => () => pickAbortRef.current?.abort(), []);
  const [sheetTab, setSheetTab] = useState<PictureSheetTab>("picture");
  const [episodesOpen, setEpisodesOpen] = useState(false);
  // The episode stream being opened from the Episodes sheet, or why it failed.
  const [episodeStatus, setEpisodeStatus] = useState<{ text: string; failed?: string }>();
  const episodeAbortRef = useRef<AbortController>(null);
  useEffect(() => () => episodeAbortRef.current?.abort(), []);
  // A menu the dock no longer shows (the mini player, a failure) is closed.
  const dockMenuOpen = (speedOpen || moreOpen || chaptersOpen || castOpen) && ready && !mini;
  const [partyOpen, setPartyOpen] = useState(false);
  // "Keep open": the party panel is a sidebar the picture makes room for,
  // not a sheet over it. The mini player hides it without changing either.
  const { docked } = usePartyDock();
  const dockShown = docked && partyOpen && !mini;
  const closeEpisodes = () => {
    episodeAbortRef.current?.abort();
    setEpisodesOpen(false);
  };
  // The switcher needs the app window: the mini player leaves for it.
  const openSwitcher = () => {
    if (mini) {
      setMini(false);
      Player.SetMini(false).catch(() => {});
    }
    episodeAbortRef.current?.abort();
    setEpisodesOpen(false);
    setSwitchStatus(undefined);
    setSwitcherOpen(true);
  };
  const openEpisodes = () => {
    if (mini) {
      setMini(false);
      Player.SetMini(false).catch(() => {});
    }
    setHelpOpen(false);
    setPanel(undefined);
    setPictureOpen(false);
    setSwitcherOpen(false);
    pickAbortRef.current?.abort();
    episodeAbortRef.current?.abort();
    setEpisodeStatus(undefined);
    setEpisodesOpen((was) => !was);
  };
  const openParty = () => {
    if (mini) {
      setMini(false);
      Player.SetMini(false).catch(() => {});
    }
    setHelpOpen(false);
    // Leaving the mini player brings a docked party back, not away.
    setPartyOpen(mini && docked ? true : !partyOpen);
  };
  const toggleFullscreen = () => {
    setFullscreen(!fullscreen);
    if (!fullscreen) setMini(false);
    Player.SetFullscreen(!fullscreen).catch(() => {});
  };
  // The mini player has no room for the shortcuts or the switcher.
  const toggleMini = () => {
    if (!feature("miniPlayer") || (!mini && !ready)) return;
    setMini(!mini);
    if (!mini) {
      setFullscreen(false);
      setHelpOpen(false);
      setSwitcherOpen(false);
      setEpisodesOpen(false);
      episodeAbortRef.current?.abort();
      setPictureOpen(false);
      setSpeedOpen(false);
      setMoreOpen(false);
    }
    Player.SetMini(!mini).catch(() => {});
  };
  const openPanel = (tab: PanelTab) => {
    if (mini) return;
    setHelpOpen(false);
    setPictureOpen(false);
    setEpisodesOpen(false);
    episodeAbortRef.current?.abort();
    setPanel(panel === tab ? undefined : tab);
  };
  const openPicture = () => {
    if (mini) return;
    setHelpOpen(false);
    setPanel(undefined);
    setEpisodesOpen(false);
    episodeAbortRef.current?.abort();
    setPictureOpen(!pictureOpen);
  };

  return {
    fullscreen,
    mini,
    setMini,
    panel,
    setPanel,
    pictureOpen,
    setPictureOpen,
    sheetTab,
    setSheetTab,
    menuOpen,
    helpOpen,
    setHelpOpen,
    speedOpen,
    castOpen,
    setCastOpen,
    setSpeedOpen,
    chaptersOpen,
    setChaptersOpen,
    showTotal,
    setShowTotal,
    moreOpen,
    setMoreOpen,
    statsOpen,
    setStatsOpen,
    switcherOpen,
    setSwitcherOpen,
    switchStatus,
    setSwitchStatus,
    pickAbortRef,
    episodesOpen,
    setEpisodesOpen,
    episodeStatus,
    setEpisodeStatus,
    episodeAbortRef,
    closeEpisodes,
    partyOpen,
    setPartyOpen,
    docked,
    dockShown,
    dockMenuOpen,
    openSwitcher,
    openEpisodes,
    openParty,
    openPanel,
    openPicture,
    toggleFullscreen,
    toggleMini,
  };
}

export type PlayerSheets = ReturnType<typeof usePlayerSheets>;
