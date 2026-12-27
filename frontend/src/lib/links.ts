import { useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { Events } from "@wailsio/runtime";
import { useEffect, useEffectEvent } from "react";

import { Service as Links, type Link } from "@bindings/links";
import { toastManager } from "@/components/ui/toast";
import { feature } from "@/lib/features";
import { t } from "@/lib/i18n";
import { codeLength, normalizeCode, useLastPartyToast } from "@/lib/party";
import { currentProfileQuery } from "@/lib/profile";
import { episodeNumbersFromId, titleParams, titlePath } from "@/lib/title";

// A party invite's code on its way to the Join page. `at` tells a second
// link from the first.
export type PartyInvite = { code: string; at: number };

declare module "@tanstack/react-router" {
  interface HistoryState {
    partyInvite?: PartyInvite | undefined;
  }
}

// peli:// links and notification taps (ADR-0070), taken from Go once a
// profile is in use and unlocked. Mounted once, in the root layout. Go holds a
// link until then, so nothing is asked for before.
export function useLinkHandler(ready: boolean) {
  const navigate = useNavigate();
  const client = useQueryClient();
  const onPlayer = useLocation({ select: (location) => location.pathname === "/player" });
  useLastPartyToast(ready, onPlayer);

  const follow = useEffectEvent((link: Link) => {
    if (link.kind === "party") {
      const code = normalizeCode(link.code ?? "");
      if (!feature("party") || code.length !== codeLength) return;
      // Only fills the field: a link never joins by itself. In history state,
      // not the address, so the code isn't saved as the last route.
      void navigate({
        to: "/party",
        state: (state) => ({ ...state, partyInvite: { code, at: Date.now() } }),
      });
      return;
    }
    if (link.kind !== "title" || !link.type || !link.id) return;
    const profile = client.getQueryData(currentProfileQuery.queryKey);
    // Another profile's title: there's no way into the picker that comes back
    // to it, so it opens here, except for kids.
    if (link.profileId && link.profileId !== profile?.id && profile?.kids === true) {
      toastManager.add({ type: "info", title: t("That link is for another profile.") });
      return;
    }
    const episode = link.videoId ? episodeNumbersFromId(link.videoId, link.id) : undefined;
    // No card to hand over (useOpenTitle's preview): the page shows its
    // skeleton until the details arrive.
    void navigate({
      to: titlePath,
      params: titleParams({ type: link.type, id: link.id }),
      search: episode ? { season: episode.season } : {},
    });
  });

  useEffect(() => {
    if (!ready) return undefined;
    const take = () => {
      Links.TakePending()
        .then((link) => link && follow(link))
        .catch(() => {});
    };
    // A launch from a link is already waiting in Go.
    take();
    return Events.On("links:pending", take);
  }, [ready]);
}
