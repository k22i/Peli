import { Slider } from "@base-ui/react/slider";
import { Volume1, Volume2, VolumeX, type LucideIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { Button } from "@/components/ui/button";
import { t } from "@/lib/i18n";
import { cn } from "@/lib/utils";

// The buttons of the desktop dock, the mini player and the iPad's bottom row.

export function VolumeControl({
  muted,
  volume,
  volumeMax,
  mini,
  wide: volumeSlider = false,
  onToggleMute: toggleMute,
  onChange: changeVolume,
}: {
  muted: boolean;
  volume: number;
  volumeMax: number;
  mini: boolean;
  // Always open, as the iPad's bottom row keeps it.
  wide?: boolean;
  onToggleMute: () => void;
  onChange: (to: number) => void;
}) {
  const VolumeIcon = muted || volume === 0 ? VolumeX : volume < 50 ? Volume1 : Volume2;
  return (
    <div className="group/volume flex items-center">
      <ControlButton
        label={muted ? t("Unmute") : t("Mute")}
        icon={VolumeIcon}
        onClick={toggleMute}
        aria-keyshortcuts="M"
      />
      <Slider.Root
        value={muted ? 0 : volume}
        min={0}
        max={volumeMax}
        onValueChange={changeVolume}
        // Always there in the bar; the mini player has no room, so it opens
        // on hover or focus as before.
        className={cn(
          // The iPad's bottom row (#138): always open, as on the desktop bar.
          volumeSlider && !mini && "w-28",
          mini &&
            "w-0 overflow-hidden opacity-0 transition-[width,opacity] duration-200 group-focus-within/volume:w-24 group-focus-within/volume:opacity-100 group-hover/volume:w-24 group-hover/volume:opacity-100",
          !mini &&
            !volumeSlider &&
            "w-0 overflow-hidden opacity-0 transition-[width,opacity] duration-300 ease-out-soft group-focus-within/volume:w-24 group-focus-within/volume:opacity-100 group-hover/volume:w-24 group-hover/volume:opacity-100",
        )}
      >
        <Slider.Control className="flex h-8 cursor-pointer touch-none items-center px-2 select-none">
          <Slider.Track className="relative h-1 w-full rounded-full bg-white/25">
            <Slider.Indicator className="rounded-full bg-white" />
            <Slider.Thumb
              aria-label={t("Volume")}
              className="size-3 rounded-full bg-white shadow-md outline-none has-focus-visible:ring-2 has-focus-visible:ring-white/60"
            />
          </Slider.Track>
        </Slider.Control>
      </Slider.Root>
    </div>
  );
}

// A dock button that opens the panel at its tab: lit while the panel is
// open there, with a sun dot while subtitles are on.
export function PanelButton({
  label,
  icon: Icon,
  active,
  on = false,
  onClick,
  shortcut,
}: {
  label: string;
  icon: LucideIcon;
  active: boolean;
  on?: boolean;
  onClick: () => void;
  shortcut?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-expanded={active}
      aria-keyshortcuts={shortcut}
      onClick={onClick}
      className={cn(
        "relative grid size-10 place-items-center rounded-full outline-none transition-[background-color,color,scale] focus-visible:ring-2 focus-visible:ring-white/70 motion-safe:active:scale-90 [&_svg]:size-5",
        active ? "bg-white text-black" : "text-white/90 hover:bg-white/12 hover:text-white",
      )}
    >
      <Icon />
      {on && !active && (
        <span
          aria-hidden
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[#ffb547]"
        />
      )}
    </button>
  );
}

// A round button for the controls. In the bar it's bare (the bar is the
// material-pop); `material-pop` makes it a media-glass circle of its own, over the video
// (Back). `large` is the Play button. The material-pop ones keep their tint on hover
// (the ghost variant's hover colour would replace it) and lighten the
// highlight instead.
export function ControlButton({
  label,
  icon: Icon,
  fill,
  badge,
  raised,
  large,
  className,
  ...props
}: {
  label: string;
  icon: LucideIcon;
  fill?: boolean;
  badge?: ReactNode;
  raised?: boolean;
  large?: boolean;
} & Omit<ComponentProps<typeof Button>, "children">) {
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label={label}
      className={cn(
        "relative rounded-full text-white/90 hover:bg-white/12 hover:text-white data-popup-open:bg-white/15",
        raised && "size-10 material-media hover:bg-[rgb(60_56_52/0.55)]",
        large && "size-14 bg-white text-black hover:bg-white/90 hover:text-black",
        className,
      )}
      {...props}
    >
      <Icon className={cn(large ? "size-6" : "size-5", fill && "fill-current")} />
      {badge !== undefined && (
        <span aria-hidden className="absolute text-[0.5rem] font-semibold">
          {badge}
        </span>
      )}
    </Button>
  );
}
