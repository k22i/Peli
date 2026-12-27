import { useEffect, useState } from "react";

import {
  defaultSubtitleStyle,
  type PanelTab,
  type SubtitleStyle,
} from "@/components/player/subtitle-panel";
import { touchChromeRem } from "@/components/player/touch-chrome";
import { t } from "@/lib/i18n";
import { latestOnly, Player, type PlayerState } from "@/lib/player";
import type {
  useSaveDeviceSettings,
  useSaveProfileSettings,
  ProfileSettings,
  DeviceSettings,
} from "@/lib/settings";
import {
  liftNow,
  liftText,
  liftToClear,
  nudgeLift,
  nudgeSize,
  useWindowHeight,
} from "@/lib/subtitle-position";

// How long the subtitles stay where a nudge put them, to show it, before
// they rise for the controls again.
const nudgeShown = 2500;
// The party's reactions (ADR-0051) take a row of the controls while it runs:
// above the seek bar, in the dock or in the touch chrome. In rem, here and at
// the root's --party-row, so the cards, the prompts and the subtitle lift all
// move up by it.
export const reactionRowRem = 2.75;
// What subtitle-position calls the full dock's clearance, in rem: where the
// controls' top edge is. The reactions row is one more than that.
const dockClearanceRem = 8;

export function useSubtitleStyle({
  settings,
  saveSettings,
  device,
  saveDevice,
  ready,
  mini,
  hasSubtitles,
  setNotice,
}: {
  settings: ProfileSettings | undefined;
  saveSettings: ReturnType<typeof useSaveProfileSettings>;
  device: DeviceSettings | undefined;
  saveDevice: ReturnType<typeof useSaveDeviceSettings>;
  ready: boolean;
  mini: boolean;
  // The file has subtitle tracks to nudge.
  hasSubtitles: boolean;
  setNotice: (notice: { text: string }) => void;
}) {
  // This device has subtitles on for every file, in its own style.
  const always = device?.subtitles?.always === true;
  // How subtitles look: the profile's, or this device's when its subtitles
  // are always on; changed live from the panel or by keys (R and G nudge
  // their place and size). A change lasts until this video ends; "Save as my
  // style" is what makes it the profile's (or, always on, the device's).
  const [subStyle, setSubStyle] = useState<SubtitleStyle>();
  const savedStyle =
    always && device?.subtitles?.style?.font
      ? device.subtitles.style
      : settings?.subtitleStyle?.font
        ? settings.subtitleStyle
        : defaultSubtitleStyle;
  const style = subStyle ?? savedStyle;
  const [styler] = useState(() => latestOnly(Player.SetSubtitleStyle));
  const restyle = setSubStyle;
  // A nudge shows where it put the subtitles for a moment, before they rise
  // for the controls (below) again.
  const [nudgedAt, setNudgedAt] = useState<number>();
  useEffect(() => {
    if (nudgedAt === undefined) return undefined;
    const timer = setTimeout(() => setNudgedAt(undefined), nudgeShown);
    return () => clearTimeout(timer);
  }, [nudgedAt]);
  const styleUnsaved = JSON.stringify(style) !== JSON.stringify(savedStyle);
  const saveStyle = () => {
    // Always on, the style belongs to the device: it's in the device's
    // subtitles, not the profile's.
    if (always) {
      if (!device) return;
      saveDevice.mutate({ ...device, subtitles: { ...device.subtitles, style } });
    } else if (settings) {
      saveSettings.mutate({ ...settings, subtitleStyle: style } satisfies ProfileSettings);
    } else return;
    setSubStyle(undefined);
    setNotice({ text: t("Saved as your subtitle style") });
  };
  // R raises the subtitles and Shift+R lowers them; G shrinks them and
  // Shift+G grows them. Each shows at once and says where it left them.
  const nudgeSubtitles = (lift: number, size: number) => {
    if (!ready || mini || !hasSubtitles) return;
    const lifted = nudgeLift(style.lift, lift);
    const sized = nudgeSize(style.size, size);
    if (lifted === style.lift && sized === style.size) {
      return setNotice({
        text: size
          ? size < 0
            ? t("Subtitles at their smallest")
            : t("Subtitles at their largest")
          : lift > 0
            ? t("Subtitles as high as they go")
            : t("Subtitles as low as they go"),
      });
    }
    restyle({ ...style, lift: lifted, size: sized });
    if (lift) setNudgedAt(Date.now());
    setNotice({
      text: size
        ? t("Subtitle size {percent} %", { percent: sized })
        : t("Subtitles: {position}", { position: liftText(lifted) }),
    });
  };

  return { style, restyle, styler, styleUnsaved, saveStyle, nudgedAt, nudgeSubtitles };
}

export type SubtitleStyling = ReturnType<typeof useSubtitleStyle>;

// Where the subtitles sit right now, told to mpv; returns the lift for the
// second line, drawn here.
export function useSubtitleLift({
  styling: { style, styler, nudgedAt },
  state,
  settingsLoaded: loaded,
  added,
  ready,
  shown,
  panel,
  layout: { mini, touch, touchLayout, bottomRow, reactionRow },
}: {
  styling: SubtitleStyling;
  state: PlayerState;
  settingsLoaded: boolean;
  // Each load of the file starts over (useAddedSubtitles).
  added: { load: number };
  ready: boolean;
  // The controls show.
  shown: boolean;
  panel: PanelTab | undefined;
  layout: {
    mini: boolean;
    touch: boolean;
    touchLayout: boolean;
    bottomRow: boolean;
    reactionRow: boolean;
  };
}) {
  // The subtitles rise to clear the controls while they show, and settle
  // back when they hide. The user's own lift doesn't add to that: the
  // higher of the two wins, so a lift set to dodge the controls once doesn't
  // leave them too high the rest of the time. Nudging, or the Style tab's
  // Position slider, shows the lift itself.
  const windowHeight = useWindowHeight();
  const previewing = nudgedAt !== undefined || panel === "style";
  const lifted = liftNow(
    style.lift,
    shown && !previewing && ready,
    touchLayout
      ? liftToClear(
          windowHeight,
          false,
          16,
          (bottomRow ? touchChromeRem.series : touchChromeRem.movie) +
            (reactionRow ? reactionRowRem : 0),
        )
      : liftToClear(
          windowHeight,
          mini,
          touch ? 20 : 16,
          // The reactions row rides on top of the dock: the subtitles clear it
          // too, while it shows.
          reactionRow ? dockClearanceRem + reactionRowRem : undefined,
        ),
  );
  useEffect(() => {
    // A new file starts with the profile's style (Go sets it at load).
    if (!ready || state.loading || !loaded) return;
    styler({ ...style, lift: lifted });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- a reload (load) applies it again
  }, [style, lifted, ready, state.loading, loaded, added.load, styler]);
  return lifted;
}
