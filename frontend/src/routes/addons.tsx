import { useQuery } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { Plus } from "lucide-react";
import { useRef, useState } from "react";

import { ConfigureDialog, InstallDialog } from "@/components/addons/addon-dialogs";
import { addonLabel as label, useAddonEdits } from "@/components/addons/addon-edits";
import { AddonRow, type DropEdge } from "@/components/addons/addon-row";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { toastManager } from "@/components/ui/toast";
import type { Manifest } from "@/lib/addon-protocol";
import { addonsQuery } from "@/lib/addons";
import { t } from "@/lib/i18n";
import { currentProfileQuery } from "@/lib/profile";
import { thisDevice } from "@/lib/platform";
import type { Addon, Profile } from "@bindings/store";

// Reached from the profile menu and Settings.
export const Route = createFileRoute("/addons")({
  component: Addons,
});

// The addon manager (#38): the profile's installed addons, in the order
// catalogs and streams are asked in. For a Nuvio profile it is the same list
// Nuvio shows on the phone and TV, kept in sync by Go (#32); for the Guest it
// stays on this computer. An addon whose manifest doesn't load keeps its
// place and says why.
function Addons() {
  const profile = useQuery(currentProfileQuery).data;
  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-page pt-8 pb-16">
      {profile ? (
        <Manager profile={profile} />
      ) : (
        <>
          <h1 className="font-display text-[clamp(2.75rem,1.9rem+2.6vw,4.5rem)] leading-[0.95] tracking-[-0.01em]">
            {t("Addons")}
          </h1>
          <Skeleton className="h-40 rounded-2xl" />
        </>
      )}
    </div>
  );
}

function syncNote(profile: Profile): string {
  if (profile.nuvioIndex === undefined || profile.nuvioIndex === null) {
    return t("On {device} only.", { device: thisDevice() });
  }
  return profile.usesPrimaryAddons
    ? t("Shared with your first Nuvio profile, and the same on every device.")
    : t("The same on every device signed in to Nuvio.");
}

function Manager({ profile }: { profile: Profile }) {
  const addons = useQuery(addonsQuery(profile.id));
  const edits = useAddonEdits(profile);
  const { run, dialog } = edits;
  const [installing, setInstalling] = useState(false);
  const installButton = useRef<HTMLButtonElement>(null);
  const [configuring, setConfiguring] = useState<{ addon: Addon; manifest?: Manifest }>();
  const [announcement, setAnnouncement] = useState("");
  const list = addons.data ?? [];

  const move = (addon: Addon, to: number) => {
    setAnnouncement(
      t("{name} moved to position {position} of {total}.", {
        name: label(addon),
        position: to + 1,
        total: list.length,
      }),
    );
    void run({ kind: "move", url: addon.url, to });
  };

  const remove = (addon: Addon, at: number) => {
    void run({ kind: "remove", url: addon.url }).then((removed) => {
      if (!removed) return;
      toastManager.add({
        type: "success",
        title: t("Removed {name}", { name: label(addon) }),
        actionProps: {
          children: t("Undo"),
          onClick: () => void run({ kind: "insert", addon, at }),
        },
      });
    });
  };

  const install = (addon: Addon) => {
    setInstalling(false);
    edits.install(addon);
  };

  const reconfigure = (url: string, addon: Addon) => {
    setConfiguring(undefined);
    void run({ kind: "reconfigure", url, addon }).then(
      (done) =>
        done &&
        toastManager.add({ type: "success", title: t("Saved {name}", { name: label(addon) }) }),
    );
  };

  // Dragging: which addon, and where it would land.
  const [dragged, setDragged] = useState<number>();
  const [over, setOver] = useState<{ index: number; edge: DropEdge }>();
  const drop = () => {
    if (dragged === undefined || over === undefined) return;
    const addon = list[dragged];
    // The index after the dragged addon leaves its place.
    let to = over.edge === "before" ? over.index : over.index + 1;
    if (dragged < to) to -= 1;
    if (addon && to !== dragged) move(addon, to);
    setDragged(undefined);
    setOver(undefined);
  };

  return (
    <>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="flex flex-col gap-3">
          <h1 className="font-display text-[clamp(2.75rem,1.9rem+2.6vw,4.5rem)] leading-[0.95] tracking-[-0.01em]">
            {t("Addons")}
          </h1>
          <p className="text-body text-muted-foreground">{syncNote(profile)}</p>
        </div>
        <Button
          ref={installButton}
          size="lg"
          onClick={() => setInstalling(true)}
          disabled={addons.isPending}
        >
          <Plus aria-hidden />
          {t("Install addon")}
        </Button>
      </header>

      {addons.isPending ? (
        <Skeleton className="h-40 rounded-2xl" />
      ) : addons.isError ? (
        <p className="text-body text-destructive-foreground">
          {t("The addons could not be read.")}
        </p>
      ) : list.length === 0 ? (
        <p className="text-body text-muted-foreground">{t("No addons installed.")}</p>
      ) : (
        <section className="flex flex-col gap-3">
          <p id="addon-reorder-help" className="text-body text-muted-foreground">
            {t(
              "Catalogs and streams come from addons in this order. Drag to reorder, or use the arrow keys on an addon’s handle.",
            )}
          </p>
          {/* Dropping is the pointer's way; the handles' arrow keys do the same. */}
          {/* oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
          <ul
            aria-label={t("Installed addons")}
            className="flex flex-col divide-y divide-border rounded-2xl bg-card hairline"
            onDragLeave={(event) => {
              const to = event.relatedTarget;
              if (!(to instanceof Node && event.currentTarget.contains(to))) {
                setOver(undefined);
              }
            }}
          >
            {list.map((addon, index) => (
              <AddonRow
                key={addon.url}
                addon={addon}
                index={index}
                count={list.length}
                dragging={dragged === index}
                dropEdge={
                  dragged !== undefined && over?.index === index && dragged !== index
                    ? over.edge
                    : undefined
                }
                onDragStart={() => setDragged(index)}
                onDragOver={(edge) => setOver({ index, edge })}
                onDrop={drop}
                onDragEnd={() => {
                  setDragged(undefined);
                  setOver(undefined);
                }}
                actions={{
                  move: (to) => move(addon, to),
                  enable: (enabled) => void run({ kind: "enable", url: addon.url, enabled }),
                  configure: (manifest) =>
                    setConfiguring(manifest ? { addon, manifest } : { addon }),
                  remove: () => remove(addon, index),
                }}
              />
            ))}
          </ul>
        </section>
      )}
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <InstallDialog
        open={installing}
        onOpenChange={setInstalling}
        installed={list}
        onInstall={install}
        returnFocusTo={installButton}
      />
      <ConfigureDialog
        addon={configuring?.addon}
        manifest={configuring?.manifest}
        installed={list}
        onOpenChange={(open) => !open && setConfiguring(undefined)}
        onSave={(addon) => configuring && reconfigure(configuring.addon.url, addon)}
      />
      {dialog}
    </>
  );
}
