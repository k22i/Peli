import { Link } from "@tanstack/react-router";
import { Users } from "lucide-react";

import { t, tn } from "@/lib/i18n";
import { useParty, usePartyChat } from "@/lib/party";

// A pill beside the profile menu while this device is in a watch party
// (ADR-0051): how many are in it, a dot for unread chat, and a link to the
// party page. It shows on every shape of the shell, the compact iOS one too
// (ADR-0063), where the whole pill is a finger's target even at 28 pt tall.
export function PartyStatus() {
  const party = useParty()?.party;
  const unread = usePartyChat().unread;
  if (!party) return null;
  const count = party.members?.length ?? 0;
  return (
    <Link
      to="/party"
      aria-label={
        unread > 0
          ? tn(
              count,
              "Watch party, {count} person, {unread} unread",
              "Watch party, {count} people, {unread} unread",
              { unread },
            )
          : tn(count, "Watch party, {count} person", "Watch party, {count} people")
      }
      className="relative flex h-7 items-center gap-1.5 rounded-full bg-sun/14 px-2.5 text-small font-[590] text-sun-ink outline-none transition-colors hover:bg-sun/22 focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:top-1/2 pointer-coarse:after:h-11 pointer-coarse:after:-translate-y-1/2 pointer-coarse:after:content-[''] [&_svg]:size-3.5 [&_svg]:shrink-0"
    >
      <Users aria-hidden />
      <span aria-hidden className="tnum">
        {count}
      </span>
      <span aria-hidden className="hidden lg:inline">
        {t("Watch party")}
      </span>
      {unread > 0 && (
        <span
          aria-hidden
          className="absolute -top-0.5 -right-0.5 size-2 rounded-full bg-[#ffb547] ring-2 ring-background"
        />
      )}
    </Link>
  );
}
