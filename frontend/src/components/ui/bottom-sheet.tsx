import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";

import {
  idleDrag,
  sheetDrag,
  springEasing,
  type SheetDrag,
  type SheetDragAction,
} from "@/lib/sheet-drag";
import { markSheetOpen } from "@/lib/sheets";
import { cn } from "@/lib/utils";

// The spring a let-go sheet returns to rest with (no animation library, #110).
const spring = `transform 0.5s ${springEasing()}`;
const reducedMotion = () =>
  typeof matchMedia === "function" && matchMedia("(prefers-reduced-motion: reduce)").matches;

// A sheet from the bottom edge on the compact iOS shell (#134), for menus and
// pickers in place of popovers: the pop material, 28 pt top corners and a
// grabber, full width with the safe areas padded, at most 70 % of the screen
// tall (the rows scroll beyond that). It closes on a drag down past a
// quarter of its height or a flick, a tap on the dimmed backdrop, or Escape;
// otherwise a drag springs back. With Reduce Motion it fades instead of
// sliding. A Base UI dialog underneath: role="dialog", modal, focus moved
// in and handed back (`finalFocus`, the trigger by default).
export function BottomSheet({
  open,
  onOpenChange,
  label,
  labelledBy,
  header,
  initialFocus,
  finalFocus,
  children,
  className,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  // The sheet's accessible name: `label`, or the id of an element naming it.
  label?: string | undefined;
  labelledBy?: string | undefined;
  // Above the rows, under the grabber; dragging it moves the sheet too.
  header?: ReactNode;
  initialFocus?: DialogPrimitive.Popup.Props["initialFocus"];
  finalFocus?: DialogPrimitive.Popup.Props["finalFocus"];
  children: ReactNode;
  className?: string;
}) {
  const dragRef = useRef<SheetDrag>(idleDrag);
  const [phase, setPhase] = useState<SheetDrag["phase"]>("idle");
  const popupRef = useRef<HTMLDivElement>(null);
  const backdropRef = useRef<HTMLDivElement>(null);
  const rafRef = useRef<number | null>(null);
  const pendingMoveRef = useRef<{ y: number; t: number } | null>(null);
  // The last drag's end, so the click that follows it doesn't choose a row.
  const draggedAt = useRef(0);

  const applyDragStyles = useCallback((state: SheetDrag) => {
    const popup = popupRef.current;
    const backdrop = backdropRef.current;
    if (state.phase === "dragging" || state.phase === "settling") {
      if (popup) {
        popup.style.transform = `translateY(${state.offset}px)`;
        popup.style.transition = state.phase === "dragging" || reducedMotion() ? "none" : spring;
      }
      if (backdrop) {
        const fade = Math.min(1, Math.max(0, 1 - state.offset / (state.height || 400)));
        backdrop.style.opacity = String(fade);
      }
    } else if (state.phase === "closing") {
      if (popup) {
        popup.style.transform = `translateY(${state.offset}px)`;
        popup.style.transition = "";
      }
      if (backdrop) backdrop.style.opacity = "";
    } else {
      if (popup) {
        popup.style.transform = "";
        popup.style.transition = "";
      }
      if (backdrop) backdrop.style.opacity = "";
    }
  }, []);

  const flushMove = useCallback(() => {
    rafRef.current = null;
    const pending = pendingMoveRef.current;
    if (!pending) return;
    pendingMoveRef.current = null;
    const next = sheetDrag(dragRef.current, { type: "move", y: pending.y, t: pending.t });
    dragRef.current = next;
    applyDragStyles(next);
  }, [applyDragStyles]);

  const scheduleMove = useCallback(
    (y: number, t: number) => {
      pendingMoveRef.current = { y, t };
      if (rafRef.current === null) rafRef.current = requestAnimationFrame(flushMove);
    },
    [flushMove],
  );

  const dispatchDrag = useCallback(
    (action: SheetDragAction) => {
      if (action.type === "end" || action.type === "cancel") {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        if (action.type === "end") flushMove();
        else pendingMoveRef.current = null;
      } else if (action.type === "reset" || action.type === "settled") {
        if (rafRef.current !== null) {
          cancelAnimationFrame(rafRef.current);
          rafRef.current = null;
        }
        pendingMoveRef.current = null;
      }
      const prevPhase = dragRef.current.phase;
      const next = sheetDrag(dragRef.current, action);
      dragRef.current = next;
      applyDragStyles(next);
      if (next.phase !== prevPhase) setPhase(next.phase);
    },
    [applyDragStyles, flushMove],
  );

  useEffect(
    () => () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
    },
    [],
  );

  // The tab bar (#129) hides while a sheet is open: lib/sheets holds a
  // hideTabBar() request.
  useEffect(() => (open ? markSheetOpen() : undefined), [open]);
  // A fresh sheet starts at rest.
  useEffect(() => {
    if (open) dispatchDrag({ type: "reset" });
  }, [open, dispatchDrag]);
  const change = useRef(onOpenChange);
  useEffect(() => {
    change.current = onOpenChange;
  });
  useEffect(() => {
    if (phase === "closing") change.current(false);
    if (phase === "settling") {
      const timer = setTimeout(() => dispatchDrag({ type: "settled" }), 500);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [phase, dispatchDrag]);

  const end = useCallback(() => {
    draggedAt.current = Date.now();
    dispatchDrag({ type: "end" });
  }, [dispatchDrag]);

  // A pull down from the rows, once they're scrolled to the top. Touch
  // events, not pointer events: WebKit cancels the pointer as soon as the
  // list starts to scroll, and only a non-passive touchmove can stop that.
  const rows = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element) return () => {};
      let armed: number | undefined;
      let dragging = false;
      const start = (event: TouchEvent) => {
        dragging = false;
        armed = element.scrollTop <= 0 ? event.touches[0]?.clientY : undefined;
      };
      const move = (event: TouchEvent) => {
        const touch = event.touches[0];
        if (armed === undefined || !touch) return;
        const dy = touch.clientY - armed;
        if (!dragging) {
          if (dy < 0 || element.scrollTop > 0) {
            armed = undefined;
            return;
          }
          if (dy < 6) return;
          dragging = true;
          dispatchDrag({
            type: "start",
            y: armed,
            t: event.timeStamp,
            height: sheetHeight(element),
          });
        }
        event.preventDefault();
        scheduleMove(touch.clientY, event.timeStamp);
      };
      const stop = () => {
        if (dragging) end();
        dragging = false;
        armed = undefined;
      };
      element.addEventListener("touchstart", start, { passive: true });
      element.addEventListener("touchmove", move, { passive: false });
      element.addEventListener("touchend", stop);
      element.addEventListener("touchcancel", stop);
      return () => {
        element.removeEventListener("touchstart", start);
        element.removeEventListener("touchmove", move);
        element.removeEventListener("touchend", stop);
        element.removeEventListener("touchcancel", stop);
      };
    },
    [dispatchDrag, end, scheduleMove],
  );

  const dragging = phase === "dragging";

  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          ref={backdropRef}
          data-slot="bottom-sheet-backdrop"
          className="fixed inset-0 z-50 bg-black/40 transition-opacity duration-300 data-ending-style:opacity-0 data-starting-style:opacity-0"
        />
        <DialogPrimitive.Popup
          ref={popupRef}
          aria-modal="true"
          aria-label={label}
          aria-labelledby={labelledBy}
          initialFocus={initialFocus}
          finalFocus={finalFocus}
          data-slot="bottom-sheet"
          data-dragging={dragging || undefined}
          onClickCapture={(event) => {
            // A drag that ended on a row isn't a tap on it.
            if (Date.now() - draggedAt.current < 350) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          className={cn(
            "material-pop fixed inset-x-0 bottom-0 z-50 flex max-h-[70dvh] flex-col rounded-t-[28px] rounded-b-none border-x-0 border-b-0 text-foreground outline-none",
            "ps-[env(safe-area-inset-left)] pe-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)]",
            "transition-[translate,opacity] duration-[420ms] ease-[cubic-bezier(0.32,0.72,0,1)]",
            "data-ending-style:translate-y-full data-starting-style:translate-y-full",
            "motion-reduce:duration-200 motion-reduce:data-ending-style:translate-y-0 motion-reduce:data-ending-style:opacity-0 motion-reduce:data-starting-style:translate-y-0 motion-reduce:data-starting-style:opacity-0",
            className,
          )}
        >
          <div
            data-slot="bottom-sheet-handle"
            className="shrink-0 touch-none select-none"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              event.currentTarget.setPointerCapture?.(event.pointerId);
              dispatchDrag({
                type: "start",
                y: event.clientY,
                t: event.timeStamp,
                height: sheetHeight(event.currentTarget),
              });
            }}
            onPointerMove={(event) => {
              if (dragRef.current.phase !== "dragging") return;
              scheduleMove(event.clientY, event.timeStamp);
            }}
            onPointerUp={() => {
              if (dragRef.current.phase === "dragging") end();
            }}
            onPointerCancel={() => dispatchDrag({ type: "cancel" })}
          >
            <div className="flex justify-center pt-[7px] pb-2">
              <span aria-hidden className="h-[5px] w-9 rounded-full bg-foreground/25" />
            </div>
            {header}
          </div>
          <div
            ref={rows}
            data-slot="bottom-sheet-rows"
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pt-1 pb-4"
          >
            {children}
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// The height of the sheet an element is in.
function sheetHeight(element: HTMLElement): number {
  return element.closest<HTMLElement>('[data-slot="bottom-sheet"]')?.offsetHeight ?? 0;
}

// The title line some sheets show under the grabber (a Select's name).
export function BottomSheetTitle({ id, children }: { id?: string; children: ReactNode }) {
  return (
    <h2 id={id} className="px-5 pb-2 text-center text-[17px] font-[620] tracking-[-0.01em]">
      {children}
    </h2>
  );
}
