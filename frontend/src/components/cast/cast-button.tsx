import { Popover as PopoverPrimitive } from "@base-ui/react/popover";
import { useMutation, useQueries, useQuery } from "@tanstack/react-query";
import { Airplay, Cast as CastIcon, Tv } from "lucide-react";
import { cloneElement, useEffect, useEffectEvent, useRef, useState } from "react";

import { GlassButton } from "@/components/player/touch-chrome";
import { BottomSheet, BottomSheetTitle } from "@/components/ui/bottom-sheet";
import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import {
  Cast,
  castDevicesQuery,
  castProblem,
  useCast,
  useCastActions,
  type Device,
  type Media,
  type Support,
} from "@/lib/cast";
import { errorCode } from "@/lib/error-code";
import { t } from "@/lib/i18n";
import { useParty } from "@/lib/party";
import { deviceName } from "@/lib/platform";
import { useCompactShell } from "@/lib/shell-mode";
import { cn } from "@/lib/utils";

// The player's way to a TV (ADR-0068): a popover on the desktop and the iPad,
// a bottom sheet on the iPhone, listing the Chromecasts found and AirPlay.

const label = t("Play on a TV");

export function CastButton({
  media,
  onStarted,
  onOpenChange,
  touch = false,
}: {
  // What to play, read when the list opens and again when a TV is picked, so
  // it starts where the film got to.
  media: () => Media | undefined;
  // The TV has it: the player stops its own playback.
  onStarted: () => void;
  // For the player to hold its controls and leave the keys alone.
  onOpenChange?: ((open: boolean) => void) | undefined;
  touch?: boolean | undefined;
}) {
  const compact = useCompactShell();
  const state = useCast();
  const { play, stop } = useCastActions();
  const inParty = Boolean(useParty()?.party);
  const [open, setOpen] = useState(false);
  const [opened, setOpened] = useState<{ count: number; media: Media | undefined }>({
    count: 0,
    media: undefined,
  });
  const change = (next: boolean) => {
    if (next) {
      setOpened(({ count }) => ({ count: count + 1, media: media() }));
      picking.reset();
    }
    setOpen(next);
    onOpenChange?.(next);
  };

  // Gone from the controls with the list up (the file failed): it is shut.
  const closed = useEffectEvent(() => onOpenChange?.(false));
  useEffect(() => () => closed(), []);

  // AirPlay's picker is the system's, and may be dismissed: the player only
  // stops once the TV has taken it.
  const awaitingAirPlay = useRef(false);
  const started = useEffectEvent(onStarted);
  useEffect(() => {
    if (!awaitingAirPlay.current) return;
    if (state.status === "error") awaitingAirPlay.current = false;
    if (state.device?.kind !== "airplay") return;
    if (!["loading", "playing", "buffering"].includes(state.status)) return;
    awaitingAirPlay.current = false;
    started();
  }, [state.status, state.device?.kind]);

  const picking = useMutation({
    mutationFn: ({ device, what }: { device: Device; what: Media }) => play(device.id, what),
    onSuccess: (_, { device }) => {
      change(false);
      if (device.kind !== "airplay") onStarted();
    },
    onError: () => {
      awaitingAirPlay.current = false;
    },
  });

  const casting = !["idle", "ended", "error"].includes(state.status);
  const reason = inParty
    ? t("You’re in a watch party, and a TV can’t stay in sync with it. Leave the party first.")
    : !opened.media
      ? t("There’s nothing to play on a TV yet.")
      : opened.media.torrent
        ? castProblem("torrent")
        : undefined;
  const looking = open && !casting && !reason;
  useEffect(() => {
    if (!looking) return undefined;
    Cast.Look(true).catch(() => {});
    return () => void Cast.Look(false).catch(() => {});
  }, [looking]);

  const found = useQuery({ ...castDevicesQuery, enabled: open });
  const devices = found.data?.devices ?? [];
  const kinds = [...new Set(devices.map((device) => device.kind))];
  const support = useQueries({
    queries: kinds.map((kind) => ({
      // No link in the key: the opening's number stands for the media.
      queryKey: ["cast", "supports", opened.count, kind],
      queryFn: () => Cast.Supports(kind, opened.media!),
      enabled: looking,
      gcTime: 0,
    })),
  });
  const supportOf = (kind: string): Support | undefined => support[kinds.indexOf(kind)]?.data;

  const pick = (device: Device) => {
    const what = media() ?? opened.media;
    if (!what) return;
    awaitingAirPlay.current = device.kind === "airplay";
    picking.mutate({ device, what });
  };

  const rows = devices.toSorted(
    (a, b) => Number(a.kind === "airplay") - Number(b.kind === "airplay"),
  );
  const panel = casting ? (
    <div className="flex items-center gap-3 p-2">
      <Tv aria-hidden className="size-5 shrink-0 text-sun-ink" />
      <p className="min-w-0 flex-1 truncate font-semibold">
        {state.device ? t("Playing on {tv}", { tv: state.device.name }) : t("Playing on a TV")}
      </p>
      <Button
        variant="secondary"
        onClick={() => {
          stop();
          change(false);
        }}
      >
        {t("Stop")}
      </Button>
    </div>
  ) : reason ? (
    <p className="p-2 text-small text-muted-foreground">{reason}</p>
  ) : (
    <div className="flex flex-col gap-1">
      {rows.length > 0 && (
        <ul aria-label={t("TVs")} className="flex flex-col">
          {rows.map((device) => {
            const can = supportOf(device.kind);
            const no = can?.ok === false;
            const detail = no
              ? castProblem(can.reason)
              : can?.sure === false
                ? t("May not play on this TV")
                : device.model;
            const Icon = device.kind === "airplay" ? Airplay : Tv;
            const busy = picking.isPending && picking.variables.device.id === device.id;
            return (
              <li key={device.id}>
                <button
                  type="button"
                  // Not `disabled`: the reason has to stay reachable by keyboard.
                  aria-disabled={no || picking.isPending || undefined}
                  onClick={() => {
                    if (!no && !picking.isPending) pick(device);
                  }}
                  className={cn(
                    "flex min-h-12 w-full items-center gap-3 rounded-xl px-2 py-1.5 text-start outline-none hover:bg-foreground/8 focus-visible:ring-2 focus-visible:ring-ring",
                    no && "opacity-50 hover:bg-transparent",
                  )}
                >
                  <Icon aria-hidden className="size-5 shrink-0" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{device.name || "AirPlay"}</span>
                    {detail && <span className="text-small text-muted-foreground">{detail}</span>}
                  </span>
                  {busy && <Spinner className="size-4" />}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {!devices.some((device) => device.kind === "chromecast") && (
        <div className="p-2 text-small text-muted-foreground">
          {(found.isPending || found.data?.looking) && (
            <p className="flex items-center gap-2 text-foreground">
              <Spinner className="size-4" /> {t("Looking for TVs…")}
            </p>
          )}
          <p>
            {!(found.isPending || found.data?.looking) && <>{t("No TVs found.")} </>}
            {t("Check that the TV is on and on the same Wi-Fi as this {device}.", {
              device: deviceName(),
            })}
          </p>
        </div>
      )}
      {picking.isError && (
        <p role="alert" className="p-2 text-small text-destructive">
          {castProblem(errorCode(picking.error))}
        </p>
      )}
    </div>
  );

  const name = casting && state.device ? t("Playing on {tv}", { tv: state.device.name }) : label;
  const trigger = touch ? (
    <GlassButton label={name} bare className={cn(casting && "bg-white/12")}>
      <CastIcon />
    </GlassButton>
  ) : (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label={name}
      className={cn(
        "rounded-full text-white/90 hover:bg-white/12 hover:text-white data-popup-open:bg-white/15",
        casting && "bg-white/12",
      )}
    >
      <CastIcon className="size-5" />
    </Button>
  );

  if (compact) {
    return (
      <>
        {cloneElement(trigger, {
          "aria-haspopup": "dialog",
          "aria-expanded": open,
          onClick: () => change(true),
        })}
        <BottomSheet open={open} onOpenChange={change} label={label}>
          <BottomSheetTitle>{label}</BottomSheetTitle>
          {panel}
        </BottomSheet>
      </>
    );
  }
  return (
    <PopoverPrimitive.Root open={open} onOpenChange={change}>
      <PopoverPrimitive.Trigger render={trigger} />
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Positioner side="bottom" align="end" sideOffset={8} className="z-50">
          <PopoverPrimitive.Popup
            aria-label={label}
            // Keys here are the list's, not the player's.
            onKeyDown={(event) => {
              if (event.key !== "Escape") event.stopPropagation();
            }}
            className="dark material-pop w-80 max-w-[calc(100vw-2rem)] origin-(--transform-origin) rounded-2xl p-2 text-popover-foreground shadow-pop outline-none transition-[scale,opacity] duration-150 data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0 motion-reduce:transition-opacity"
          >
            <h2 className="px-2 pt-1 pb-2 text-small font-semibold text-muted-foreground">
              {label}
            </h2>
            {panel}
          </PopoverPrimitive.Popup>
        </PopoverPrimitive.Positioner>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
