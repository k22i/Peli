import { useQuery } from "@tanstack/react-query";

import { SettingRow } from "@/components/settings/settings-section";
import { ResponsiveSelect } from "@/components/ui/responsive-select";
import { toastManager } from "@/components/ui/toast";
import { Service as Cast } from "@bindings/cast";
import { applyLanguage, appLanguages, isAppLanguage, languageNames, t } from "@/lib/i18n";
import { Player } from "@/lib/player";
import { deviceSettingsQuery, useSaveDeviceSettings } from "@/lib/settings";

// The cast states with something on the TV.
const casting = new Set(["connecting", "loading", "playing", "paused", "buffering"]);

// A reload would drop the player's page from under what's playing, here or on
// a TV. An answer that doesn't come doesn't hold the setting back.
async function somethingPlays(): Promise<boolean> {
  const [player, cast] = await Promise.allSettled([Player.Snapshot(), Cast.State()]);
  return (
    (player.status === "fulfilled" && player.value.active) ||
    (cast.status === "fulfilled" && casting.has(cast.value.status))
  );
}

// Settings › Languages' "App language" (ADR-0074).
export function LanguageRow() {
  const device = useQuery(deviceSettingsQuery).data;
  const save = useSaveDeviceSettings();
  const items = [
    { value: "system" as const, label: t("System") },
    ...appLanguages.map((code) => ({ value: code, label: languageNames[code] })),
  ];

  const choose = async (next: (typeof items)[number]["value"]) => {
    if (!device) return;
    const language = next === "system" ? "" : next;
    if (language === device.language) return;
    if (await somethingPlays()) {
      toastManager.add({ title: t("Stop what’s playing to change the language") });
      return;
    }
    save.mutate({ ...device, language }, { onSuccess: () => applyLanguage(language) });
  };

  return (
    <SettingRow
      id="app-language"
      label={t("App language")}
      description={t("Changing it reloads Peli. This device.")}
    >
      <ResponsiveSelect
        items={items}
        value={device && isAppLanguage(device.language) ? device.language : "system"}
        disabled={!device}
        onValueChange={(next) => {
          if (next) void choose(next);
        }}
        aria-labelledby="app-language-label"
        aria-describedby="app-language-description"
        className="w-44"
      />
    </SettingRow>
  );
}
