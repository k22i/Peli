import { useRef, type RefObject } from "react";

import type { PictureAndSound } from "@/components/player/use-picture-and-sound";
import type { PlayerSheets } from "@/components/player/use-player-sheets";
import type { TouchGestures } from "@/components/player/use-touch-gestures";
import { panBy, type Framing } from "@/lib/framing";
import { cn } from "@/lib/utils";

// The video itself: a click pauses, a double click goes fullscreen (or, from
// the mini player, back to the app window). Touches go to the gestures, a
// drag while zoomed moves the picture.
export function VideoSurface({
  ref: surface,
  layout: { touch, touchLayout, mini },
  ready,
  shown,
  sheets: {
    panel,
    setPanel,
    pictureOpen,
    setPictureOpen,
    episodesOpen,
    setEpisodesOpen,
    episodeAbortRef,
    toggleFullscreen,
    toggleMini,
  },
  picture: { framing, framer, changeFraming },
  gestures: { gesturesOn, pointer, gestureRef, lockedNow, setLockPill },
  tapPicture,
  togglePause,
}: {
  ref: RefObject<HTMLButtonElement | null>;
  layout: { touch: boolean; touchLayout: boolean; mini: boolean };
  ready: boolean;
  shown: boolean;
  sheets: PlayerSheets;
  picture: PictureAndSound;
  gestures: TouchGestures;
  tapPicture: (x: number, box: DOMRect) => void;
  togglePause: () => void;
}) {
  // The last pointer down on the picture: "mouse" for an iPad's trackpad.
  const surfacePointer = useRef("");
  // A drag on the video while zoomed moves the picture: by its own width
  // and height (mpv's pan), so the share of the window it was dragged
  // divided by the zoom. Let go, it's kept; a drag isn't a click.
  const panDrag = useRef<{ x: number; y: number; start: Framing; last?: Framing }>(undefined);
  const dragged = useRef(false);

  return (
    <button
      ref={surface}
      type="button"
      tabIndex={-1}
      aria-hidden
      className={cn(
        "absolute inset-0 outline-none",
        touchLayout && "touch-none",
        !shown ? "cursor-none" : framing.zoom !== 0 && ready ? "cursor-grab" : "cursor-default",
      )}
      onPointerDown={(event) => {
        surfacePointer.current = event.pointerType;
        if (touchLayout) {
          // A trackpad or mouse on an iPad (#138) clicks as on the
          // desktop: no swipes, and a click pauses (onClick).
          if (gesturesOn && event.pointerType !== "mouse") pointer("down", event);
          return;
        }
        if (!ready || mini || framing.zoom === 0 || event.button !== 0) return;
        panDrag.current = { x: event.clientX, y: event.clientY, start: framing };
        dragged.current = false;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (touchLayout) {
          if (gesturesOn && event.pointerType !== "mouse") pointer("move", event);
          return;
        }
        const drag = panDrag.current;
        if (!drag) return;
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        if (!dragged.current && Math.hypot(dx, dy) < 4) return;
        dragged.current = true;
        const box = event.currentTarget.getBoundingClientRect();
        const scale = 2 ** drag.start.zoom;
        drag.last = panBy(drag.start, dx / (box.width * scale), dy / (box.height * scale));
        framer(drag.last);
      }}
      onPointerUp={(event) => {
        if (touchLayout) {
          if (gesturesOn && event.pointerType !== "mouse") pointer("up", event);
          return;
        }
        const drag = panDrag.current;
        panDrag.current = undefined;
        if (drag?.last) changeFraming(drag.last);
      }}
      onPointerCancel={(event) => {
        if (touchLayout) {
          if (gesturesOn && event.pointerType !== "mouse") pointer("cancel", event);
          return;
        }
        panDrag.current = undefined;
      }}
      onClick={(event) => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        if (touchLayout && lockedNow) {
          setLockPill(true);
          return;
        }
        if (touchLayout && gestureRef.current.notTap) {
          gestureRef.current.notTap = false;
          return;
        }
        if (panel || pictureOpen || episodesOpen) {
          setPanel(undefined);
          setPictureOpen(false);
          setEpisodesOpen(false);
          episodeAbortRef.current?.abort();
        } else if (touch && surfacePointer.current !== "mouse") {
          tapPicture(event.clientX, event.currentTarget.getBoundingClientRect());
        } else togglePause();
      }}
      onDoubleClick={touch ? undefined : mini ? toggleMini : toggleFullscreen}
    />
  );
}
