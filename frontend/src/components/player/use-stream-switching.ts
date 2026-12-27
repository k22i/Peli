import { useQueryClient } from "@tanstack/react-query";
import { useNavigate, type HistoryState } from "@tanstack/react-router";
import { useEffect, useRef, type RefObject, type Dispatch, type SetStateAction } from "react";

import type { Refresh } from "@/components/player/stream-switcher";
import type { NextUp } from "@/components/player/use-next-up";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import { toastManager } from "@/components/ui/toast";
import { streamsQuery } from "@/lib/addon-protocol";
import { rememberSource } from "@/lib/chosen-source";
import type { Playable } from "@/lib/downloads";
import { t } from "@/lib/i18n";
import type { PreparedNext } from "@/lib/next-episode";
import { sharedStreamLabel, sharedToPlayback, type SharedStream } from "@/lib/party";
import { isDownloadSource, loadDownloaded, streamsPath, streamsSearch } from "@/lib/playback";
import { loadOptions, Player, type Ended, type Track } from "@/lib/player";
import type { Candidate } from "@/lib/ranking";
import { attempts, PlayError, resolvePick, sameStream, type Attempt } from "@/lib/resolve";
import type { ProfileSettings, DeviceSettings } from "@/lib/settings";
import { resolutionLabel } from "@/lib/stream-labels";
import { subtitleTarget } from "@/lib/subtitles";
import {
  episodeTarget,
  playerHeading,
  resumePoint,
  titleProgressQuery,
  watchingFor,
  type Episode,
} from "@/lib/title";
import { isTorrentSource, Torrents } from "@/lib/torrent";
import type { Source } from "@bindings/streams";

// The line shown while a picked stream opens: a whole sentence for each thing
// the stream or its addon doesn't say.
function openingText(quality: string | undefined, addon: string | undefined): string {
  if (quality === undefined) {
    return addon === undefined
      ? t("Opening the stream from an addon…")
      : t("Opening the stream from {addon}…", { addon });
  }
  return addon === undefined
    ? t("Opening {quality} from an addon…", { quality })
    : t("Opening {quality} from {addon}…", { quality, addon });
}

// Switching what this screen plays: the next episode, another episode,
// another stream of this one, its downloaded copy or the party host's link.
export function useStreamSwitching({
  profileId,
  playback: { settings, device, lastTracksRef },
  file: { sourceRef, stoppedAtRef, error, setError, reloaded },
  title: { playing, meta, series, next },
  sheets: {
    switcherOpen,
    setSwitcherOpen,
    setSwitchStatus,
    pickAbortRef,
    setEpisodeStatus,
    episodeAbortRef,
  },
  leave,
}: {
  profileId: number;
  playback: {
    settings: ProfileSettings | undefined;
    device: DeviceSettings | undefined;
    // The tracks last playing, to keep their languages.
    lastTracksRef: RefObject<Track[]>;
  };
  file: {
    sourceRef: RefObject<Source | undefined>;
    stoppedAtRef: RefObject<number>;
    error: Ended | undefined;
    setError: Dispatch<SetStateAction<Ended | undefined>>;
    reloaded: () => void;
  };
  title: {
    playing: HistoryState["player"];
    meta: NextUp["meta"];
    series: NextUp["series"];
    next: NextUp["next"];
  };
  sheets: PlayerSheets;
  leave: () => void;
}) {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const watching = playing?.watching;
  // While the next episode opens, the file ending or failing is expected.
  const switchingRef = useRef(false);
  const switchAbort = useRef<AbortController>(null);
  useEffect(() => () => switchAbort.current?.abort(), []);
  // The picker for the next episode, in place of this screen: it wasn't
  // ready yet, or (`choose`) no stream was found or would open, so the list
  // shows even for a profile that autoplays.
  const chooseNext = (choose = false) => {
    if (!meta || !next) return leave();
    const nextTarget = episodeTarget(meta, next);
    void navigate({
      to: streamsPath,
      params: { type: nextTarget.type, id: nextTarget.id },
      search: streamsSearch({ video: nextTarget.videoId, choose }),
      state: (current) => ({ ...current, play: nextTarget }),
      replace: true,
    });
  };
  // Another episode from the Episodes sheet: play its downloaded copy
  // directly in-session (works offline too), keeping current track languages.
  const switchEpisodeDownload = async (episode: Episode, playable: Playable) => {
    if (!meta) return;
    episodeAbortRef.current?.abort();
    setEpisodeStatus({ text: t("Opening the downloaded copy…") });
    switchingRef.current = true;
    try {
      const pickedTarget = episodeTarget(meta, episode);
      const player = await loadDownloaded({
        client: queryClient,
        profileId,
        target: pickedTarget,
        playable,
        meta,
        settings,
        tracks: lastTracksRef.current,
      });
      if (isTorrentSource(sourceRef.current)) Torrents.Release().catch(() => {});
      void navigate({
        to: "/player",
        replace: true,
        state: (current) => ({ ...current, player }),
      });
    } catch {
      switchingRef.current = false;
      setEpisodeStatus({
        text: "",
        failed: t("Peli’s player couldn’t start it. Try another stream."),
      });
    }
  };
  // Another episode's stream from the Episodes sheet: resolves as the
  // switcher does and loads into this session at that episode's saved resume
  // point, keeping track languages and fullscreen.
  const switchEpisodeStream = async (
    episode: Episode,
    candidate: Candidate,
    names: ReadonlyMap<string, string>,
    refresh: Refresh,
  ) => {
    if (!meta) return;
    episodeAbortRef.current?.abort();
    const controller = new AbortController();
    episodeAbortRef.current = controller;
    setEpisodeStatus({
      text: openingText(
        resolutionLabel(candidate.parsed) ?? undefined,
        names.get(candidate.source),
      ),
    });
    try {
      const { source: picked, attempt } = await resolvePick(candidate, {
        refresh,
        signal: controller.signal,
      });
      const progress = await queryClient
        .fetchQuery({ ...titleProgressQuery(profileId, meta.id), staleTime: 0 })
        .catch(() => undefined);
      controller.signal.throwIfAborted();
      const nextTarget = episodeTarget(meta, episode);
      const nextWatching = watchingFor(profileId, nextTarget, meta, progress ?? []);
      const start = progress ? resumePoint(progress, nextWatching) : 0;
      switchingRef.current = true;
      try {
        await Player.Load(
          picked,
          loadOptions(start, settings, lastTracksRef.current, nextWatching, device),
        );
      } catch {
        switchingRef.current = false;
        return setEpisodeStatus({
          text: "",
          failed: t("Peli’s player couldn’t start it. Try another stream."),
        });
      }
      rememberSource(queryClient, profileId, meta.type, meta.id, candidate, attempt);
      if (isTorrentSource(sourceRef.current) && !isTorrentSource(picked))
        Torrents.Release().catch(() => {});
      void navigate({
        to: "/player",
        replace: true,
        state: (current) => ({
          ...current,
          player: {
            ...playerHeading(meta, episode.id, nextTarget.title),
            source: picked,
            stream: attempt.stream,
            watching: nextWatching,
            resumedAt: start,
            subtitles: subtitleTarget(
              meta.type,
              episode.id,
              attempt.stream,
              names.get(attempt.source) ?? "",
            ),
          },
        }),
      });
    } catch (failure) {
      if (controller.signal.aborted) return;
      const why =
        failure instanceof PlayError
          ? failure
          : new PlayError("unreachable", candidate.parsed.debrid);
      setEpisodeStatus({ text: why.message, failed: why.description });
    } finally {
      if (episodeAbortRef.current === controller) episodeAbortRef.current = null;
    }
  };
  // Plays the next episode in this session: its progress kept as its own,
  // from where it was left, in the languages playing now.
  const playNext = async (prepared: PreparedNext) => {
    if (!next || (prepared.status !== "ready" && prepared.status !== "downloaded"))
      return chooseNext(prepared.status === "none");
    if (prepared.status === "ready" && !meta) return chooseNext(false);
    const controller = new AbortController();
    switchAbort.current = controller;
    switchingRef.current = true;
    const nextTarget = meta
      ? episodeTarget(meta, next)
      : {
          type: series?.contentType ?? "series",
          id: series?.contentId ?? "",
          title: series?.name ?? playing?.title ?? "",
          videoId: next.id,
          season: next.season,
          episode: next.episode,
        };
    try {
      if (prepared.status === "downloaded") {
        // A downloaded episode: its file, nothing resolved (ADR-0064).
        const player = await loadDownloaded({
          client: queryClient,
          profileId,
          target: nextTarget,
          playable: prepared.playable,
          meta,
          settings,
          tracks: lastTracksRef.current,
        });
        controller.signal.throwIfAborted();
        // A torrent playing that the next episode doesn't come from.
        if (isTorrentSource(sourceRef.current)) Torrents.Release().catch(() => {});
        void navigate({
          to: "/player",
          replace: true,
          state: (current) => ({ ...current, player }),
        });
        return;
      }
      if (!meta) return;
      const { source: nextSource, attempt } =
        prepared.resolved ??
        (await resolvePick(prepared.candidate, {
          refresh: async (addon) =>
            (
              await queryClient.fetchQuery({
                ...streamsQuery(addon, meta.type, next.id),
                staleTime: 0,
              })
            ).streams,
          signal: controller.signal,
        }));
      const progress = await queryClient
        .fetchQuery({ ...titleProgressQuery(profileId, meta.id), staleTime: 0 })
        .catch(() => undefined);
      controller.signal.throwIfAborted();
      const nextWatching = watchingFor(profileId, nextTarget, meta, progress ?? []);
      const start = progress ? resumePoint(progress, nextWatching) : 0;
      await Player.Load(
        nextSource,
        loadOptions(start, settings, lastTracksRef.current, nextWatching, device),
      );
      // The show's source (#58), as it played this time.
      rememberSource(queryClient, profileId, meta.type, meta.id, prepared.candidate, attempt);
      // A torrent playing that the next episode doesn't come from.
      if (isTorrentSource(sourceRef.current) && !isTorrentSource(nextSource))
        Torrents.Release().catch(() => {});
      void navigate({
        to: "/player",
        replace: true,
        state: (current) => ({
          ...current,
          player: {
            ...playerHeading(meta, next.id, nextTarget.title),
            source: nextSource,
            stream: attempt.stream,
            watching: nextWatching,
            resumedAt: start,
            subtitles: subtitleTarget(
              meta.type,
              next.id,
              attempt.stream,
              prepared.names.get(attempt.source) ?? "",
            ),
          },
        }),
      });
    } catch {
      if (!controller.signal.aborted) chooseNext(true);
    }
  };
  // Loads a resolved stream into this session at `at` and brings the screen
  // to it: the end of a switch, whoever chose it. `remember` is only the
  // user's own choice; a party's pick never is (ADR-0051). False when the
  // player couldn't open it.
  const loadSwitch = async ({
    picked,
    attempt,
    addon,
    at,
    remember,
  }: {
    picked: Source;
    attempt: Attempt;
    addon: string;
    at: number;
    remember?: Candidate;
  }): Promise<boolean> => {
    if (!watching) return false;
    switchingRef.current = true;
    try {
      await Player.Load(picked, loadOptions(at, settings, lastTracksRef.current, watching, device));
    } catch {
      switchingRef.current = false;
      return false;
    }
    if (remember) {
      rememberSource(
        queryClient,
        watching.profileId,
        watching.contentType,
        watching.contentId,
        remember,
        attempt,
      );
    }
    // A torrent playing that the new stream doesn't come from.
    if (isTorrentSource(sourceRef.current) && !isTorrentSource(picked))
      Torrents.Release().catch(() => {});
    const subtitles = subtitleTarget(watching.contentType, watching.videoId, attempt.stream, addon);
    if (picked.url === sourceRef.current?.url) {
      // The same link: this screen plays it on.
      switchingRef.current = false;
      sourceRef.current = picked;
      reloaded();
      setError(undefined);
      setSwitchStatus(undefined);
      setSwitcherOpen(false);
      return true;
    }
    void navigate({
      to: "/player",
      replace: true,
      state: (history) => ({
        ...history,
        player: {
          ...history.player,
          title: history.player?.title ?? "",
          source: picked,
          stream: attempt.stream,
          resumedAt: 0,
          subtitles,
        },
      }),
    });
    return true;
  };
  // Another stream of what's playing (#68): resolved as the picker resolves
  // a pick, loaded into this session from where this one is (or stopped),
  // with the same progress kept, in the languages playing now. This one
  // plays on until the new one opens, and one that can't be opened leaves
  // it playing and says why in the switcher.
  const switchStream = async (
    candidate: Candidate,
    names: ReadonlyMap<string, string>,
    refresh: Refresh,
  ) => {
    if (!watching) return;
    const current = playing?.stream;
    if (!error && current && attempts(candidate).some(({ stream }) => sameStream(stream, current)))
      return setSwitcherOpen(false);
    pickAbortRef.current?.abort();
    const controller = new AbortController();
    pickAbortRef.current = controller;
    setSwitchStatus({
      text: openingText(
        resolutionLabel(candidate.parsed) ?? undefined,
        names.get(candidate.source),
      ),
    });
    try {
      // The switcher's refresh asks a plugin's stream of its plugin (#56).
      const { source: picked, attempt } = await resolvePick(candidate, {
        refresh,
        signal: controller.signal,
      });
      const at = error ? stoppedAtRef.current : (await Player.Snapshot()).position;
      controller.signal.throwIfAborted();
      const loaded = await loadSwitch({
        picked,
        attempt,
        addon: names.get(attempt.source) ?? "",
        at,
        // The user's choice is the show's source from now on (#58).
        remember: candidate,
      });
      if (!loaded) {
        return setSwitchStatus({
          text: "",
          failed: t("Peli’s player couldn’t start it. Try another stream."),
        });
      }
    } catch (failure) {
      if (controller.signal.aborted) return;
      const why =
        failure instanceof PlayError
          ? failure
          : new PlayError("unreachable", candidate.parsed.debrid);
      setSwitchStatus({ text: why.message, failed: why.description });
    } finally {
      if (pickAbortRef.current === controller) pickAbortRef.current = null;
    }
  };
  // The downloaded copy (ADR-0064), from where this one is: loaded as a
  // switch is, with the same progress kept, in the languages playing now.
  // Nothing is resolved, so it works offline.
  const switchToDownload = async (playable: Playable) => {
    if (!watching) return;
    if (!error && isDownloadSource(playing?.source)) return setSwitcherOpen(false);
    pickAbortRef.current?.abort();
    setSwitchStatus({ text: t("Opening the downloaded copy…") });
    try {
      const at = error ? stoppedAtRef.current : (await Player.Snapshot()).position;
      switchingRef.current = true;
      try {
        await Player.Load(
          playable.source,
          loadOptions(at, settings, lastTracksRef.current, watching, device),
        );
      } catch {
        switchingRef.current = false;
        return setSwitchStatus({
          text: "",
          failed: t("Peli’s player couldn’t start it. Try another stream."),
        });
      }
      // A torrent playing that the download doesn't come from.
      if (isTorrentSource(sourceRef.current)) Torrents.Release().catch(() => {});
      void navigate({
        to: "/player",
        replace: true,
        state: (history) => {
          // Not an addon's stream: nothing to mark playing or ask subtitles of.
          const { stream, subtitles, ...kept } = history.player ?? { title: "" };
          void stream;
          void subtitles;
          return {
            ...history,
            player: { ...kept, source: playable.source, resumedAt: 0 },
          };
        },
      });
    } catch {
      switchingRef.current = false;
      setSwitchStatus({ text: "", failed: t("Peli’s player couldn’t start it.") });
    }
  };
  // The watch party host's shared link (ADR-0051), from where this one is:
  // loaded directly without resolving, keeping the current languages.
  const switchToShared = async (hostStream: SharedStream) => {
    if (!watching) return;
    if (!error && playing?.source?.url === hostStream.url) return setSwitcherOpen(false);
    pickAbortRef.current?.abort();
    const label = sharedStreamLabel(hostStream);
    setSwitchStatus({ text: t("Opening {stream}…", { stream: label }) });
    const fail = (description: string) => {
      switchingRef.current = false;
      setSwitchStatus({ text: "", failed: description });
      if (!switcherOpen) {
        toastManager.add({
          type: "error",
          title: t("Can’t play {stream}", { stream: label }),
          description,
        });
      }
    };
    try {
      const { source: nextSource, stream } = sharedToPlayback(hostStream);
      const at = error ? stoppedAtRef.current : (await Player.Snapshot()).position;
      switchingRef.current = true;
      try {
        await Player.Load(
          nextSource,
          loadOptions(at, settings, lastTracksRef.current, watching, device),
        );
      } catch {
        return fail(t("Their link didn’t open here. Try another stream."));
      }
      if (isTorrentSource(sourceRef.current)) Torrents.Release().catch(() => {});
      void navigate({
        to: "/player",
        replace: true,
        state: (history) => ({
          ...history,
          player: {
            ...(history.player ?? { title: "" }),
            source: nextSource,
            stream,
            subtitles: subtitleTarget(
              watching.contentType,
              watching.videoId,
              stream,
              hostStream.addonName,
            ),
            resumedAt: 0,
          },
        }),
      });
    } catch {
      fail(t("Their link didn’t open here."));
    }
  };

  return {
    switchingRef,
    chooseNext,
    switchEpisodeDownload,
    switchEpisodeStream,
    playNext,
    switchStream,
    switchToDownload,
    switchToShared,
  };
}

export type StreamSwitching = ReturnType<typeof useStreamSwitching>;
