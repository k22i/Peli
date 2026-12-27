import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "@/components/ui/dialog";
import { viaProxy } from "@/lib/artwork-url";
import { locale, t } from "@/lib/i18n";
import { clockLabel, type Channel, type Programme } from "@/lib/livetv";

// What a click on a guide block opens (W6), unless it simply plays: the
// programme's times, its episode, what it's about, its categories and its
// still, and on a channel with catch-up the ways to watch it.
export function GuideDetails({
  programme,
  channel,
  onClose,
  onWatchLive,
  onReplay,
}: {
  // undefined: closed.
  programme: Programme | undefined;
  channel: Channel | undefined;
  onClose: () => void;
  // Given when the programme is on now.
  onWatchLive?: (() => void) | undefined;
  // Given when the channel can still play it from its start.
  onReplay?: (() => void) | undefined;
}) {
  return (
    <Dialog
      open={programme !== undefined}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogPopup sheet className="sm:max-w-md">
        {programme && channel ? (
          <Details
            programme={programme}
            channel={channel}
            onWatchLive={onWatchLive}
            onReplay={onReplay}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}

function Details({
  programme,
  channel,
  onWatchLive,
  onReplay,
}: {
  programme: Programme;
  channel: Channel;
  onWatchLive: (() => void) | undefined;
  onReplay: (() => void) | undefined;
}) {
  // The day it airs, as the reader's locale writes it: "Tue".
  const weekday = new Intl.DateTimeFormat(locale(), { weekday: "short" }).format(programme.start);
  const line = [programme.episode, programme.subTitle].filter(Boolean).join(" · ");
  // Go's list fields reach the frontend as nullable.
  const categories = programme.categories ?? [];
  return (
    <>
      <DialogHeader>
        <DialogTitle>{programme.title}</DialogTitle>
        <DialogDescription>
          {channel.name} · {weekday} {clockLabel(programme.start)}–{clockLabel(programme.stop)}
        </DialogDescription>
      </DialogHeader>
      <DialogPanel className="space-y-3 text-sm">
        {line ? <p className="font-medium">{line}</p> : null}
        {programme.description ? (
          <p className="text-muted-foreground">{programme.description}</p>
        ) : null}
        {categories.length > 0 ? (
          <div className="flex flex-wrap gap-1.5">
            {categories.map((category) => (
              <Badge key={category} variant="outline" size="sm">
                {category}
              </Badge>
            ))}
          </div>
        ) : null}
        {programme.icon ? (
          <img
            decoding="async"
            loading="lazy"
            alt=""
            src={viaProxy(programme.icon)}
            className="max-h-40 rounded-lg"
          />
        ) : null}
      </DialogPanel>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{t("Close")}</DialogClose>
        {onReplay ? (
          <Button variant={onWatchLive ? "outline" : "default"} onClick={onReplay}>
            {onWatchLive ? t("Watch from the start") : t("Watch")}
          </Button>
        ) : null}
        {onWatchLive ? <Button onClick={onWatchLive}>{t("Watch live")}</Button> : null}
      </DialogFooter>
    </>
  );
}
