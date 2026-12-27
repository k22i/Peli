import { useQueryClient } from "@tanstack/react-query";
import { createFileRoute, redirect, useNavigate, useRouterState } from "@tanstack/react-router";
import { Play, Users } from "lucide-react";
import { useState } from "react";

import { Artwork } from "@/components/media/artwork";
import { AccountParties } from "@/components/party/account-parties";
import { GoBackCard } from "@/components/party/go-back-card";
import { LinkedInvite } from "@/components/party/linked-invite";
import { PartyChat } from "@/components/party/party-chat";
import { JoinParty, PartyPanel } from "@/components/party/party-panel";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { toastManager } from "@/components/ui/toast";
import { feature } from "@/lib/features";
import { t } from "@/lib/i18n";
import {
  mediaLabel,
  Party,
  partyProblem,
  partyTarget,
  sharedStreamLabel,
  sharedToPlayback,
  useParty,
  useWatchWithParty,
  type PartyInfo,
  type SharedStream,
} from "@/lib/party";
import { playerState, streamsPath, streamsSearch } from "@/lib/playback";
import { loadOptions, Player } from "@/lib/player";
import { currentProfileQuery } from "@/lib/profile";
import { deviceSettingsQuery, profileSettingsQuery } from "@/lib/settings";
import { subtitleTarget } from "@/lib/subtitles";
import { watchingFor } from "@/lib/title";

// Reached from the profile menu, the palette and the party pill in the top
// bar.
export const Route = createFileRoute("/party")({
  // Everywhere but a build without parties (nothing today: they are in the
  // iOS app too, ADR-0051).
  beforeLoad: () => {
    if (!feature("party")) throw redirect({ to: "/", replace: true });
  },
  component: PartyPage,
});

// The watch party page (ADR-0051): join one with a friend's code, or, in
// one, what it watches (to watch it with them), its people and the chat.
// Hosting starts from the player, with what's playing. On the compact iOS
// shell (ADR-0063) the titles and gaps tighten and the chat sizes itself to what
// the on-screen keyboard leaves (--keyboard-h, lib/keyboard.ts).
function PartyPage() {
  const state = useParty();
  const party = state?.party ?? undefined;
  // A peli:// invite's code, handed over in history state (ADR-0070) so it's
  // never in the address or the saved route.
  const invite = useRouterState({ select: (s) => s.location.state.partyInvite });
  const navigate = useNavigate();
  const clearInvite = () =>
    void navigate({
      to: "/party",
      replace: true,
      state: (s) => ({ ...s, partyInvite: undefined }),
    });
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-8 px-page pt-8 pb-16 ios-compact:gap-6 ios-compact:pt-6">
      <h1 className="font-display text-[clamp(2.75rem,1.9rem+2.6vw,4.5rem)] leading-[0.95] tracking-[-0.01em] ios-compact:text-[2.125rem]">
        {t("Watch party")}
      </h1>
      {!state ? (
        <Skeleton className="h-60 rounded-2xl" />
      ) : party ? (
        <>
          {invite && <LinkedInvite code={invite.code} party={party} onDone={clearInvite} />}
          <InParty party={party} />
        </>
      ) : state.unavailable ? (
        <div className="flex max-w-md flex-col items-start gap-3 rounded-2xl bg-foreground/5 p-6">
          <Users aria-hidden className="size-6 text-muted-foreground" />
          <p className="text-body">{partyProblem(state.unavailable)}</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-10 md:grid-cols-[minmax(0,26rem)_minmax(0,1fr)] ios-compact:gap-8">
          <section aria-label={t("Join a watch party")} className="flex flex-col gap-4">
            <h2 className="type-title">{t("Join a watch party")}</h2>
            {/* A party another profile of this account hosts, joined in one
                click (ADR-0067), above the code for one hosted elsewhere. */}
            <GoBackCard />
            <AccountParties />
            {/* Keyed so a second link refills the field. */}
            <JoinParty key={invite?.at} initialCode={invite?.code} onJoined={clearInvite} />
          </section>
          <section
            aria-label={t("Host one")}
            className="flex flex-col gap-3 text-body text-muted-foreground"
          >
            <h2 className="type-title text-foreground">{t("Host one")}</h2>
            <p>
              {t(
                "Start playing something, then choose Watch party (or press W) in the player. You’ll get a code to share with friends on Peli, or on Nuvio’s phone, TV and desktop apps.",
              )}
            </p>
            <p>
              {t(
                "Everyone plays from their own addons and stays in step: when anyone pauses, skips or is still loading, the party waits for them.",
              )}
            </p>
          </section>
        </div>
      )}
    </div>
  );
}

function InParty({ party }: { party: PartyInfo }) {
  const watchWithParty = useWatchWithParty();
  const navigate = useNavigate();
  const client = useQueryClient();
  const [openingShared, setOpeningShared] = useState(false);
  const media = party.media;
  const shared = !party.isHost ? (party.shared ?? undefined) : undefined;

  // One-click jump directly into /player using the host's shared stream
  // (zero addon queries, no detour through /streams).
  const playShared = async (stream: SharedStream) => {
    if (openingShared) return;
    setOpeningShared(true);
    try {
      const target = partyTarget(media);
      const profile = await client.ensureQueryData(currentProfileQuery).catch(() => undefined);
      const profileId = profile?.id ?? 0;
      const [settings, device, partyAt] = await Promise.all([
        profileId > 0
          ? client.fetchQuery(profileSettingsQuery(profileId)).catch(() => undefined)
          : undefined,
        client.fetchQuery(deviceSettingsQuery).catch(() => undefined),
        Party.StartAt(media).catch(() => -1),
      ]);
      const { source, stream: playbackStream } = sharedToPlayback(stream);
      const start = Math.max(0, partyAt);
      const watching = watchingFor(profileId, target, undefined, []);
      await Player.Load(source, loadOptions(start, settings, [], watching, device));
      let episode: string | undefined;
      if (media.season != null && media.episode != null) {
        const numbers = { season: media.season, episode: media.episode };
        episode = media.episodeTitle
          ? t("S{season} · E{episode} · {title}", { ...numbers, title: media.episodeTitle })
          : t("S{season} · E{episode}", numbers);
      }
      void navigate({
        to: "/player",
        state: (state) => ({
          ...state,
          player: playerState({
            heading: { title: media.title, ...(episode && { episode }) },
            source,
            watching,
            start,
            stream: playbackStream,
            subtitles: subtitleTarget(
              target.type,
              target.videoId ?? target.id,
              playbackStream,
              sharedStreamLabel(stream),
            ),
          }),
        }),
      });
    } catch {
      toastManager.add({
        type: "error",
        title: t("Can’t play {stream}", { stream: sharedStreamLabel(stream) }),
        description: t("Their link didn’t open here. Pick a stream of your own."),
      });
    } finally {
      setOpeningShared(false);
    }
  };

  const pickOwn = () => {
    const target = partyTarget(media);
    void navigate({
      to: streamsPath,
      params: { type: target.type, id: target.id },
      search: streamsSearch({ video: target.videoId, choose: true }),
      state: (state) => ({ ...state, play: target }),
    });
  };

  return (
    <div className="grid grid-cols-1 gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,24rem)] ios-compact:gap-6">
      <div className="flex flex-col gap-8 ios-compact:gap-6">
        <section
          aria-label={t("Watching now")}
          className="relative isolate flex min-h-56 items-end overflow-hidden rounded-3xl bg-foreground/6 p-6 ios-compact:min-h-48 ios-compact:p-5"
        >
          {(media.background || media.poster) && (
            <>
              <Artwork
                src={media.background || media.poster}
                use="backdrop"
                title={media.title}
                className="absolute inset-0 -z-10"
              />
              <div className="absolute inset-0 -z-10 bg-linear-to-t from-black/85 via-black/40 to-black/10" />
            </>
          )}
          <div
            className={
              media.background || media.poster
                ? "dark flex flex-col gap-3 text-foreground"
                : "flex flex-col gap-3"
            }
          >
            <p className="type-eyebrow text-[#ffc46b]">{t("The party is watching")}</p>
            <p className="font-display text-[2rem] leading-none">{mediaLabel(media)}</p>
            {media.episodeTitle && (
              <p className="text-body text-foreground/75">{media.episodeTitle}</p>
            )}
            <div className="flex flex-wrap items-center gap-2 pt-2">
              {shared ? (
                <>
                  <Button
                    variant="light"
                    size="lg"
                    disabled={openingShared}
                    className="pointer-coarse:min-h-11"
                    onClick={() => void playShared(shared)}
                  >
                    {openingShared ? <Spinner /> : <Play className="fill-current" />}
                    {t("Play {stream}", { stream: sharedStreamLabel(shared) })}
                  </Button>
                  <Button
                    variant="secondary"
                    size="lg"
                    disabled={openingShared}
                    className="pointer-coarse:min-h-11"
                    onClick={pickOwn}
                  >
                    {t("Pick my own stream")}
                  </Button>
                </>
              ) : (
                <Button
                  variant="light"
                  size="lg"
                  className="pointer-coarse:min-h-11"
                  onClick={() => watchWithParty(media)}
                >
                  <Play className="fill-current" />
                  {t("Watch with the party")}
                </Button>
              )}
            </div>
          </div>
        </section>
        <PartyPanel party={party} />
      </div>
      {/* On a phone the chat card is as tall as the keyboard leaves it, so
          its field never hides under the keys. */}
      <section
        aria-label={t("Chat")}
        className="flex h-[32rem] flex-col rounded-3xl bg-foreground/4 p-4 lg:sticky lg:top-[calc(var(--spacing-bar)+1rem)] ios-compact:h-[min(32rem,calc(100dvh_-_var(--keyboard-h,0px)_-_16rem))]"
      >
        <h2 className="px-1 pb-2 type-title">{t("Chat")}</h2>
        <PartyChat />
      </section>
    </div>
  );
}
