import { useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";

import { same } from "@/components/player/compare";
import { playableQuery } from "@/lib/downloads";
import { t } from "@/lib/i18n";
import {
  latestOnly,
  maxSubtitleDelay,
  nextTrackId,
  Player,
  trackLabel,
  useAhead,
  type Track,
  type PlayerState,
  type Watching,
} from "@/lib/player";
import { profileKnown } from "@/lib/profile";
import type { useSaveProfileSettings, ProfileSettings, DeviceSettings } from "@/lib/settings";
import {
  autoSecondary,
  autoSubtitle,
  isTextSubtitle,
  secondChoices,
  smartSubtitle,
  subtitleLanguage,
  textInstead,
  useAddonSubtitles,
  wantedSubtitleLanguage,
  type AddonSubtitle,
  type SubtitleSync,
} from "@/lib/subtitles";

// The addon subtitles added to this load of the file (see `added`).
type Added = {
  load: number;
  ids: ReadonlyMap<string, number>;
  syncs: ReadonlyMap<number, SubtitleSync>;
  retired: ReadonlySet<number>;
};

// How Go synced the added track id. Nothing to say when it can't be asked:
// the subtitles show either way.
const syncOf = (id: number): Promise<SubtitleSync> =>
  Promise.resolve()
    .then(() => Player.SubtitleSync(id))
    .catch(() => ({ status: "", firstShift: 0, lastShift: 0 }));

// One press of Z or X moves subtitles this many seconds, as in mpv.
export const delayStep = 0.1;

// The addon subtitles added to this load of the file, and the ways to start
// over for the next one.
export function useAddedSubtitles() {
  // Each time this screen loads the file again (a retry, a fresh link), mpv
  // drops the subtitles added to it: the addon ones added to this load, by
  // key, and the one showing, to add again to the next.
  // With them, how each was lined up with the video (Player.SubtitleSync),
  // and the synced copies set aside for the addon's own timing ("Use
  // original timing"): still mpv's tracks, so not listed as the file's.
  const [added, setAdded] = useState<Added>({
    load: 0,
    ids: new Map(),
    syncs: new Map(),
    retired: new Set(),
  });
  const reloaded = () =>
    setAdded(({ load }) => ({
      load: load + 1,
      ids: new Map(),
      syncs: new Map(),
      retired: new Set(),
    }));
  return { added, setAdded, reloaded };
}

export type AddedSubtitles = ReturnType<typeof useAddedSubtitles>;

// Where subtitles come from besides the file: the addons, or a download's
// saved ones; and whether the system asks for captions.
export function useSubtitleSources({
  profileId,
  watching,
  downloaded,
}: {
  profileId: number;
  watching: Watching | undefined;
  downloaded: boolean;
}) {
  const target = useLocation({ select: (location) => location.state.player?.subtitles });
  const saved = useQuery({
    ...playableQuery(profileId, watching?.videoId ?? ""),
    enabled: downloaded && profileKnown(profileId) && watching !== undefined,
  });
  const found = useAddonSubtitles(profileId, downloaded ? undefined : target);
  const savedSubtitles = useMemo<AddonSubtitle[]>(
    () =>
      (saved.data?.subtitles ?? []).map((subtitle, index) => {
        const { language, code } = subtitleLanguage(subtitle.lang);
        return {
          key: `download ${index}`,
          url: subtitle.url,
          language,
          code,
          name: subtitle.title,
          addon: t("Downloaded"),
        };
      }),
    [saved.data],
  );
  const addonSubtitles = downloaded
    ? { subtitles: savedSubtitles, loading: saved.isLoading }
    : found;
  const systemCaptions = useQuery({
    queryKey: ["player", "system-captions"],
    queryFn: () => Player.SystemCaptions(),
  }).data;
  return { saved, addonSubtitles, systemCaptions };
}

export type SubtitleSources = ReturnType<typeof useSubtitleSources>;

// The audio and subtitle tracks: what's picked, the addon subtitles added,
// the second line and the timing, and what is chosen by itself.
export function useSubtitleTracks({
  settings,
  saveSettings,
  device,
  state,
  ready,
  sources: { addonSubtitles, systemCaptions },
  addedSubtitles: { added, setAdded },
  setNotice,
}: {
  settings: ProfileSettings | undefined;
  saveSettings: ReturnType<typeof useSaveProfileSettings>;
  device: DeviceSettings | undefined;
  state: PlayerState;
  ready: boolean;
  sources: SubtitleSources;
  addedSubtitles: AddedSubtitles;
  setNotice: (notice: { text: string }) => void;
}) {
  const tracks = state.tracks ?? [];
  // The addon files to keep in their own timing, for this file's reloads.
  const originalTiming = useRef(new Set<string>());
  const showingAddon = useRef<AddonSubtitle>(undefined);
  const autoDone = useRef(false);
  const readdedFor = useRef(0);
  const readdedSecondFor = useRef(0);
  // The second line (dual subtitles): what it showed, to show again after a
  // reload, and whether the profile's second language was tried for this file.
  const showingSecond = useRef<{ track: number } | { addon: AddonSubtitle }>(undefined);
  const autoSecondDone = useRef(false);
  const audioTracks = tracks.filter((track) => track.type === "audio");
  const subtitleTracks = tracks.filter((track) => track.type === "sub");
  const [audioId, setAudioId] = useAhead(selectedId(audioTracks), same);
  const [subtitleId, setSubtitleId] = useAhead(selectedId(subtitleTracks), same);
  const [secondaryId, setSecondaryId] = useAhead(
    subtitleTracks.find((track) => track.secondary)?.id ?? 0,
    same,
  );
  const [subtitleDelay, setSubtitleDelay] = useAhead(
    state.subtitleDelay,
    (a, b) => Math.abs(a - b) < 0.001,
  );
  const [delayer] = useState(() => latestOnly(Player.SetSubtitleDelay));
  // The addon subtitles being added, to show a spinner on their row.
  const [loadingKey, setLoadingKey] = useState<string>();
  const pickAudio = (id: number) => {
    setAudioId(id);
    Player.SetAudioTrack(id).catch(() => {});
  };
  // The profile's subtitle language from now on: what the user picked.
  const rememberLanguage = (code: string) => {
    if (code && settings && settings.subtitleLanguage !== code)
      saveSettings.mutate({ ...settings, subtitleLanguage: code } satisfies ProfileSettings);
  };
  // The last non-zero subtitle track shown: switching to a different track
  // resets any manual sub-delay, while toggling the same track off and back on
  // keeps it.
  const lastSubtitleTrack = useRef(0);
  useEffect(() => {
    if (subtitleId > 0) lastSubtitleTrack.current = subtitleId;
  }, [subtitleId]);
  const resetSubtitleDelay = () => {
    if (subtitleDelay === 0) return;
    setSubtitleDelay(0);
    delayer(0);
  };
  const pickSubtitles = (id: number) => {
    autoDone.current = true;
    autoSecondDone.current = true;
    // The same track can't be both lines: the second gives way (Go too).
    if (id === secondaryId) setSecondaryId(0);
    if (id > 0 && lastSubtitleTrack.current > 0 && id !== lastSubtitleTrack.current) {
      resetSubtitleDelay();
    }
    setSubtitleId(id);
    Player.SetSubtitleTrack(id).catch(() => {});
    const track = subtitleTracks.find((each) => each.id === id);
    if (track && !track.forced) rememberLanguage(subtitleLanguage(track.lang).code);
  };
  // Go lines addon subtitles up with the video first, unless the profile
  // turned it off or the user went back to this file's own timing.
  const autoSync = (subtitle: AddonSubtitle) =>
    settings?.autoSyncSubtitles !== false && !originalTiming.current.has(subtitle.key);
  // The track Go added for subtitle, and how it was synced.
  const remember = (load: number, subtitle: AddonSubtitle, newId: number, sync: SubtitleSync) =>
    setAdded((current) =>
      current.load === load
        ? {
            ...current,
            ids: new Map(current.ids).set(subtitle.key, newId),
            syncs: new Map(current.syncs).set(newId, sync),
          }
        : current,
    );
  // Adds an addon's subtitles, or shows them if they were added already
  // (unless `fresh`: added again, in the timing autoSync says).
  const addSubtitles = (subtitle: AddonSubtitle, picked: boolean, fresh = false) => {
    if (picked) {
      autoDone.current = true;
      autoSecondDone.current = true;
      rememberLanguage(subtitle.code);
    }
    const id = fresh ? undefined : added.ids.get(subtitle.key);
    if (id) {
      if (lastSubtitleTrack.current > 0 && id !== lastSubtitleTrack.current) {
        resetSubtitleDelay();
      }
      setSubtitleId(id);
      Player.SetSubtitleTrack(id).catch(() => {});
      return;
    }
    const load = added.load;
    if (picked) setLoadingKey(subtitle.key);
    Player.AddSubtitle({
      url: subtitle.url,
      lang: subtitle.code,
      title: subtitle.addon,
      secondary: false,
      autoSync: autoSync(subtitle),
    }).then(
      async (newId) => {
        remember(load, subtitle, newId, await syncOf(newId));
        if (fresh || (lastSubtitleTrack.current > 0 && newId !== lastSubtitleTrack.current)) {
          resetSubtitleDelay();
        }
        setSubtitleId(newId);
        if (picked) setLoadingKey(undefined);
      },
      () => {
        if (picked) {
          setLoadingKey(undefined);
          setNotice({ text: t("Couldn’t load those subtitles") });
        }
      },
    );
  };
  // The second line: a track of the file or an added one, 0 for none.
  const pickSecondary = (id: number) => {
    autoSecondDone.current = true;
    setSecondaryId(id);
    Player.SetSecondarySubtitleTrack(id).catch(() => {
      setSecondaryId(0);
      setNotice({ text: t("Couldn’t show those as a second line") });
    });
  };
  // An addon's file as the second line, added if it wasn't yet. `quiet` is
  // for the automatic one, which says nothing if it can't.
  const addSecondary = (subtitle: AddonSubtitle, quiet = false) => {
    autoSecondDone.current = true;
    const id = added.ids.get(subtitle.key);
    if (id) return pickSecondary(id);
    const load = added.load;
    if (!quiet) setLoadingKey(subtitle.key);
    Player.AddSubtitle({
      url: subtitle.url,
      lang: subtitle.code,
      title: subtitle.addon,
      secondary: true,
      autoSync: autoSync(subtitle),
    }).then(
      async (newId) => {
        remember(load, subtitle, newId, await syncOf(newId));
        setSecondaryId(newId);
        setLoadingKey(undefined);
      },
      () => {
        setLoadingKey(undefined);
        if (!quiet) setNotice({ text: t("Couldn’t load those subtitles") });
      },
    );
  };
  const fileReady = ready && !state.loading && tracks.length > 0;
  // This device has subtitles on for every file, in its own style.
  const always = device?.subtitles?.always === true;
  const captionsOn =
    always ||
    settings?.captions === "on" ||
    (settings?.captions !== "off" && systemCaptions === true);
  useEffect(() => {
    if (!fileReady || !settings) return;
    if (added.load > 0) {
      // A reload: the addon subtitles that were showing, again.
      if (readdedFor.current === added.load) return;
      readdedFor.current = added.load;
      if (showingAddon.current) addSubtitles(showingAddon.current, false);
      return;
    }
    if (always) {
      // Every file starts with the subtitles it should have, chosen well
      // enough that nobody has to pick them. The file's own text track is
      // known at once; an addon's waits for the addons to answer, and so does
      // the file's own picture track, which an addon's text beats.
      if (autoDone.current) return;
      const pick = smartSubtitle(
        tracks,
        addonSubtitles.subtitles,
        wantedSubtitleLanguage(settings),
      );
      if (pick && "track" in pick) {
        if (!isTextSubtitle(pick.track) && addonSubtitles.loading) return;
        autoDone.current = true;
        // An automatic pick is nobody's choice: the language isn't saved.
        if (!pick.track.selected) {
          setSubtitleId(pick.track.id);
          Player.SetSubtitleTrack(pick.track.id).catch(() => {});
        }
        return;
      }
      if (addonSubtitles.loading) return;
      autoDone.current = true;
      if (pick) addSubtitles(pick.addon, false);
      return;
    }
    if (autoDone.current || systemCaptions === undefined) return;
    const auto = autoSubtitle(
      addonSubtitles.subtitles,
      tracks,
      settings.subtitleLanguage,
      captionsOn,
    );
    if (auto || !addonSubtitles.loading) autoDone.current = true;
    if (auto) {
      addSubtitles(auto, false);
      return;
    }
    // mpv may have picked a picture track (a Blu-ray's) with a text one in
    // the same language beside it: the text one takes the profile's style.
    // Nobody's choice either, so the language isn't saved.
    const main = tracks.find((track) => track.type === "sub" && track.selected);
    const instead = captionsOn && main ? textInstead(main, tracks, []) : undefined;
    if (instead && "track" in instead) {
      autoDone.current = true;
      setSubtitleId(instead.track.id);
      Player.SetSubtitleTrack(instead.track.id).catch(() => {});
    }
  });
  // Which addon subtitles are showing, to add again after a reload. After
  // the effect above, which reads the last load's.
  const addonKey = [...added.ids].find(([, id]) => id === subtitleId)?.[0];
  const secondaryAddonKey = [...added.ids].find(([, id]) => id === secondaryId)?.[0];
  // Tracks that are addon files: listed as the addon's row, or not at all.
  const addedIds: ReadonlySet<number> = new Set([...added.ids.values(), ...added.retired]);
  const addonSync = addonKey ? added.syncs.get(subtitleId) : undefined;
  // The addon file showing again, as the addon timed it; the synced copy
  // stays in mpv's list, out of sight.
  const useOriginalTiming = () => {
    const subtitle = addonSubtitles.subtitles.find((each) => each.key === addonKey);
    if (!subtitle) return;
    originalTiming.current.add(subtitle.key);
    const old = subtitleId;
    setAdded((current) => ({ ...current, retired: new Set(current.retired).add(old) }));
    addSubtitles(subtitle, true, true);
  };
  useEffect(() => {
    if (tracks.length === 0) return;
    showingAddon.current = addonKey
      ? addonSubtitles.subtitles.find((subtitle) => subtitle.key === addonKey)
      : undefined;
  });
  // The second line, in the profile's second language, once the main
  // subtitles have settled; or again after a reload, as it was.
  const secondLanguage = settings?.secondSubtitleLanguage ?? "";
  useEffect(() => {
    if (!fileReady || !settings) return;
    if (added.load > 0) {
      const was = showingSecond.current;
      showingSecond.current = undefined;
      if (!was || readdedSecondFor.current === added.load) return;
      readdedSecondFor.current = added.load;
      if ("track" in was) pickSecondary(was.track);
      else addSecondary(was.addon, true);
      return;
    }
    if (autoSecondDone.current || !autoDone.current) return;
    if (!secondLanguage) {
      autoSecondDone.current = true;
      return;
    }
    // Waiting for the main subtitles: a file with none in the profile's
    // language gets none, so there's no second line to put by them.
    if (subtitleId === 0) return;
    const pick = autoSecondary(tracks, addonSubtitles.subtitles, secondLanguage, subtitleId);
    if (pick && "track" in pick) pickSecondary(pick.track.id);
    else if (pick) addSecondary(pick.addon, true);
    else if (!addonSubtitles.loading) autoSecondDone.current = true;
  });
  useEffect(() => {
    if (!fileReady) return;
    const addon = secondaryAddonKey
      ? addonSubtitles.subtitles.find((each) => each.key === secondaryAddonKey)
      : undefined;
    showingSecond.current = addon
      ? { addon }
      : secondaryId > 0 && !secondaryAddonKey
        ? { track: secondaryId }
        : undefined;
  });
  const subtitlesMenu =
    subtitleTracks.length > 0 || addonSubtitles.subtitles.length > 0 || addonSubtitles.loading;
  const timeSubtitles = (to: number) => {
    // In whole steps, so presses add up without float drift.
    const delay = Math.max(-maxSubtitleDelay, Math.min(maxSubtitleDelay, Math.round(to * 10) / 10));
    setSubtitleDelay(delay);
    delayer(delay);
    return delay;
  };
  const timeSubtitlesBy = (by: number) => {
    const delay = timeSubtitles(subtitleDelay + by);
    // As subtitleDelayText puts it, in a sentence.
    const seconds = Math.abs(delay).toFixed(1);
    setNotice({
      text:
        Math.abs(delay) < 0.05
          ? t("Subtitles on time")
          : delay > 0
            ? t("Subtitles {seconds} s later", { seconds })
            : t("Subtitles {seconds} s earlier", { seconds }),
    });
  };
  const cycleSubtitles = () => {
    const id = nextTrackId([0, ...subtitleTracks.map((track) => track.id)], subtitleId);
    pickSubtitles(id);
    const track = subtitleTracks.find((each) => each.id === id);
    setNotice({
      text: track ? t("Subtitles: {track}", { track: trackText(track) }) : t("Subtitles off"),
    });
  };
  // Shift+C: the next track for the second line, then none.
  const cycleSecondary = () => {
    const choices = secondChoices(subtitleTracks, subtitleId);
    if (choices.length === 0) {
      return setNotice({ text: t("No other subtitles for a second line") });
    }
    const id = nextTrackId([0, ...choices.map((track) => track.id)], secondaryId);
    pickSecondary(id);
    const track = choices.find((each) => each.id === id);
    setNotice({
      text: track
        ? t("Second subtitles: {track}", { track: trackText(track) })
        : t("Second subtitles off"),
    });
  };
  const cycleAudio = () => {
    const id = nextTrackId(
      audioTracks.map((track) => track.id),
      audioId,
    );
    pickAudio(id);
    const track = audioTracks.find((each) => each.id === id);
    if (track) setNotice({ text: t("Audio: {track}", { track: trackText(track) }) });
  };

  return {
    audioTracks,
    audioId,
    pickAudio,
    cycleAudio,
    subtitleTracks,
    subtitleId,
    pickSubtitles,
    cycleSubtitles,
    secondaryId,
    pickSecondary,
    addSubtitles,
    addSecondary,
    cycleSecondary,
    addedIds,
    addonKey,
    secondaryAddonKey,
    addonSync,
    useOriginalTiming,
    loadingKey,
    subtitlesMenu,
    subtitleDelay,
    timeSubtitles,
    timeSubtitlesBy,
    addonSubtitles,
  };
}

export type SubtitleTracks = ReturnType<typeof useSubtitleTracks>;

// "English · SDH": a track, in a line.
function trackText(track: Track): string {
  const { name, detail } = trackLabel(track);
  return detail ? `${name} · ${detail}` : name;
}

// The id of the track that's selected, 0 for none.
function selectedId(tracks: Track[]): number {
  return tracks.find((track) => track.selected)?.id ?? 0;
}
