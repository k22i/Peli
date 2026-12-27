import { useQueryClient } from "@tanstack/react-query";

// Playing on a TV (ADR-0068): the devices and state Go sends, and the actions.

// Follows Go's cast events. Mounted once, in the root layout.
export function useCastEvents() {
  useQueryClient();
}
