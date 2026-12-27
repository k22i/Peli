import { useState } from "react";

import { Button } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { toastManager } from "@/components/ui/toast";
import { t } from "@/lib/i18n";
import { errorCode, formatCode, partyProblem, usePartyActions, type PartyInfo } from "@/lib/party";

// An invite link that arrived while in a party (ADR-0070): says so, and
// switches only when asked. Joining leaves the party this device is in.
export function LinkedInvite({
  code,
  party,
  onDone,
}: {
  code: string;
  party: PartyInfo;
  onDone: () => void;
}) {
  const { join } = usePartyActions();
  const [joining, setJoining] = useState(false);
  const same = code === party.code;
  return (
    <output className="flex flex-wrap items-center gap-3 rounded-2xl bg-sun/10 p-4 text-body">
      <p className="min-w-0 flex-1">
        {same
          ? t("You’re already in the watch party that link is for.")
          : t("You’re already in a watch party. Switch to {code}?", { code: formatCode(code) })}
      </p>
      {!same && (
        <Button
          variant="sun"
          className="pointer-coarse:min-h-11"
          disabled={joining}
          onClick={() => {
            setJoining(true);
            join(code).then(onDone, (error: unknown) => {
              setJoining(false);
              toastManager.add({
                type: "error",
                title: t("Couldn’t switch watch parties"),
                description: partyProblem(errorCode(error)),
              });
            });
          }}
        >
          {joining && <Spinner />}
          {t("Switch")}
        </Button>
      )}
      <Button variant="ghost" className="pointer-coarse:min-h-11" onClick={onDone}>
        {same ? t("OK") : t("Stay")}
      </Button>
    </output>
  );
}
