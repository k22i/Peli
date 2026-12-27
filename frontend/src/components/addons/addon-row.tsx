import { useQuery } from "@tanstack/react-query";
import { viaProxy } from "@/lib/artwork-url";
import {
  ArrowDown,
  ArrowDownToLine,
  ArrowUp,
  ArrowUpToLine,
  CircleAlert,
  Ellipsis,
  GripVertical,
  Settings2,
  Trash2,
} from "lucide-react";
import { useState, type DragEvent } from "react";

import type { Addon } from "@bindings/store";
import { configurable, ManifestFacts } from "@/components/addons/addon-dialogs";
import { StreamBadge } from "@/components/streams/stream-badge";
import { isBuiltinAddon } from "@/lib/addon-protocol";
import { Button } from "@/components/ui/button";
import {
  ResponsiveMenu,
  ResponsiveMenuItem,
  ResponsiveMenuSeparator,
} from "@/components/ui/responsive-menu";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { type Manifest, manifestQuery } from "@/lib/addon-protocol";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

// One installed addon in the manager (#38): its name, version, what it
// offers, and why its manifest didn't load. Reordered by dragging the grip,
// or with the arrow keys on it; the menu does the same and more.

// Where a dragged addon would land, relative to this row.
export type DropEdge = "before" | "after";

export type AddonRowActions = {
  move: (to: number) => void;
  enable: (enabled: boolean) => void;
  configure: (manifest: Manifest | undefined) => void;
  remove: () => void;
};

export function AddonRow({
  addon,
  index,
  count,
  actions,
  dropEdge,
  dragging,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}: {
  addon: Addon;
  index: number;
  count: number;
  actions: AddonRowActions;
  dropEdge: DropEdge | undefined;
  dragging: boolean;
  onDragStart: () => void;
  onDragOver: (edge: DropEdge) => void;
  onDrop: () => void;
  onDragEnd: () => void;
}) {
  const manifest = useQuery(manifestQuery(addon.url));
  const name = addon.name || manifest.data?.name || host(addon.url);
  // Only the grip starts a drag, so text and controls work as usual.
  const [armed, setArmed] = useState(false);
  const [logoFailed, setLogoFailed] = useState(false);

  const keyMove = (key: string) => {
    if (key === "ArrowUp") return index - 1;
    if (key === "ArrowDown") return index + 1;
    if (key === "Home") return 0;
    if (key === "End") return count - 1;
    return undefined;
  };

  const dragOver = (event: DragEvent<HTMLLIElement>) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const box = event.currentTarget.getBoundingClientRect();
    onDragOver(event.clientY < box.top + box.height / 2 ? "before" : "after");
  };

  return (
    // A drop target for the pointer; the grip's arrow keys do the same.
    // oxlint-disable-next-line jsx-a11y/no-noninteractive-element-interactions
    <li
      aria-label={name}
      data-addon-url={addon.url}
      draggable={armed}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = "move";
        // Some engines start a drag only with data set.
        event.dataTransfer.setData("text/plain", name);
        onDragStart();
      }}
      onDragOver={dragOver}
      onDrop={(event) => {
        event.preventDefault();
        onDrop();
      }}
      onDragEnd={() => {
        setArmed(false);
        onDragEnd();
      }}
      className={cn(
        "relative flex items-start gap-4 bg-card px-4 py-4 first:rounded-t-2xl last:rounded-b-2xl",
        dragging && "opacity-50",
        dropEdge === "before" &&
          "before:absolute before:inset-x-4 before:-top-px before:h-0.5 before:rounded-full before:bg-sun",
        dropEdge === "after" &&
          "after:absolute after:inset-x-4 after:-bottom-px after:h-0.5 after:rounded-full after:bg-sun",
      )}
    >
      <button
        type="button"
        aria-label={t("Reorder {name}", { name })}
        aria-describedby="addon-reorder-help"
        className="mt-1 grid size-8 shrink-0 cursor-grab place-items-center rounded-lg text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
        onPointerDown={() => setArmed(true)}
        onPointerUp={() => setArmed(false)}
        onKeyDown={(event) => {
          const to = keyMove(event.key);
          if (to === undefined) return;
          event.preventDefault();
          if (to >= 0 && to < count && to !== index) actions.move(to);
        }}
      >
        <GripVertical aria-hidden className="size-4" />
      </button>

      {manifest.data?.logo && !logoFailed ? (
        <img
          decoding="async"
          src={viaProxy(manifest.data.logo)}
          alt=""
          className="size-11 shrink-0 rounded-[0.8rem] bg-muted object-contain hairline"
          onError={() => setLogoFailed(true)}
        />
      ) : (
        <span
          aria-hidden
          className="grid size-11 shrink-0 place-items-center rounded-[0.8rem] bg-muted font-display text-xl text-muted-foreground"
        >
          {name.charAt(0).toUpperCase()}
        </span>
      )}

      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[0.9375rem] font-[620]">{name}</span>
          {manifest.data && (
            <span className="shrink-0 tnum text-small text-muted-foreground">
              v{manifest.data.version}
            </span>
          )}
          {isBuiltinAddon(addon.url) && <StreamBadge>{t("Built in")}</StreamBadge>}
          {manifest.isPending && <Spinner className="size-3.5 self-center text-muted-foreground" />}
        </div>
        {manifest.data?.description && (
          <p className="line-clamp-2 text-body text-muted-foreground">
            {manifest.data.description}
          </p>
        )}
        {manifest.data && <ManifestFacts manifest={manifest.data} />}
        {/* The host only: the path can hold the user's settings and keys. */}
        {isBuiltinAddon(addon.url) ? (
          <span className="truncate text-small text-muted-foreground/80">
            {t("On this device only")}
          </span>
        ) : (
          <span className="truncate tnum text-small text-muted-foreground/80">
            {host(addon.url)}
          </span>
        )}
        {manifest.isError && (
          <p className="mt-1 flex items-start gap-1.5 text-body text-destructive-foreground">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span>
              {t("Couldn’t load its manifest.")} {manifest.error.message}{" "}
              {isBuiltinAddon(addon.url)
                ? t("It stays installed.")
                : t("It stays installed, here and on your other devices.")}
            </span>
          </p>
        )}
      </div>

      <Switch
        aria-label={t("Use {name}", { name })}
        className="mt-2.5"
        checked={addon.enabled}
        onCheckedChange={actions.enable}
      />
      <ResponsiveMenu
        label={name}
        align="end"
        popupClassName="w-48"
        trigger={{
          className: "mt-1",
          // The configure dialog returns focus here by data-addon-more.
          render: (
            <Button
              variant="ghost"
              size="icon-sm"
              data-addon-more
              aria-label={t("More for {name}", { name })}
            />
          ),
          children: <Ellipsis aria-hidden />,
        }}
      >
        {!isBuiltinAddon(addon.url) && (configurable(manifest.data) || manifest.isError) && (
          <>
            <ResponsiveMenuItem onClick={() => actions.configure(manifest.data)}>
              <Settings2 aria-hidden />
              {t("Configure…")}
            </ResponsiveMenuItem>
            <ResponsiveMenuSeparator />
          </>
        )}
        <ResponsiveMenuItem disabled={index === 0} onClick={() => actions.move(0)}>
          <ArrowUpToLine aria-hidden />
          {t("Move to top")}
        </ResponsiveMenuItem>
        <ResponsiveMenuItem disabled={index === 0} onClick={() => actions.move(index - 1)}>
          <ArrowUp aria-hidden />
          {t("Move up")}
        </ResponsiveMenuItem>
        <ResponsiveMenuItem disabled={index === count - 1} onClick={() => actions.move(index + 1)}>
          <ArrowDown aria-hidden />
          {t("Move down")}
        </ResponsiveMenuItem>
        <ResponsiveMenuItem disabled={index === count - 1} onClick={() => actions.move(count - 1)}>
          <ArrowDownToLine aria-hidden />
          {t("Move to bottom")}
        </ResponsiveMenuItem>
        <ResponsiveMenuSeparator />
        <ResponsiveMenuItem variant="destructive" onClick={actions.remove}>
          <Trash2 aria-hidden />
          {t("Remove")}
        </ResponsiveMenuItem>
      </ResponsiveMenu>
    </li>
  );
}

// The addon's host, for showing: "v3-cinemeta.strem.io".
export function host(url: string): string {
  try {
    return new URL(url.replace(/^stremio:\/\//, "https://")).host;
  } catch {
    return url;
  }
}
