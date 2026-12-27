import { useMutation, useQueryClient, type Query } from "@tanstack/react-query";

import { Service as Backup, type Restored, type Summary } from "@bindings/backup";
import { toastManager } from "@/components/ui/toast";
import { errorCode } from "@/lib/error-code";

// Settings › Account › Backup (ADR-0072): Go owns the file and its dialogs;
// this is what the screen says about them.

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function counts({ library, progress, watched, addons }: Restored): string {
  const parts = [
    count(library, "library title", "library titles"),
    count(progress, "progress entry", "progress entries"),
    count(watched, "watched mark", "watched marks"),
  ];
  if (addons > 0) parts.push(count(addons, "addon", "addons"));
  return new Intl.ListFormat("en").format(parts);
}

const savedAt = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

// Whose backup the opened file is, when it was saved and what's in it.
export function backupContents(summary: Summary): string {
  return `${summary.profile}’s backup from ${savedAt.format(summary.savedAt)}, with ${counts(summary)}.`;
}

export function restoredMessage(restored: Restored): string {
  const { library, progress, watched, addons } = restored;
  return library + progress + watched + addons === 0
    ? "Settings replaced; there was nothing new to merge."
    : `Settings replaced; merged ${counts(restored)}.`;
}

export type BackupAction = "save" | "open" | "restore";

const failedTitle: Record<BackupAction, string> = {
  save: "Couldn’t save the backup",
  open: "Couldn’t open the backup",
  restore: "Couldn’t restore the backup",
};

// What to tell the user for each code internal/backup gives.
export function backupProblem(
  error: unknown,
  action: BackupAction,
): { title: string; description: string } {
  const title = failedTitle[action];
  switch (errorCode(error)) {
    case "kids_profile":
      return { title, description: "Kids profiles can’t save or restore backups." };
    case "synced":
      return { title, description: "Nuvio keeps this profile; restore into the Guest instead." };
    case "invalid":
      return { title, description: "That file isn’t a Peli backup." };
    case "newer":
      return { title, description: "A newer Peli made this backup; update Peli first." };
    case "expired":
      return { title, description: "The opened file was dropped; choose it again." };
    default:
      return {
        title,
        description:
          action === "save"
            ? "The file couldn’t be written; try another place."
            : "Something went wrong; try again.",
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
      if (saved) toastManager.add({ type: "success", title: "Backup saved" });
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
        title: "Backup restored",
        description: restoredMessage(restored),
      });
    },
    onError: (error) => toastProblem(error, "restore"),
  });
}
