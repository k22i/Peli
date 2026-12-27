import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { near } from "@/components/player/compare";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import { feature } from "@/lib/features";
import {
  aspectName,
  aspectRatios,
  cycle,
  defaultFraming,
  fitModes,
  fitName,
  framingOf,
  unzoomed,
  zoomBy,
  zoomLabel,
  type Framing,
} from "@/lib/framing";
import { t } from "@/lib/i18n";
import { pictureOf, savePreset, standardPicture, userPreset, type Picture } from "@/lib/picture";
import { latestOnly, Player, useAhead, type PlayerState, type Watching } from "@/lib/player";
import { profileKnown } from "@/lib/profile";
import { qualityOf, type Quality } from "@/lib/quality";
import type {
  useSaveDeviceSettings,
  useSaveProfileSettings,
  ProfileSettings,
  DeviceSettings,
} from "@/lib/settings";
import { audioOf, soundOf, type Audio, type Sound } from "@/lib/sound";
import {
  titleAdjustmentsQuery,
  useSaveTitleAdjustments,
  withSection,
} from "@/lib/title-adjustments";

// The picture, framing, quality and sound of what plays: the title's own,
// else the profile's or the device's. A change shows at once and is kept.
export function usePictureAndSound({
  profileId,
  watching,
  settings,
  saveSettings,
  device,
  saveDevice,
  state,
  ready,
  touchLayout,
  load,
  sheets: { pictureOpen, sheetTab, mini },
  setNotice,
}: {
  profileId: number;
  watching: Watching | undefined;
  settings: ProfileSettings | undefined;
  saveSettings: ReturnType<typeof useSaveProfileSettings>;
  device: DeviceSettings | undefined;
  saveDevice: ReturnType<typeof useSaveDeviceSettings>;
  state: PlayerState;
  ready: boolean;
  touchLayout: boolean;
  // Each load of the file starts over (useAddedSubtitles).
  load: number;
  sheets: PlayerSheets;
  setNotice: (notice: { text: string }) => void;
}) {
  // The picture (P): the title's own, else the profile's (lib/picture.ts),
  // as Go applied it at load. A change shows at once and is kept for the
  // title (a show's id for every episode); a file nothing names keeps it
  // until it ends.
  const titleKey = watching && profileKnown(profileId) ? watching.contentId : "";
  const adjustments = useQuery({
    ...titleAdjustmentsQuery(profileId, titleKey),
    enabled: titleKey !== "",
  }).data;
  const saveAdjustments = useSaveTitleAdjustments(profileId, titleKey);
  // The touch player's pinch (#131): zoomed to fill (mpv's panscan 1, which
  // crops a wide film to a tall phone's shape) or the original picture.
  // Kept for the session, and for the title when there is one.
  const [sessionFill, setSessionFill] = useState<boolean>();
  const fill = sessionFill ?? adjustments?.fill ?? false;
  useEffect(() => {
    if (!touchLayout || !ready || state.loading) return;
    Player.SetPanscan(fill ? 1 : 0).catch(() => {});
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a reload (load) applies it again
  }, [touchLayout, ready, state.loading, fill, load]);
  const changeFill = (to: boolean) => {
    setSessionFill(to);
    setNotice({ text: to ? t("Zoomed to fill") : t("Original") });
    if (titleKey) saveAdjustments.mutate(withSection(adjustments, "fill", to));
  };
  const [unsavedPicture, setUnsavedPicture] = useState<Picture>();
  const picture = unsavedPicture ?? pictureOf(settings, adjustments);
  const namedPictures = settings?.picturePresets ?? [];
  const [picturer] = useState(() => latestOnly(Player.SetPicture));
  const changePicture = (changed: Picture) => {
    picturer(changed);
    if (!titleKey) {
      setUnsavedPicture(changed);
      return;
    }
    saveAdjustments.mutate(withSection(adjustments, "picture", changed));
  };
  const resetPicture = () => {
    setUnsavedPicture(undefined);
    picturer(settings?.picture ?? standardPicture);
    if (titleKey) saveAdjustments.mutate(withSection(adjustments, "picture", undefined));
  };
  const pictureForAll = () => {
    if (!settings) return;
    saveSettings.mutate({ ...settings, picture } satisfies ProfileSettings);
    setUnsavedPicture(undefined);
    if (titleKey && adjustments?.picture) {
      saveAdjustments.mutate(withSection(adjustments, "picture", undefined));
    }
    setNotice({ text: t("Picture set for all titles") });
  };
  const savePicturePreset = (name: string) => {
    const presets = settings && savePreset(namedPictures, name, picture);
    if (!settings || !presets) return;
    saveSettings.mutate({ ...settings, picturePresets: presets } satisfies ProfileSettings);
    changePicture({ ...picture, preset: userPreset(name.trim()) });
    setNotice({ text: t("Saved “{name}”", { name: name.trim() }) });
  };
  // The framing (the sheet's Framing tab, Shift+F, Shift+A, = − 0, ⌥ and the
  // arrows, a drag while zoomed): kept for the title like the picture.
  const [unsavedFraming, setUnsavedFraming] = useState<Framing>();
  const framing = unsavedFraming ?? framingOf(settings, adjustments);
  const [framer] = useState(() => latestOnly(Player.SetFraming));
  const changeFraming = (changed: Framing) => {
    framer(changed);
    if (!titleKey) {
      setUnsavedFraming(changed);
      return;
    }
    saveAdjustments.mutate(withSection(adjustments, "framing", changed));
  };
  const resetFraming = () => {
    setUnsavedFraming(undefined);
    framer(framingOf(settings, null));
    if (titleKey) saveAdjustments.mutate(withSection(adjustments, "framing", undefined));
  };
  const framingForAll = () => {
    if (!settings) return;
    const { fit, autoCrop } = framing;
    saveSettings.mutate({
      ...settings,
      framing: { ...defaultFraming, fit, autoCrop },
    } satisfies ProfileSettings);
    setNotice({ text: t("Fit and black bars set for all titles") });
  };
  const cycleFit = () => {
    const fit = cycle<string>(
      fitModes.map(({ id }) => id),
      framing.fit,
    );
    changeFraming({ ...framing, fit });
    setNotice({ text: fitName(fit) });
  };
  const cycleAspect = () => {
    const ids: string[] = aspectRatios.map(({ id }) => id);
    const aspect = ids.includes(framing.aspect) ? cycle(ids, framing.aspect) : "auto";
    changeFraming({ ...framing, aspect });
    setNotice({ text: t("Aspect {aspect}", { aspect: aspectName(aspect) }) });
  };
  const zoom = (steps: number) => {
    const changed = zoomBy(framing, steps);
    changeFraming(changed);
    setNotice({ text: t("Zoom {zoom}", { zoom: zoomLabel(changed.zoom) }) });
  };
  // How hard the renderer works (the sheet's Quality tab): the title's own,
  // else this device's.
  const [unsavedQuality, setUnsavedQuality] = useState<Quality>();
  const quality = unsavedQuality ?? qualityOf(device, adjustments);
  const [qualifier] = useState(() => latestOnly(Player.SetQuality));
  const changeQuality = (changed: Quality) => {
    qualifier(changed);
    if (!titleKey) {
      setUnsavedQuality(changed);
      return;
    }
    saveAdjustments.mutate(withSection(adjustments, "quality", changed));
  };
  const resetQuality = () => {
    setUnsavedQuality(undefined);
    qualifier(qualityOf(device, null));
    if (titleKey) saveAdjustments.mutate(withSection(adjustments, "quality", undefined));
  };
  const qualityForAll = () => {
    if (!device) return;
    saveDevice.mutate({ ...device, quality });
    setUnsavedQuality(undefined);
    if (titleKey && adjustments?.quality) {
      saveAdjustments.mutate(withSection(adjustments, "quality", undefined));
    }
    setNotice({ text: t("Quality set for this device") });
  };
  // How it sounds (the sheet's Sound tab, B): the title's own, else the
  // profile's; the output is this device's; the delay is this video's.
  const [unsavedSound, setUnsavedSound] = useState<Sound>();
  const sound = unsavedSound ?? soundOf(settings, adjustments);
  const [sounder] = useState(() => latestOnly(Player.SetSound));
  const changeSound = (changed: Sound) => {
    sounder(changed);
    if (!titleKey) {
      setUnsavedSound(changed);
      return;
    }
    saveAdjustments.mutate(withSection(adjustments, "sound", changed));
  };
  const resetSound = () => {
    setUnsavedSound(undefined);
    sounder(soundOf(settings, null));
    if (titleKey) saveAdjustments.mutate(withSection(adjustments, "sound", undefined));
  };
  const soundForAll = () => {
    if (!settings) return;
    saveSettings.mutate({ ...settings, sound } satisfies ProfileSettings);
    setUnsavedSound(undefined);
    if (titleKey && adjustments?.sound) {
      saveAdjustments.mutate(withSection(adjustments, "sound", undefined));
    }
    setNotice({ text: t("Sound set for all titles") });
  };
  const toggleDialogue = () => {
    const dialogueBoost = !sound.dialogueBoost;
    changeSound({ ...sound, dialogueBoost });
    setNotice({ text: dialogueBoost ? t("Dialogue boost on") : t("Dialogue boost off") });
  };
  const audio = audioOf(device);
  const [audioer] = useState(() => latestOnly(Player.SetAudio));
  const changeAudio = (changed: Audio) => {
    audioer(changed);
    if (device) saveDevice.mutate({ ...device, audio: changed });
  };
  const [audioDelay, setAudioDelay] = useAhead(state.audioDelay ?? 0, near);
  const [audioDelayer] = useState(() => latestOnly(Player.SetAudioDelay));
  const changeAudioDelay = (to: number) => {
    setAudioDelay(to);
    audioDelayer(to);
  };
  const audioDevices = useQuery({
    queryKey: ["player", "audio-devices"],
    queryFn: async () => (await Player.AudioDevices()) ?? [],
    // iOS has the system's own output; AudioDevices isn't bound there.
    enabled: feature("audioOutput") && pictureOpen && sheetTab === "sound",
  }).data;
  const surround =
    ((state.tracks ?? []).find((track) => track.type === "audio" && track.selected)?.channels ??
      0) > 2;

  // 0: back to the whole picture.
  const resetZoom = () => {
    if (!ready || mini || (framing.zoom === 0 && !framing.panX && !framing.panY)) return;
    changeFraming(unzoomed(framing));
    setNotice({ text: t("Zoom 1×") });
  };

  return {
    titleKey,
    resetZoom,
    fill,
    changeFill,
    framing,
    changeFraming,
    framer,
    cycleFit,
    cycleAspect,
    zoom,
    toggleDialogue,
    // The dock's Picture and sound button has a dot.
    changed:
      picture.preset !== "standard" || JSON.stringify(framing) !== JSON.stringify(defaultFraming),
    // The sheet's four tabs, as PictureSheet takes them.
    sheet: {
      picture: {
        picture,
        presets: namedPictures,
        own: adjustments?.picture != null || unsavedPicture !== undefined,
        onPreview: picturer,
        onChange: changePicture,
        onReset: resetPicture,
        onUseForAll: pictureForAll,
        onSavePreset: savePicturePreset,
      },
      framing: {
        framing,
        own: adjustments?.framing != null || unsavedFraming !== undefined,
        found: state.autoCrop ?? undefined,
        onPreview: framer,
        onChange: changeFraming,
        onReset: resetFraming,
        onUseForAll: framingForAll,
      },
      sound: {
        sound,
        own: adjustments?.sound != null || unsavedSound !== undefined,
        onChange: changeSound,
        onReset: resetSound,
        onUseForAll: soundForAll,
        delay: audioDelay,
        onDelayChange: changeAudioDelay,
        audio,
        devices: audioDevices ?? [],
        onAudioChange: changeAudio,
        surround,
      },
      quality: {
        quality,
        own: adjustments?.quality != null || unsavedQuality !== undefined,
        hdrShown: state.hdr,
        onPreview: qualifier,
        onChange: changeQuality,
        onReset: resetQuality,
        onUseForAll: qualityForAll,
      },
    },
  };
}

export type PictureAndSound = ReturnType<typeof usePictureAndSound>;
