import { X } from "lucide-react";
import { Fragment } from "react";

import { Button } from "@/components/ui/button";
import { Kbd, KbdGroup } from "@/components/ui/kbd";
import { t } from "@/lib/i18n";
import { isIOS } from "@/lib/platform";

// The player's keys (#67), as the help overlay lists them; use-player-keys.ts
// handles them. Space, F, M, Z and X are mpv's, K, C and I YouTube's.
// `desktop` marks the keys the iOS player leaves alone (iosKeysOff in
// use-player-keys.ts, #138): the overlay doesn't list them on an iPad.
export const playerShortcuts: {
  group: string;
  items: { keys: string[]; action: string; desktop?: true }[];
}[] = [
  {
    group: t("Playback"),
    items: [
      { keys: ["Space", "K"], action: t("Play or pause") },
      { keys: ["←", "→"], action: t("Back or forward 10 seconds") },
      { keys: ["↑", "↓"], action: t("Volume up or down") },
      { keys: ["[", "]"], action: t("Slower or faster") },
      { keys: ["Backspace"], action: t("Normal speed") },
      { keys: [",", "."], action: t("A frame back or forward, paused"), desktop: true },
      { keys: ["Page Up", "Page Down"], action: t("Previous or next chapter") },
      { keys: ["L"], action: t("Set A, set B, then clear an A–B loop") },
      { keys: ["Shift S"], action: t("Screenshot, with the subtitles showing") },
      { keys: ["Shift I"], action: t("Playback stats") },
      { keys: ["M"], action: t("Mute or unmute") },
      { keys: ["F"], action: t("Full screen"), desktop: true },
      { keys: ["I"], action: t("Mini player"), desktop: true },
      { keys: ["E"], action: t("Choose an episode") },
      { keys: ["S"], action: t("Choose another stream") },
      { keys: ["W"], action: t("Watch party (opens beside the video when Keep open is on)") },
      { keys: ["P"], action: t("Picture and sound"), desktop: true },
      { keys: ["Shift F"], action: t("Fit, fill, stretch or original size"), desktop: true },
      { keys: ["Shift A"], action: t("Next aspect ratio"), desktop: true },
      { keys: ["=", "−"], action: t("Zoom in or out"), desktop: true },
      { keys: ["0"], action: t("Zoom back to 1×"), desktop: true },
      { keys: ["⌥ ←→↑↓"], action: t("Move the zoomed picture"), desktop: true },
      { keys: ["Esc"], action: t("Leave the mini player or full screen, then the player") },
    ],
  },
  {
    group: t("Audio and subtitles"),
    items: [
      { keys: ["A"], action: t("Next audio track") },
      { keys: ["B"], action: t("Dialogue boost on or off"), desktop: true },
      { keys: ["C"], action: t("Next subtitles, then off") },
      { keys: ["Shift C"], action: t("Next second-line subtitles, then off") },
      { keys: ["Z", "X"], action: t("Subtitles 0.1 s earlier or later") },
      { keys: ["R", "Shift R"], action: t("Move subtitles up or down") },
      { keys: ["G", "Shift G"], action: t("Make subtitles smaller or larger") },
    ],
  },
  {
    // While the Streams panel (S) is open; the stream picker's keys too.
    group: t("In the Streams panel"),
    items: [
      { keys: ["P"], action: t("Play the top pick") },
      { keys: ["↑", "↓"], action: t("Move through the streams") },
      { keys: ["I"], action: t("Show a stream’s file name") },
      { keys: ["1–9"], action: t("Jump to the top pick or a quality group") },
    ],
  },
  {
    group: t("Help"),
    items: [{ keys: ["?"], action: t("Show or hide these shortcuts") }],
  },
];

// The shortcuts over the video, on strong media material-pop like the rest of the
// player's chrome (#121); text is plain white so it reads over a white frame.
// It doesn't take focus or the keys: they keep working while it shows.
export function ShortcutsOverlay({ onClose }: { onClose: () => void }) {
  const ios = isIOS();
  const groups = playerShortcuts
    .map(({ group, items }) => ({ group, items: items.filter((item) => !(ios && item.desktop)) }))
    .filter(({ items }) => items.length > 0);
  return (
    <section
      aria-label={t("Keyboard shortcuts")}
      className="dark absolute top-1/2 left-1/2 w-[min(28rem,calc(100%-2rem))] -translate-1/2 rounded-3xl max-h-[calc(100%-2rem)] overflow-y-auto p-5 text-foreground material-media"
    >
      <div className="mb-3 flex items-center justify-between">
        <h2 className="text-base font-semibold">{t("Keyboard shortcuts")}</h2>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t("Close")}
          className="rounded-full text-white hover:bg-white/15 hover:text-white"
          onClick={onClose}
        >
          <X />
        </Button>
      </div>
      <div className="flex flex-col gap-4">
        {groups.map(({ group, items }) => (
          <div key={group}>
            <h3 className="mb-1.5 type-eyebrow">{group}</h3>
            <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-1.5 text-sm">
              {items.map(({ keys, action }) => (
                <Fragment key={keys.join()}>
                  <dt>
                    <KbdGroup>
                      {keys.map((key) => (
                        <Kbd key={key} className="bg-black/30 text-white">
                          {key}
                        </Kbd>
                      ))}
                    </KbdGroup>
                  </dt>
                  <dd>{action}</dd>
                </Fragment>
              ))}
            </dl>
          </div>
        ))}
      </div>
    </section>
  );
}
