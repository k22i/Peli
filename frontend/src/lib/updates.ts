import { queryOptions, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Events } from "@wailsio/runtime";
import { useEffect } from "react";

import { toastManager } from "@/components/ui/toast";
import { feature } from "@/lib/features";
import { t } from "@/lib/i18n";
import { currentPlatform } from "@/lib/platform";
import { Reason, Service as Updates, State, type Status } from "@bindings/updates";

// Updates (#83, ADR-0054): internal/updates looks for a new release by
// itself, downloads it and checks its signature, then says it's ready. It
// installs only when the user restarts Peli, and Go refuses to restart while
// something is playing.

export { Reason as UpdateReason, State as UpdateState };
export type UpdateStatus = Status;

// Sent by internal/updates whenever the status changes, with the Status.
export const updateStatusEvent = "updates:status";

export const updateStatusQuery = queryOptions({
  queryKey: ["updates", "status"],
  queryFn: () => Updates.Status(),
  // Not bound on iOS: App Store updates (ADR-0055).
  enabled: () => feature("updates"),
  staleTime: Number.POSITIVE_INFINITY,
});

// Keeps the status as Go sends it. Mounted once, at the root.
export function useUpdateEvents() {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!feature("updates")) return undefined;
    return Events.On(updateStatusEvent, (event) => {
      queryClient.setQueryData(updateStatusQuery.queryKey, event.data);
    });
  }, [queryClient]);
}

export function useUpdateStatus(): Status | undefined {
  return useQuery(updateStatusQuery).data;
}

// The version ready to install, if there is one.
export function readyVersion(status: Status | undefined): string | undefined {
  return status?.state === State.Ready ? status.version : undefined;
}

// The version a manual check found and is waiting to hear about: "Download"
// hasn't been pressed, or the background check hasn't started yet.
export function foundVersion(status: Status | undefined): string | undefined {
  return status?.state === State.Available ? status.version : undefined;
}

// The version on its way: found, still downloading and checking.
export function availableVersion(status: Status | undefined): string | undefined {
  return status?.state === State.Downloading ? status.version : undefined;
}

// The code updates.MarshalError put in a call's cause.
export function updateErrorCode(error: unknown): string | undefined {
  const cause: unknown = error instanceof Error ? error.cause : undefined;
  const code =
    typeof cause === "object" && cause !== null && "code" in cause ? cause.code : undefined;
  return typeof code === "string" ? code : undefined;
}

// "Check now": looks for a release and nothing more. Go answers at once and
// the status events say what it found.
export function useCheckForUpdates() {
  return useMutation({ mutationFn: () => Updates.Check() });
}

// "Download": the answer to the question a check asks. Go downloads and
// checks the release, then the status events say it's ready.
export function useDownloadUpdate() {
  return useMutation({
    mutationFn: () => Updates.Download(),
    onError: () => {
      toastManager.add({
        type: "error",
        title: t("Couldn’t download the update"),
        description: t("Try again, or check for updates later."),
      });
    },
  });
}

// "Restart to update": Peli quits, the new version goes in its place and
// opens. The window closes, so success needs nothing more.
export function useRestartToUpdate() {
  return useMutation({
    mutationFn: () => Updates.Restart(),
    onError: (error) => {
      toastManager.add({
        type: "error",
        title: t("Couldn’t restart Peli"),
        description:
          updateErrorCode(error) === "playing"
            ? t("Stop what’s playing first.")
            : t("Try again, or quit Peli and open it again."),
      });
    },
  });
}

// What Settings › About says about updates, in a sentence.
export function updateSummary(status: Status | undefined): string {
  if (!status) return "…";
  switch (status.state) {
    case State.Off:
      switch (status.reason) {
        case Reason.Development:
          return t("Development builds don’t update.");
        case Reason.NotInstalled:
          return currentPlatform() === "windows"
            ? t("Install Peli with its installer to get updates.")
            : t("Move Peli to your Applications folder to get updates.");
        case Reason.ReadOnly:
          return t(
            "Peli can’t replace itself in the folder it’s in. Download new versions instead.",
          );
        default:
          return t("Updates aren’t available on this computer yet.");
      }
    case State.Checking:
      return t("Checking for updates…");
    case State.UpToDate:
      return t("Peli is up to date.");
    case State.Available:
      return t("Peli {version} is available. It downloads when you say so.", {
        version: status.version ?? "",
      });
    case State.Downloading: {
      const total = status.total ?? 0;
      const percent = total > 0 ? Math.floor(((status.written ?? 0) / total) * 100) : 0;
      return t("Downloading Peli {version}… {percent} %", {
        version: status.version ?? "",
        percent,
      });
    }
    case State.Ready:
      return t("Peli {version} is ready. It installs when you restart Peli.", {
        version: status.version ?? "",
      });
    case State.Failed:
      return status.problem ?? t("The last check didn’t work. Peli tries again later.");
    default:
      return t("Peli checks for updates in the background.");
  }
}

// The one toast the updater speaks through, so the "available" toast turns
// into the "ready" one in place rather than stacking a second.
const updateToastId = "peli-update";

// Says an update is on its way as soon as the feed names one, then says it's
// ready — with Restart — once it's downloaded and checked. It's actionable,
// so it stays until it's used or swiped away. Nothing appears over a film:
// it waits until the player is closed, and closes if one opens.
export function useUpdateToast(playing: boolean) {
  const status = useUpdateStatus();
  const { mutate: restart } = useRestartToUpdate();
  const available = availableVersion(status);
  const ready = readyVersion(status);

  useEffect(() => {
    // ToastProvider starts listening in its own effect, and a parent's effect
    // runs after its children's: a toast said on the first render would reach
    // nobody. A microtask is after every one of them, so it lands.
    let gone = false;
    queueMicrotask(() => {
      if (gone) return;
      if (playing) {
        // Not over a film, and not held back either: it comes back when the
        // player closes.
        toastManager.close(updateToastId);
        return;
      }
      if (ready) {
        toastManager.add({
          id: updateToastId,
          type: "info",
          title: t("Peli {version} is ready", { version: ready }),
          description: t("It installs when you restart Peli."),
          timeout: 0,
          actionProps: { children: t("Restart"), onClick: () => restart() },
        });
        return;
      }
      if (available) {
        toastManager.add({
          id: updateToastId,
          type: "loading",
          title: t("Peli {version} is available", { version: available }),
          description: t(
            "Downloading it in the background. You can restart into it when it’s ready.",
          ),
          timeout: 0,
        });
        return;
      }
      // Nothing to say: up to date, off, or the download failed.
      toastManager.close(updateToastId);
    });
    return () => {
      gone = true;
    };
  }, [available, ready, playing, restart]);
}
