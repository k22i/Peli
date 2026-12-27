import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { Service as Notify } from "@bindings/notify";
import { SettingRow, SettingsGroup } from "@/components/settings/settings-section";
import { Switch } from "@/components/ui/switch";
import { toastManager } from "@/components/ui/toast";
import { currentPlatform } from "@/lib/platform";
import { notifyPermissionQuery } from "@/lib/reminders";
import { profileSettingsQuery, useSaveProfileSettings } from "@/lib/settings";

// Where the system keeps the switch Peli can't flip once the user said no.
function deniedCopy(): string {
  const where = { ios: "iOS Settings", windows: "Windows Settings" }[currentPlatform() as string];
  return `Allow notifications for Peli in ${where ?? "macOS System Settings"} to turn this on.`;
}

// Settings › Playback's new-episode notifications (ADR-0069).
export function NotificationRows({ profileId }: { profileId: number }) {
  const client = useQueryClient();
  const permission = useQuery(notifyPermissionQuery).data;
  const settings = useQuery(profileSettingsQuery(profileId)).data;
  const save = useSaveProfileSettings(profileId);

  const set = (episodeNotifications: boolean) => {
    // Read now, not at the click: the permission prompt can sit a while.
    const latest = client.getQueryData(profileSettingsQuery(profileId).queryKey);
    if (latest) save.mutate({ ...latest, episodeNotifications });
  };
  const ask = useMutation({
    mutationFn: () => Notify.Request(),
    onSuccess: (answer) => {
      client.setQueryData(notifyPermissionQuery.queryKey, answer);
      if (answer === "granted") set(true);
    },
    onError: () => toastManager.add({ type: "error", title: "Couldn’t turn on notifications" }),
  });

  if (!permission || permission === "unsupported" || !settings) return null;
  return (
    <SettingsGroup title="Notifications">
      <SettingRow
        id="episode-notifications"
        label="New episode notifications"
        description={
          permission === "denied"
            ? deniedCopy()
            : "Tells you when a show in your library has a new episode."
        }
      >
        <Switch
          aria-labelledby="episode-notifications-label"
          aria-describedby="episode-notifications-description"
          checked={settings.episodeNotifications && permission === "granted"}
          disabled={ask.isPending}
          onCheckedChange={(on) => (on ? ask.mutate() : set(false))}
        />
      </SettingRow>
    </SettingsGroup>
  );
}
