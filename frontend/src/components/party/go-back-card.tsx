import { useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { t } from "@/lib/i18n";
import { lastPartyQuery, useForgetLastParty, useGoBackToParty } from "@/lib/party";
import { profileKnown, useCurrentProfile } from "@/lib/profile";

// The Join page's offer to go back into the party Peli quit in the middle of
// (ADR-0070). Never for a kids profile.
export function GoBackCard() {
  const profile = useCurrentProfile();
  const { data: last } = useQuery({
    ...lastPartyQuery(profile.id ?? 0),
    enabled: profileKnown(profile.id) && !profile.kids,
  });
  const goBack = useGoBackToParty();
  const forget = useForgetLastParty();
  const [joining, setJoining] = useState(false);
  if (!last || profile.kids) return null;
  const heading = last.title
    ? t("Go back to {title}", { title: last.title })
    : t("Go back to your watch party");
  return (
    <section
      aria-label={heading}
      className="flex flex-col gap-3 rounded-2xl bg-sun/10 p-4 text-body"
    >
      <p className="font-[590]">{heading}</p>
      <div className="flex gap-2">
        <Button
          variant="sun"
          className="pointer-coarse:min-h-11"
          disabled={joining}
          onClick={() => {
            setJoining(true);
            void goBack(last.code).then(() => setJoining(false));
          }}
        >
          {joining && <Spinner />}
          {t("Join")}
        </Button>
        <Button variant="ghost" className="pointer-coarse:min-h-11" onClick={forget}>
          {t("Dismiss")}
        </Button>
      </div>
    </section>
  );
}
