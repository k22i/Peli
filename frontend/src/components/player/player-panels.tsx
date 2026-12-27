import type { HistoryState } from "@tanstack/react-router";
import type { RefObject } from "react";

import { PartyDock } from "@/components/party/party-dock";
import { PartySheet } from "@/components/party/party-sheet";
import { EpisodesSheet } from "@/components/player/episodes-sheet";
import { PictureSheet } from "@/components/player/picture-sheet";
import { StreamSwitcher } from "@/components/player/stream-switcher";
import { SubtitlePanel } from "@/components/player/subtitle-panel";
import { TracksSheet } from "@/components/player/touch-chrome";
import type { NextUp } from "@/components/player/use-next-up";
import type { PictureAndSound } from "@/components/player/use-picture-and-sound";
import type { PlaybackControls } from "@/components/player/use-playback-controls";
import type { PlayerParty } from "@/components/player/use-player-party";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import type { StreamSwitching } from "@/components/player/use-stream-switching";
import type { SubtitleStyling } from "@/components/player/use-subtitle-style";
import type { SubtitleTracks } from "@/components/player/use-subtitle-tracks";
import { feature } from "@/lib/features";
import type { PlayerState } from "@/lib/player";
import type { ProfileSettings } from "@/lib/settings";

// The sheets and panels that open over the player: subtitles and audio,
// episodes, picture and sound, streams and the watch party.
export function PlayerPanels({
  profileId,
  settings,
  state,
  playing,
  failed,
  touchLayout,
  downloaded,
  sheets,
  transport: { position },
  subtitles,
  styling: { style, restyle, styleUnsaved, saveStyle },
  picture,
  nextUp: { meta, series, episodeList },
  party: { partyState, media, shared, partyShared },
  switching: {
    switchEpisodeDownload,
    switchEpisodeStream,
    switchStream,
    switchToDownload,
    switchToShared,
  },
  dockRef,
}: {
  profileId: number;
  settings: ProfileSettings | undefined;
  state: PlayerState;
  playing: HistoryState["player"];
  // The failure overlay is up.
  failed: boolean;
  touchLayout: boolean;
  downloaded: boolean;
  sheets: PlayerSheets;
  transport: PlaybackControls;
  subtitles: SubtitleTracks;
  styling: SubtitleStyling;
  picture: PictureAndSound;
  nextUp: NextUp;
  party: PlayerParty;
  switching: StreamSwitching;
  dockRef: RefObject<HTMLDivElement | null>;
}) {
  const watching = playing?.watching;
  const {
    mini,
    panel,
    setPanel,
    pictureOpen,
    setPictureOpen,
    sheetTab,
    setSheetTab,
    switcherOpen,
    setSwitcherOpen,
    switchStatus,
    pickAbortRef,
    episodesOpen,
    setEpisodesOpen,
    episodeStatus,
    setEpisodeStatus,
    episodeAbortRef,
    partyOpen,
    setPartyOpen,
    docked,
    dockShown,
  } = sheets;
  const {
    audioTracks,
    audioId,
    pickAudio,
    subtitleTracks,
    subtitleId,
    pickSubtitles,
    secondaryId,
    pickSecondary,
    addSubtitles,
    addSecondary,
    addedIds,
    addonKey,
    secondaryAddonKey,
    addonSync,
    useOriginalTiming,
    loadingKey,
    subtitleDelay,
    timeSubtitles,
    timeSubtitlesBy,
    addonSubtitles,
  } = subtitles;

  return (
    <>
      <SubtitlePanel
        open={
          panel !== undefined &&
          !mini &&
          !failed &&
          // The touch player lists tracks in its own sheet (#130), and
          // opens this panel for the style.
          (!touchLayout || panel === "style")
        }
        tab={panel ?? "subtitles"}
        onTabChange={setPanel}
        onClose={() => setPanel(undefined)}
        subtitleTracks={subtitleTracks}
        addedIds={addedIds}
        subtitleId={subtitleId}
        onPickTrack={pickSubtitles}
        addonSubtitles={addonSubtitles.subtitles}
        addonLoading={addonSubtitles.loading}
        addonKey={addonKey}
        loadingKey={loadingKey}
        onPickAddon={(subtitle) => addSubtitles(subtitle, true)}
        secondaryId={secondaryId}
        secondaryAddonKey={secondaryAddonKey}
        onPickSecondaryTrack={pickSecondary}
        onPickSecondaryAddon={(subtitle) => addSecondary(subtitle)}
        preferredLanguage={settings?.subtitleLanguage ?? ""}
        audioTracks={audioTracks}
        audioId={audioId}
        onPickAudio={pickAudio}
        style={style}
        onStyleChange={restyle}
        save={{ unsaved: styleUnsaved, onSave: saveStyle }}
        delay={subtitleDelay}
        onDelayChange={timeSubtitles}
        position={position}
        subtitleText={state.subtitleText ?? ""}
        sync={addonSync}
        onOriginalTiming={useOriginalTiming}
      />
      {touchLayout && !failed && (panel === "subtitles" || panel === "audio") && (
        <TracksSheet
          onClose={() => setPanel(undefined)}
          audioTracks={audioTracks}
          audioId={audioId}
          onPickAudio={pickAudio}
          subtitleTracks={subtitleTracks}
          addedIds={addedIds}
          subtitleId={subtitleId}
          onPickTrack={pickSubtitles}
          addonSubtitles={addonSubtitles.subtitles}
          addonLoading={addonSubtitles.loading}
          addonKey={addonKey}
          loadingKey={loadingKey}
          onPickAddon={(subtitle) => addSubtitles(subtitle, true)}
          preferredLanguage={settings?.subtitleLanguage ?? ""}
          delay={subtitleDelay}
          onDelayChange={(by) => timeSubtitlesBy(by)}
          onStyle={() => setPanel("style")}
          sync={addonSync}
          onOriginalTiming={useOriginalTiming}
        />
      )}
      {!mini && !failed && meta && series && episodeList.length > 0 && (
        <EpisodesSheet
          open={episodesOpen}
          profileId={profileId}
          meta={meta}
          playing={series.videoId}
          autoplay={settings?.autoplayTopPick === true}
          status={episodeStatus}
          onPlayDownload={(episode, playable) => void switchEpisodeDownload(episode, playable)}
          onPickStream={(episode, candidate, names, refresh) =>
            void switchEpisodeStream(episode, candidate, names, refresh)
          }
          onAbort={() => {
            episodeAbortRef.current?.abort();
            setEpisodeStatus(undefined);
          }}
          onClose={() => {
            episodeAbortRef.current?.abort();
            setEpisodeStatus(undefined);
            setEpisodesOpen(false);
          }}
        />
      )}
      <PictureSheet
        open={pictureOpen && !mini && !failed}
        onClose={() => setPictureOpen(false)}
        tab={sheetTab}
        onTabChange={setSheetTab}
        title={watching?.name || playing?.title || "this title"}
        saves={picture.titleKey !== ""}
        {...picture.sheet}
      />
      {watching && feature("streamSwitcher") && (
        <StreamSwitcher
          open={switcherOpen}
          onOpenChange={(open) => {
            setSwitcherOpen(open);
            // Closing gives up on a stream still opening.
            if (!open) pickAbortRef.current?.abort();
          }}
          watching={watching}
          title={playing?.title ?? ""}
          playing={playing?.stream}
          playingDownload={downloaded}
          shared={partyShared}
          playingShared={partyShared !== undefined && playing?.source?.url === partyShared.url}
          status={switchStatus}
          onPick={(candidate, names, refresh) => void switchStream(candidate, names, refresh)}
          onPickDownload={(playable) => void switchToDownload(playable)}
          onPickShared={(hostStream) => void switchToShared(hostStream)}
        />
      )}
      {dockShown && (
        <div
          ref={dockRef}
          // Just outside the narrowed player, filling the height.
          className="absolute top-0 bottom-0 left-full w-(--party-dock-w)"
        >
          <PartyDock
            onClose={() => setPartyOpen(false)}
            canShare={shared !== undefined}
            playingUrl={playing?.source?.url}
            onPlayShared={watching ? (hostStream) => void switchToShared(hostStream) : undefined}
          />
        </div>
      )}
      <PartySheet
        open={partyOpen && !mini && !docked}
        onOpenChange={setPartyOpen}
        state={partyState}
        media={media}
        canShare={shared !== undefined}
        playingUrl={playing?.source?.url}
        onPlayShared={watching ? (hostStream) => void switchToShared(hostStream) : undefined}
      />
    </>
  );
}
