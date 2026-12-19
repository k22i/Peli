import { useSyncExternalStore } from "react";

import { isIOS } from "@/lib/platform";

// The shell has two shapes on iOS (ADR-0055): the top bar with the sections
// in it at regular width (an iPad full screen or in a wide split view), and
// a bottom tab bar at compact width (an iPhone upright, an iPad in a narrow
// split view or Slide Over). It follows the window, not the device, so a
// split-view resize switches it live. An iPhone on its side is wide but only
// ~390 pt tall: it takes the tab bar too, as UIKit's compact height does.
// Desktop never takes it: a narrow desktop window keeps the top bar.
export const compactQuery = "(max-width: 699.98px), (max-height: 499.98px)";

let compactList: MediaQueryList | null = null;
let compactListFn: typeof matchMedia | null = null;
const compactListeners = new Set<() => void>();
const notifyCompact = () => {
  for (const listener of compactListeners) listener();
};

function getCompactList(): MediaQueryList | null {
  if (typeof matchMedia !== "function") return null;
  if (!compactList || compactListFn !== matchMedia) {
    if (compactList && compactListeners.size > 0) {
      compactList.removeEventListener("change", notifyCompact);
    }
    compactList = matchMedia(compactQuery);
    compactListFn = matchMedia;
    if (compactListeners.size > 0) {
      compactList.addEventListener("change", notifyCompact);
    }
  }
  return compactList;
}

export function subscribeCompact(onChange: () => void) {
  if (!isIOS()) return () => {};
  const list = getCompactList();
  if (!list) return () => {};
  if (compactListeners.size === 0) list.addEventListener("change", notifyCompact);
  compactListeners.add(onChange);
  return () => {
    compactListeners.delete(onChange);
    if (compactListeners.size === 0) {
      compactList?.removeEventListener("change", notifyCompact);
      compactList = null;
      compactListFn = null;
    }
  };
}

const snapshot = () => {
  if (compactListeners.size > 0) return getCompactList()?.matches ?? false;
  return typeof matchMedia === "function" ? matchMedia(compactQuery).matches : false;
};

// The iOS app at regular width right now: an iPad full screen or in a wide
// split view or Stage Manager window (#138). Read when asked; components
// that must follow a resize use useCompactShell or useFeature.
export function regularWidthIOS(): boolean {
  return isIOS() && !snapshot();
}

// True when the iOS app is narrow (or short) enough for the tab bar.
export function useCompactShell(): boolean {
  const matches = useSyncExternalStore(subscribeCompact, snapshot, () => false);
  return isIOS() && matches;
}
