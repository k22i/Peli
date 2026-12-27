import { useMutation, useQueryClient, type Query } from "@tanstack/react-query";

import { Service as Backup, type Restored, type Summary } from "@bindings/backup";
import { toastManager } from "@/components/ui/toast";
import { errorCode } from "@/lib/error-code";
import { locale, t, tn } from "@/lib/i18n";

// Settings › Account › Backup (ADR-0072): Go owns the file and its dialogs;
// this is what the screen says about them.

function counts({ library, progress, watched, addons }: Restored): string {
  const parts = [
    tn(library, "{count} library title", "{count} library titles", { count: library }),
    tn(progress, "{count} progress entry", "{count} progress entries", { count: progress }),
    tn(watched, "{count} watched mark", "{count} watched marks", { count: watched }),
  ];
  if (addons > 0) parts.push(tn(addons, "{count} addon", "{count} addons", { count: addons }));
  return new Intl.ListFormat(locale()).format(parts);
}

const savedAt = new Intl.DateTimeFormat(locale(), { dateStyle: "medium", timeStyle: "short" });

// Whose backup the opened file is, when it was saved and what's in it.
export function backupContents(summary: Summary): string {
  return t("{profile}’s backup from {date}, with {items}.", {
    profile: summary.profile,
    date: savedAt.format(summary.savedAt),
    items: counts(summary),
  });
}

export function restoredMessage(restored: Restored): string {
  const { library, progress, watched, addons } = restored;
  return library + progress + watched + addons === 0
    ? t("Settings replaced; there was nothing new to merge.")
    : t("Settings replaced; merged {items}.", { items: counts(restored) });
}

export type BackupAction = "save" | "open" | "restore";

const failedTitle: Record<BackupAction, string> = {
  save: t("Couldn’t save the backup"),
  open: t("Couldn’t open the backup"),
  restore: t("Couldn’t restore the backup"),
};

// What to tell the user for each code internal/backup gives.
export function backupProblem(
  error: unknown,
  action: BackupAction,
): { title: string; description: string } {
  const title = failedTitle[action];
  switch (errorCode(error)) {
    case "kids_profile":
      return { title, description: t("Kids profiles can’t save or restore backups.") };
    case "synced":
      return { title, description: t("Nuvio keeps this profile; restore into the Guest instead.") };
    case "invalid":
      return { title, description: t("That file isn’t a Peli backup.") };
    case "newer":
      return { title, description: t("A newer Peli made this backup; update Peli first.") };
    case "expired":
      return { title, description: t("The opened file was dropped; choose it again.") };
    default:
      return {
        title,
        description:
          action === "save"
            ? t("The file couldn’t be written; try another place.")
            : t("Something went wrong; try again."),
      };
  }
}

function toastProblem(error: unknown, action: BackupAction) {
  toastManager.add({ type: "error", ...backupProblem(error, action) });
}

export function useSaveBackup(profileId: number) {
  return useMutation({
    mutationFn: (addons: boolean) => Backup.Save(profileId, { addons }),
    onSuccess: (saved) => {
      // False: the user cancelled the file dialog.
      if (saved) toastManager.add({ type: "success", title: t("Backup saved") });
    },
    onError: (error) => toastProblem(error, "save"),
  });
}

export function useOpenBackup() {
  return useMutation({
    mutationFn: () => Backup.Open(),
    onError: (error) => toastProblem(error, "open"),
  });
}

// Whether a query holds something of this profile's: its id comes second in
// the key, except for the profile's settings.
function ofProfile(profileId: number) {
  return ({ queryKey }: Query) =>
    queryKey[1] === profileId || (queryKey[0] === "settings" && queryKey[2] === profileId);
}

export function useRestoreBackup(profileId: number) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (token: string) => Backup.Restore(profileId, token),
    onSuccess: async (restored) => {
      await queryClient.invalidateQueries({ predicate: ofProfile(profileId) });
      toastManager.add({
        type: "success",
        title: t("Backup restored"),
        description: restoredMessage(restored),
      });
    },
    onError: (error) => toastProblem(error, "restore"),
  });
}
