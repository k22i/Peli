import { useQuery } from "@tanstack/react-query";
import { useCallback, useSyncExternalStore } from "react";

import { profileKnown } from "@/lib/profile";
import { profileSettingsQuery } from "@/lib/settings";

// Spoiler protection: with the profile's "Hide spoilers" on, an episode not
// yet watched or started shows its still and description blurred, until
// it's revealed. Kids profiles have the same switch. What's revealed stays
// revealed until the app quits, on every screen.

// Whether an episode's still and description stay hidden.
export function hidesSpoilers(
  on: boolean,
  episode: { watched: boolean; started: boolean; revealed: boolean },
): boolean {
  return on && !episode.watched && !episode.started && !episode.revealed;
}

const revealed = new Set<string>();
const listeners = new Set<() => void>();
let version = 0;

const spoilerKey = (id: string, profileId = 0) => `${profileId}:${id}`;

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

// Reveals an episode, by video id, scoped to the active profile so reveals
// never leak across profile switches or into kids profiles.
export function revealSpoiler(id: string, profileId = 0) {
  const key = spoilerKey(id, profileId);
  if (revealed.has(key)) return;
  revealed.add(key);
  version += 1;
  for (const listener of listeners) listener();
}

// Re-hides a previously revealed episode for the active profile.
export function hideSpoiler(id: string, profileId = 0) {
  const key = spoilerKey(id, profileId);
  if (!revealed.delete(key)) return;
  version += 1;
  for (const listener of listeners) listener();
}

export const isRevealed = (id: string, profileId = 0) => revealed.has(spoilerKey(id, profileId));

// For tests: everything hidden again.
export function resetRevealed() {
  revealed.clear();
  version += 1;
  for (const listener of listeners) listener();
}

// The profile's switch, and whether an episode is hidden given whether it's
// watched or started. `hidden` re-renders its callers as episodes are revealed.
export function useSpoilers(profileId: number | undefined) {
  const settings = useQuery({
    ...profileSettingsQuery(profileId ?? 0),
    // A profile the store hasn't named yet is asked nothing about
    // (profileKnown); the player's chrome has no id for a moment after a
    // webview reload.
    enabled: profileKnown(profileId),
  }).data;
  const on = profileKnown(profileId) && settings?.hideSpoilers === true;
  const seen = useSyncExternalStore(subscribe, () => version);
  const scope = profileId ?? 0;
  const hidden = useCallback(
    (id: string, watched: boolean, started: boolean) =>
      hidesSpoilers(on, {
        watched,
        started,
        revealed: seen >= 0 && revealed.has(spoilerKey(id, scope)),
      }),
    [on, scope, seen],
  );
  const reveal = useCallback((id: string) => revealSpoiler(id, scope), [scope]);
  const hide = useCallback((id: string) => hideSpoiler(id, scope), [scope]);
  return { on, hidden, reveal, hide };
}
