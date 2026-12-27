import { useQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";

import type { Summary } from "@bindings/backup";
import { SettingRow, SettingsGroup } from "@/components/settings/settings-section";
import {
  AlertDialog,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { BottomSheet, BottomSheetTitle } from "@/components/ui/bottom-sheet";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { profilesQuery } from "@/lib/account";
import { backupContents, useOpenBackup, useRestoreBackup, useSaveBackup } from "@/lib/backup";
import { t } from "@/lib/i18n";
import { useCurrentProfile } from "@/lib/profile";
import { useCompactShell } from "@/lib/shell-mode";

// Settings › Account's Backup group (ADR-0072): save this profile to a file,
// and restore one into a local profile.
export function BackupRows({ profileId }: { profileId: number }) {
  const profile = useCurrentProfile();
  const hasGuest = useQuery(profilesQuery).data?.some((p) => p.guest) === true;
  const [saving, setSaving] = useState(false);
  const [addons, setAddons] = useState(false);
  const [opened, setOpened] = useState<Summary | null>(null);
  const save = useSaveBackup(profileId);
  const open = useOpenBackup();
  const restore = useRestoreBackup(profileId);

  if (profile.kids) return null;

  const restoreHelp = profile.guest
    ? t("Merges a backup file into this profile.")
    : hasGuest
      ? t("Nuvio keeps this profile; to restore a backup, choose Switch profile, then Guest.")
      : t("Nuvio keeps this profile; to restore a backup, sign out and continue as a guest.");

  return (
    <SettingsGroup title={t("Backup")}>
      <SettingRow
        id="backup-save"
        label={t("Save a backup")}
        description={t("Library, progress and settings, in a file you keep.")}
      >
        <Button
          variant="outline"
          size="sm"
          aria-label={t("Save a backup")}
          loading={save.isPending}
          onClick={() => {
            // Off each time: including addons is a choice made per file.
            setAddons(false);
            setSaving(true);
          }}
        >
          {t("Save")}
        </Button>
      </SettingRow>
      <SettingRow id="backup-restore" label={t("Restore a backup")} description={restoreHelp}>
        <Button
          variant="outline"
          size="sm"
          aria-label={t("Restore a backup")}
          aria-describedby="backup-restore-description"
          disabled={!profile.guest}
          loading={open.isPending}
          onClick={() => open.mutate(undefined, { onSuccess: setOpened })}
        >
          {t("Restore")}
        </Button>
      </SettingRow>

      <Question
        open={saving}
        onClose={() => setSaving(false)}
        title={t("Save a backup")}
        description={t("Your library, progress, watched marks and settings.")}
        action={
          <Button
            onClick={() => {
              setSaving(false);
              save.mutate(addons);
            }}
          >
            {t("Save")}
          </Button>
        }
      >
        <div className="flex items-center justify-between gap-4">
          <div className="flex flex-col gap-0.5">
            <span id="backup-addons-label" className="type-item">
              {t("Include addons")}
            </span>
            <p id="backup-addons-description" className="text-small text-muted-foreground">
              {t("Addon addresses can contain your debrid key, so keep the file private.")}
            </p>
          </div>
          <Switch
            aria-labelledby="backup-addons-label"
            aria-describedby="backup-addons-description"
            checked={addons}
            onCheckedChange={setAddons}
          />
        </div>
      </Question>

      <Question
        open={opened !== null}
        onClose={() => setOpened(null)}
        title={t("Restore this backup?")}
        description={
          opened &&
          t("{contents} Settings are replaced; library and progress are merged.", {
            contents: backupContents(opened),
          })
        }
        action={
          <Button
            loading={restore.isPending}
            onClick={() =>
              // The token works once, so a failure means opening the file again.
              opened && restore.mutate(opened.token, { onSettled: () => setOpened(null) })
            }
          >
            {t("Restore")}
          </Button>
        }
      />
    </SettingsGroup>
  );
}

// A question with Cancel and one action: a dialog, or a sheet on the iPhone.
function Question({
  open,
  onClose,
  title,
  description,
  action,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description: ReactNode;
  action: ReactNode;
  children?: ReactNode;
}) {
  const compact = useCompactShell();
  const onOpenChange = (next: boolean) => {
    if (!next) onClose();
  };
  const cancel = (
    <Button variant="ghost" onClick={onClose}>
      {t("Cancel")}
    </Button>
  );

  if (compact) {
    return (
      <BottomSheet
        open={open}
        onOpenChange={onOpenChange}
        label={title}
        header={<BottomSheetTitle>{title}</BottomSheetTitle>}
      >
        <div className="flex flex-col gap-4">
          <p className="text-[15px] text-pretty text-muted-foreground">{description}</p>
          {children}
          <div className="flex flex-col gap-2 *:h-11">
            {action}
            {cancel}
          </div>
        </div>
      </BottomSheet>
    );
  }
  return (
    <AlertDialog open={open} onOpenChange={onOpenChange}>
      <AlertDialogPopup>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {children && <div className="px-6 pb-4">{children}</div>}
        <AlertDialogFooter>
          {cancel}
          {action}
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
}
