import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useCanGoBack,
  useNavigate,
  useParams,
  useRouter,
  useRouterState,
  useSearch,
} from "@tanstack/react-router";
import {
  AlertCircle,
  Check,
  ChevronLeft,
  ChevronRight,
  List as ListIcon,
  Puzzle,
  RotateCw,
  Users,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import type { Profile } from "@bindings/store";
import { Service as Sync } from "@bindings/syncer";
import { glassButton, pillButton } from "@/components/account/focus-screen";
import { Notice } from "@/components/browse/browse-page";
import { Ambient } from "@/components/media/ambient";
import { Artwork } from "@/components/media/artwork";
import { useArtUnderBar } from "@/components/shell/bar-tone";
import { ScrollRail } from "@/components/media/scroll-rail";
import { StreamList } from "@/components/streams/stream-list";
import { useStreamChoices, type SourceFilter } from "@/components/streams/stream-choices";
import { filteredListProps } from "@/components/streams/stream-toolbar";
import { Button, buttonVariants } from "@/components/ui/button";
import { Spinner } from "@/components/ui/spinner";
import { cn } from "@/lib/utils";
import { feature } from "@/lib/features";
import { t, tn } from "@/lib/i18n";
import { useCompactShell } from "@/lib/shell-mode";
import { toastManager } from "@/components/ui/toast";
import type { ContentType } from "@/lib/addon-protocol";
import { rememberSource } from "@/lib/chosen-source";
import { formatBytes, playableQuery, type Playable } from "@/lib/downloads";
import {
  loadDownloaded,
  playerState,
  streamId,
  streamsPath,
  streamsSearch,
  type PlayTarget,
  type StreamsSearch,
} from "@/lib/playback";
import { currentProfileQuery } from "@/lib/profile";
import { profileSettingsQuery } from "@/lib/settings";
import { collapsedTiers, runtimeMinutes, type Candidate, type RankedView } from "@/lib/ranking";
import { loadOptions, Player } from "@/lib/player";
import {
  candidateMatchesParty,
  Party,
  partyWatches,
  sharedStreamLabel,
  sharedToPlayback,
  useParty,
  type PartyInfo,
  type SharedStream,
} from "@/lib/party";
import { attempts, PlayError, resolvePick } from "@/lib/resolve";
import { usePreResolve, useSettled } from "@/lib/pre-resolve";
import { filtersKey } from "@/lib/stream-filters";
import type { StreamSource } from "@/lib/streams";
import { resolutionLabel } from "@/lib/stream-labels";
import { neighbours, neighbourTarget } from "@/lib/stream-episodes";
import { subtitleTarget } from "@/lib/subtitles";
import { tmdbRef, useTmdbArt, useTmdbImdbId } from "@/lib/tmdb";
import { Torrents, torrentStatusText } from "@/lib/torrent";
import {
  episodeCode,
  type Episode,
  playerHeading,
  resumePoint,
  titleProgressQuery,
  watchingFor,
} from "@/lib/title";

// The stream picker: every stream addon asked at once, each with its own
// state (#50), and their streams ranked as they arrive (#51) and shown by
// quality (#52): the top pick first, one key (P) to play it, and likely
// fakes and CAM / TS collapsed. Leaving it aborts the requests still out.
// Picking a stream resolves its link, or another copy's (#53), or streams
// its torrent (#55), and plays it (#60) from where the profile left it, as
// synced (#64). A show's top pick is the closest match to the source it
// last played from (#58), and what plays is remembered as that source.
export function StreamsPage() {
  const { type, id } = useParams({ from: "/streams/$type/$id" });
  const search: StreamsSearch = useSearch({ from: "/streams/$type/$id" });
  const profile = useQuery(currentProfileQuery).data;
  const passed = useRouterState({ select: (state) => state.location.state.play });
  const video = streamId({ id, videoId: search.video });
  const target: PlayTarget =
    passed?.id === id && streamId(passed) === video
      ? passed
      : { type, id, title: t("Streams"), videoId: search.video, resumeAt: search.at };

  return (
    // `isolate` holds the Ambient art behind the page.
    <div className="relative isolate flex flex-col gap-6 pb-16">
      {profile ? (
        <Picker
          key={`${type}/${video}`}
          profile={profile}
          type={type}
          video={video}
          target={target}
          // The profile autoplays the top pick; `choose` in the address is
          // how the user asked for the list instead (and how Back from the
          // player lands on it).
          choose={search.choose === true}
        />
      ) : (
        <>
          <PageHeader title={target.title} />
          <Asking />
        </>
      )}
    </div>
  );
}

// A banner of the title's art under the top bar: Back, "Choose a source",
// the title in the display serif and, for an episode, its number and name.
// The `h1` is always the title the picker was opened with.
function PageHeader({
  title,
  episode,
  backdrop,
  steps,
  eyebrow = t("Choose a source"),
}: {
  title: string;
  episode?: string | undefined;
  backdrop?: string | undefined;
  steps?: EpisodeStepsProps | undefined;
  // What the page is for, over the title (not on the phone).
  eyebrow?: string;
}) {
  useArtUnderBar(backdrop !== undefined);
  const compact = useCompactShell();
  // The phone (#136): no hero. Back is in the top bar, and a 56 pt strip of
  // blurred art under it holds "Streams" and what it is for.
  if (compact) {
    return (
      <header
        className={cn(
          "relative isolate overflow-x-clip [--fade:var(--background)]",
          backdrop && "dark under-bar text-foreground",
        )}
      >
        {backdrop && (
          <>
            <Artwork
              src={backdrop}
              use="backdrop"
              title={title}
              className="absolute inset-0 -z-10 scale-125 blur-2xl"
            />
            <div className="absolute inset-0 -z-10 bg-black/55" />
            <div className="absolute inset-x-0 bottom-0 -z-10 h-6 bg-linear-to-t from-(--fade) to-transparent" />
          </>
        )}
        <div
          className={cn(
            "flex h-14 flex-col justify-center px-page",
            backdrop && "mt-(--spacing-bar)",
          )}
        >
          <h1 className="text-[1.375rem] leading-tight font-[650] tracking-[-0.015em]">
            {t("Streams")}
            <span className="sr-only"> · {title}</span>
          </h1>
          <p className="truncate text-[0.8125rem] text-foreground/75">{episode ?? title}</p>
        </div>
        {steps && (
          <div className="absolute inset-y-0 end-3 flex items-center">
            <EpisodeSteps {...steps} overArt={backdrop !== undefined} compact />
          </div>
        )}
      </header>
    );
  }
  return (
    <header
      className={cn(
        "relative isolate [--fade:var(--background)]",
        backdrop && "dark under-bar text-foreground",
      )}
    >
      {backdrop && (
        <>
          <Artwork src={backdrop} use="backdrop" title={title} className="absolute inset-0 -z-10" />
          <div className="absolute inset-0 -z-10 bg-[radial-gradient(110%_120%_at_0%_100%,rgb(0_0_0/0.85),rgb(0_0_0/0.4)_55%,rgb(0_0_0/0.15))]" />
          <div className="absolute inset-x-0 bottom-0 -z-10 h-24 bg-linear-to-t from-(--fade) to-transparent" />
        </>
      )}
      <div
        className={cn(
          "flex items-end gap-5 px-page",
          backdrop ? "min-h-[min(40vh,22rem)] pt-[calc(var(--spacing-bar)+1rem)] pb-10" : "pt-2",
        )}
      >
        <BackButton overArt={backdrop !== undefined} />
        <div className="flex min-w-0 flex-col gap-2">
          <p className={cn("type-eyebrow", backdrop ? "text-[#ffc46b]" : "text-sun-ink")}>
            {eyebrow}
          </p>
          <h1 className="type-display text-balance">{title}</h1>
          {episode && <p className="text-[0.9375rem] text-foreground/75">{episode}</p>}
          {steps && <EpisodeSteps {...steps} overArt={backdrop !== undefined} />}
        </div>
      </div>
    </header>
  );
}

type EpisodeStepsProps = {
  previous?: Episode | undefined;
  next?: Episode | undefined;
  go: (episode: Episode) => void;
};

// Previous and next episode, for a series: each names its episode.
export function EpisodeSteps({
  previous,
  next,
  go,
  overArt = false,
  compact = false,
}: EpisodeStepsProps & { overArt?: boolean; compact?: boolean }) {
  if (!previous && !next) return null;
  const variant = overArt ? "media" : "secondary";
  return (
    <nav aria-label={t("Episodes")} className="mt-1 flex items-center gap-2">
      {previous && (
        <Button
          size="sm"
          variant={variant}
          className="rounded-full"
          aria-label={t("Previous episode, {episode}", { episode: episodeCode(previous) })}
          onClick={() => go(previous)}
        >
          <ChevronLeft aria-hidden />
          {compact ? null : t("Previous · {episode}", { episode: episodeCode(previous) })}
        </Button>
      )}
      {next && (
        <Button
          size="sm"
          variant={variant}
          className="rounded-full"
          aria-label={t("Next episode, {episode}", { episode: episodeCode(next) })}
          onClick={() => go(next)}
        >
          {compact ? null : t("Next · {episode}", { episode: episodeCode(next) })}
          <ChevronRight aria-hidden />
        </Button>
      )}
    </nav>
  );
}

function BackButton({ overArt = false }: { overArt?: boolean }) {
  const router = useRouter();
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  return (
    <Button
      variant={overArt ? "media" : "secondary"}
      size="icon-lg"
      aria-label={t("Back")}
      onClick={() => (canGoBack ? router.history.back() : void navigate({ to: "/" }))}
      className="mb-1 shrink-0"
    >
      <ChevronLeft className="size-5" strokeWidth={2.25} />
    </Button>
  );
}

function Asking() {
  return (
    <div className="flex justify-center py-12">
      <Spinner className="size-6 text-muted-foreground" />
    </div>
  );
}

function Picker({
  profile,
  type,
  video,
  target,
  choose,
}: {
  profile: Profile;
  type: ContentType;
  video: string;
  target: PlayTarget;
  // The list was asked for: the profile's autoplay stands down.
  choose: boolean;
}) {
  const {
    loading,
    answered,
    sources,
    names,
    meta,
    settings,
    device,
    view,
    ranked,
    pin,
    rows,
    toggleGroup,
    refresh,
    usual,
    filtering,
    sourceFilter,
  } = useStreamChoices(profile.id, type, target.id, video, target.title);
  // Until the profile's settings say whether it autoplays, nothing is shown
  // that the autoplay would hide: the list mustn't flash first.
  const settingsPending = useQuery(profileSettingsQuery(profile.id)).isPending;
  // `choose` as the picker was opened: the autoplay puts it in the address
  // itself as it starts, and that mustn't stop it.
  const [chooseAtOpen] = useState(choose);
  const client = useQueryClient();
  // "Start cached streams sooner" (#101, ADR-0060): the top pick resolves
  // while the user looks, when it's a cached debrid stream. Never for a
  // kids profile: it adds to the parent's debrid list.
  // The filtered top pick, once the filters have stayed put a moment: a
  // run of chip toggles resolves nothing on the way.
  const settledTop = useSettled(view.top, filtersKey(filtering.filters), filtersSettle);
  // A finished download plays before anything is resolved (ADR-0064): with
  // one, nothing resolves ahead either.
  const downloaded = useQuery(playableQuery(profile.id, video));
  const navigate = useNavigate();
  // The title's backdrop, as its page shows it (TMDB's with a key, else the
  // addon's), from the cache when the page was seen. It tints the top.
  const ref = tmdbRef(type, target.id, meta);
  const art = useTmdbArt(ref);
  const backdrop = art?.backdrop ?? meta?.background ?? meta?.poster;
  // The watch party, when it watches this (ADR-0051): whatever its members
  // pick is what they each play, and Go keeps everyone in step.
  const partyState = useParty();
  const needImdb =
    partyState?.party != null &&
    ref !== undefined &&
    "tmdb" in ref &&
    meta?.["imdb_id"] === undefined &&
    !/^tt\d+(?::|$)/i.test(video);
  const resolvedImdb = useTmdbImdbId(needImdb ? ref : undefined);
  const forParty = partyWatches(partyState?.party, type, target.id, video, {
    meta,
    season: target.season,
    episode: target.episode,
    tmdbId: art?.id,
    imdbId: resolvedImdb,
  })
    ? (partyState?.party ?? undefined)
    : undefined;
  const knownEpisode =
    target.season != null && target.episode != null
      ? { season: target.season, episode: target.episode }
      : forParty?.media.season != null && forParty.media.episode != null
        ? { season: forParty.media.season, episode: forParty.media.episode }
        : undefined;
  const playTarget: PlayTarget = knownEpisode
    ? { ...target, season: knownEpisode.season, episode: knownEpisode.episode }
    : target;
  const ahead = usePreResolve(settledTop, {
    enabled:
      device?.preResolve === true && !profile.kids && !downloaded.isPending && !downloaded.data,
    answered,
    refresh,
  });
  // The episodes either side: another one's picker, in place of this. When not
  // explicitly choosing online streams, play a downloaded neighbour straight
  // away so stepping through downloaded episodes works offline too.
  const near = neighbours(meta, video, knownEpisode);
  const goTo = (episode: Episode) => {
    if (!meta) return;
    const picked = neighbourTarget(meta, episode);
    const openPicker = () =>
      void navigate({
        to: streamsPath,
        params: { type: picked.type, id: picked.id },
        search: streamsSearch({ video: picked.videoId, choose: chooseAtOpen }),
        state: (current) => ({ ...current, play: picked }),
        replace: true,
      });
    if (chooseAtOpen) {
      openPicker();
      return;
    }
    void client
      .fetchQuery(playableQuery(profile.id, picked.videoId ?? picked.id))
      .catch(() => null)
      .then((playable) => {
        if (!playable) return openPicker();
        return loadDownloaded({
          client,
          profileId: profile.id,
          target: picked,
          playable,
          meta,
          settings,
        })
          .then((player) => {
            void navigate({
              to: "/player",
              replace: true,
              state: (state) => ({ ...state, player }),
            });
          })
          .catch(openPicker);
      });
  };
  const headerWith = (eyebrow?: string) => (
    <PageHeader
      title={target.title}
      episode={playerHeading(meta, video, target.title, knownEpisode).episode}
      backdrop={backdrop}
      steps={{ previous: near.previous, next: near.next, go: goTo }}
      {...(eyebrow && { eyebrow })}
    />
  );
  const header = headerWith();
  // Where it was left may have moved on another device: pull while the
  // user picks (Go skips it if it pulled in the last half minute).
  useEffect(() => {
    Sync.Pull().catch(() => {});
  }, []);

  // Resolving the pick (#53): one at a time, so a second pick replaces the
  // first, and none once the picker is left.
  const opening = useRef<{ cancel: () => void }>(null);
  useEffect(() => () => opening.current?.cancel(), []);
  const openSettings = () => void navigate({ to: "/settings", search: { section: "streaming" } });
  // A pick the user made says how it's going in a toast, with Cancel.
  const toastReport = (title: string, cancel: () => void): OpeningReport => {
    const toast = toastManager.add({
      type: "loading",
      title,
      timeout: 0,
      actionProps: { children: t("Cancel"), onClick: cancel },
    });
    return {
      status: (description) => toastManager.update(toast, { description }),
      failed: (notice) =>
        toastManager.update(toast, {
          type: "error",
          title: notice.title,
          description: notice.description,
          timeout: 8000,
          // Cancel goes; Open Settings stays for a torrent.
          actionProps: notice.settings
            ? { children: t("Open Settings"), onClick: openSettings }
            : undefined,
        }),
      close: () => toastManager.close(toast),
    };
  };
  const cantStart: PickNotice = {
    title: t("Can’t play {title}", { title: target.title }),
    description: t("Peli’s player couldn’t start. Try again, or restart Peli."),
  };
  // A finished download of this video plays as it is, whatever was picked:
  // no resolve, no network (ADR-0064).
  const playDownloaded = async (playable: Playable, report?: OpeningReport) => {
    const partyAt = forParty ? await Party.StartAt(forParty.media).catch(() => -1) : -1;
    try {
      const player = await loadDownloaded({
        client,
        profileId: profile.id,
        target: playTarget,
        playable,
        meta,
        settings,
        at: partyAt >= 0 ? partyAt : undefined,
      });
      void navigate({
        to: "/player",
        // The player takes the picker's place so Back/EOF lands on the title
        // or Home rather than resurrecting a stale stream picker (mid-playback
        // switches use the in-player StreamSwitcher).
        replace: true,
        state: (state) => ({ ...state, player }),
      });
      return "played";
    } catch {
      if (report) report.failed(cantStart);
      else toastManager.add({ type: "error", ...cantStart, timeout: 8000 });
      return "failed";
    }
  };
  // Plays a stream: autoplay (`report` set) prefers a local download when one
  // is ready, while an explicit click on an online stream row in the picker
  // honors the user's choice instead of silently hijacking to the download.
  const pick = async (candidate: Candidate, report?: OpeningReport): Promise<PickOutcome> => {
    pin();
    if (report !== undefined) {
      const playable = await client.fetchQuery(playableQuery(profile.id, video)).catch(() => null);
      if (playable) return playDownloaded(playable, report);
    }
    return pickStream(candidate, report);
  };
  const pickStream = async (candidate: Candidate, report?: OpeningReport): Promise<PickOutcome> => {
    opening.current?.cancel();
    const controller = new AbortController();
    const quality = resolutionLabel(candidate.parsed);
    const from = names.get(candidate.source);
    // Cancel stops the resolve and leaves the picker as it was.
    const cancel = () => {
      controller.abort();
      out.close();
      if (opening.current === current) opening.current = null;
    };
    // A whole sentence for each thing the stream can leave unsaid.
    const out =
      report ??
      toastReport(
        quality === null
          ? from === undefined
            ? t("Opening the stream from an addon…")
            : t("Opening the stream from {source}…", { source: from })
          : from === undefined
            ? t("Opening {quality} from an addon…", { quality })
            : t("Opening {quality} from {source}…", { quality, source: from }),
        cancel,
      );
    const current = { cancel };
    opening.current = current;
    // A torrent takes a while to find peers: say how it's going.
    let settled = false;
    const statusTimer =
      feature("torrent") && attempts(candidate).some(({ stream }) => !stream.url && stream.infoHash)
        ? setInterval(() => {
            Torrents.Status()
              .then((status) => {
                if (settled || !status.active) return;
                out.status(torrentStatusText(status));
              })
              .catch(() => {});
          }, 1000)
        : undefined;
    try {
      // The top pick may have resolved already (#101); if that failed, it
      // resolves now, with its copies.
      const resolveNow = () => resolvePick(candidate, { refresh, signal: controller.signal });
      const early = ahead.take(candidate);
      let resolved;
      try {
        resolved = await (early
          ? early.catch(() => {
              controller.signal.throwIfAborted();
              return resolveNow();
            })
          : resolveNow());
      } catch (error) {
        if (controller.signal.aborted) return "cancelled";
        const failed =
          error instanceof PlayError
            ? error
            : new PlayError("unreachable", candidate.parsed.debrid);
        out.failed({
          title: failed.message,
          description: failed.description,
          settings: failed.kind === "torrent",
        });
        return "failed";
      } finally {
        settled = true;
        clearInterval(statusTimer);
      }
      const { source, attempt } = resolved;
      if (controller.signal.aborted) return "cancelled";
      // Where it was left, as the store has it now (#64); if the store
      // can't say, where the card said (resumeAt is in ms).
      const progress = await client
        .fetchQuery({ ...titleProgressQuery(profile.id, target.id), staleTime: 0 })
        .catch(() => undefined);
      if (controller.signal.aborted) return "cancelled";
      let watching = watchingFor(profile.id, playTarget, meta, progress ?? []);
      if ((art?.id && !watching.ids?.["tmdb"]) || (resolvedImdb && !watching.ids?.["imdb"])) {
        watching = {
          ...watching,
          ids: {
            ...watching.ids,
            ...(art?.id && !watching.ids?.["tmdb"] ? { tmdb: String(art.id) } : {}),
            ...(resolvedImdb && !watching.ids?.["imdb"] ? { imdb: resolvedImdb } : {}),
          },
        };
      }
      const partyAt = forParty ? await Party.StartAt(forParty.media).catch(() => -1) : -1;
      if (controller.signal.aborted) return "cancelled";
      const start =
        partyAt >= 0
          ? partyAt
          : target.startOver
            ? 0
            : progress
              ? resumePoint(progress, watching)
              : (target.resumeAt ?? 0) / 1000;
      // The player (#60) takes it from here, in the profile's languages
      // (#62), keeping its progress as it plays (#64).
      try {
        await Player.Load(source, loadOptions(start, settings, [], watching, device));
      } catch {
        out.failed(cantStart);
        return "failed";
      }
      out.close();
      // What played is the show's source now (#58), the top pick or not:
      // the next episode starts from it.
      rememberSource(client, profile.id, type, target.id, candidate, attempt);
      void navigate({
        to: "/player",
        // The player takes the picker's place so Back/EOF lands on the title
        // or Home rather than resurrecting a stale stream picker (mid-playback
        // switches use the in-player StreamSwitcher).
        replace: true,
        state: (state) => ({
          ...state,
          player: playerState({
            heading: playerHeading(meta, video, target.title, knownEpisode),
            source,
            watching,
            start,
            stream: attempt.stream,
            subtitles: subtitleTarget(type, video, attempt.stream, names.get(attempt.source) ?? ""),
          }),
        }),
      });
      return "played";
    } finally {
      if (opening.current === current) opening.current = null;
    }
  };
  const pickFromList = (candidate: Candidate) => void pick(candidate);
  // Plays the link the watch party's host shared (ADR-0051): no resolve,
  // straight into the player at the party's position.
  const playShared = async (shared: SharedStream) => {
    opening.current?.cancel();
    const controller = new AbortController();
    const label = sharedStreamLabel(shared);
    const cancel = () => {
      controller.abort();
      out.close();
      if (opening.current === current) opening.current = null;
    };
    const out = toastReport(t("Opening {name}…", { name: label }), cancel);
    const current = { cancel };
    opening.current = current;
    try {
      const { source, stream } = sharedToPlayback(shared);
      let watching = watchingFor(profile.id, playTarget, meta, []);
      if ((art?.id && !watching.ids?.["tmdb"]) || (resolvedImdb && !watching.ids?.["imdb"])) {
        watching = {
          ...watching,
          ids: {
            ...watching.ids,
            ...(art?.id && !watching.ids?.["tmdb"] ? { tmdb: String(art.id) } : {}),
            ...(resolvedImdb && !watching.ids?.["imdb"] ? { imdb: resolvedImdb } : {}),
          },
        };
      }
      const partyAt = forParty ? await Party.StartAt(forParty.media).catch(() => -1) : -1;
      if (controller.signal.aborted) return;
      const start = Math.max(0, partyAt);
      try {
        await Player.Load(source, loadOptions(start, settings, [], watching, device));
      } catch {
        if (controller.signal.aborted) return;
        out.failed({
          title: t("Can’t play {title}", { title: label }),
          description: t("Their link didn’t open here. Choose a stream of your own."),
        });
        return;
      }
      out.close();
      void navigate({
        to: "/player",
        replace: true,
        state: (state) => ({
          ...state,
          player: playerState({
            heading: playerHeading(meta, video, target.title, knownEpisode),
            source,
            watching,
            start,
            stream,
            subtitles: subtitleTarget(type, video, stream, shared.addonName),
          }),
        }),
      });
    } finally {
      if (opening.current === current) opening.current = null;
    }
  };
  const partyBanner = forParty && (
    <PartySources party={forParty} onPlayShared={(shared) => void playShared(shared)} />
  );

  // Autoplay (profile setting): uses the unfiltered `ranked` view so stale
  // session filters from an earlier title never silently break autoplay, and
  // tries up to 3 top candidates before falling back to the list.
  const autoplay = useAutoplay({
    enabled: settings?.autoplayTopPick === true && !chooseAtOpen,
    answered,
    candidates: autoplayQueue(ranked),
    names,
    play: pick,
    cancelOpening: () => opening.current?.cancel(),
  });

  // P plays the top pick, but nothing while the autoplay is at it: the key
  // does nothing then, and the hook still runs, so every hook keeps its place.
  usePlayKey(autoplay.screen ? null : view.top, pickFromList);

  // Not known yet whether the profile autoplays: nothing it would hide.
  if (settingsPending && !chooseAtOpen) {
    return (
      <>
        {header}
        <Asking />
      </>
    );
  }

  // The profile autoplays: what it's doing, in place of the list. Show the
  // watch party banner too so guests with autoplay on can still one-tap the
  // host's shared stream.
  if (autoplay.screen && (sources.length > 0 || loading)) {
    return (
      <AutoplayPick
        header={headerWith(t("Playing the top pick"))}
        banner={partyBanner}
        status={autoplay.screen}
        detail={
          autoplay.screen.kind === "finding"
            ? findingText(sources, loading, ranked.total)
            : autoplay.screen.detail
        }
        playNow={autoplay.screen.kind === "finding" && ranked.top ? autoplay.playNow : undefined}
        chooseMyself={autoplay.chooseMyself}
      />
    );
  }

  const downloadedBanner = downloaded.data && (
    <DownloadedBanner
      playable={downloaded.data}
      onPlay={() => void playDownloaded(downloaded.data!)}
    />
  );

  if (sources.length === 0) {
    if (loading) {
      return (
        <>
          {header}
          {downloadedBanner}
          {partyBanner}
          <Asking />
        </>
      );
    }
    // An AniList id: AniList knows the title, but the anime list has no
    // Kitsu id for it yet, and stream addons find anime by Kitsu or IMDb id
    // (#108).
    if (video.startsWith("anilist:")) {
      return (
        <>
          {header}
          {downloadedBanner}
          {partyBanner}
          <div className="pt-12">
            <Notice
              icon={Puzzle}
              title={t("No streams yet")}
              description={t(
                "Stream addons find anime by its Kitsu or IMDb id, and this one doesn’t have either yet. New titles usually get one within a few days.",
              )}
            />
          </div>
        </>
      );
    }
    return (
      <>
        {header}
        {downloadedBanner}
        {partyBanner}
        <div className="pt-12">
          <Notice
            icon={Puzzle}
            title={t("No addon has streams for this")}
            description={t(
              "None of your enabled addons serves streams for it. Add a stream addon to watch it.",
            )}
            action={
              <Link to="/addons" className={buttonVariants()}>
                {t("Manage addons")}
              </Link>
            }
          />
        </div>
      </>
    );
  }

  return (
    <>
      {header}
      {downloadedBanner}
      {partyBanner}
      <StreamsSummary
        sources={sources}
        loading={loading}
        total={ranked.total}
        shown={view.total}
        filter={sourceFilter}
      />
      {/* The autoplay found nothing to play, or it wouldn't open: the list,
          and why it's here. */}
      {autoplay.notice && <AutoplayNotice notice={autoplay.notice} openSettings={openSettings} />}
      <StreamList
        rows={rows}
        runtime={runtimeMinutes(meta?.runtime) ?? null}
        names={names}
        onNavigate={pin}
        onPick={pickFromList}
        onToggleGroup={toggleGroup}
        usual={usual}
        partyMatch={
          forParty?.media.source
            ? (candidate) => candidateMatchesParty(candidate, forParty.media.source)
            : undefined
        }
        {...filteredListProps(filtering, view)}
      />
    </>
  );
}

// How long the filters stay put before the filtered top pick resolves ahead.
const filtersSettle = 1200;

// Pinned card shown at the top of the stream picker when a finished local copy
// exists: plays immediately offline, while clicking any online stream row
// below honors the user's explicit choice instead of hijacking to the file.
function DownloadedBanner({ playable, onPlay }: { playable: Playable; onPlay: () => void }) {
  const { download } = playable;
  const size = formatBytes(download.total > 0 ? download.total : download.bytes);
  const detail = [download.resolution, size].filter(Boolean).join(" · ");
  return (
    <section
      aria-label={t("Downloaded copy")}
      className="mx-page flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl bg-foreground/6 px-5 py-4"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Check aria-hidden className="mt-0.5 size-5 shrink-0 text-sun-ink" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-body font-[590]">{t("Downloaded on this device")}</p>
          <p className="text-small text-muted-foreground tnum">
            {detail ? t("{detail} · Plays offline", { detail }) : t("Plays offline")}
          </p>
        </div>
      </div>
      <Button variant="sun" onClick={onPlay}>
        {t("Play downloaded")}
      </Button>
    </section>
  );
}

// The watch party's card (ADR-0051): the party watches this, and Peli keeps
// each member's own pick in step with everyone else's. When the host shares
// their link, guests can open it straight from here.
function PartySources({
  party,
  onPlayShared,
}: {
  party: PartyInfo;
  onPlayShared: (shared: SharedStream) => void;
}) {
  const shared = !party.isHost ? (party.shared ?? undefined) : undefined;
  const sharedBy = shared?.sharedBy.trim();
  return (
    <section
      aria-label={t("Watch party")}
      className="mx-page flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-2xl bg-sun/10 px-5 py-4"
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Users aria-hidden className="mt-0.5 size-5 shrink-0 text-sun-ink" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <p className="text-body font-[590]">{t("Your watch party is watching this")}</p>
          <p className="text-small text-muted-foreground">
            {shared
              ? sharedBy
                ? t("{name} shared their stream, or pick any of your own.", { name: sharedBy })
                : t("The host shared their stream, or pick any of your own.")
              : t("Pick any stream: Peli keeps it in step with the party.")}
          </p>
        </div>
      </div>
      {shared && (
        <Button variant="sun" onClick={() => onPlayShared(shared)}>
          {t("Play {name}", { name: sharedStreamLabel(shared) })}
        </Button>
      )}
    </section>
  );
}

// A status in place of the list, in the FocusScreen's look (Ambient and the
// centred column), sized to what the page's header leaves rather than to the
// whole window. The page's own bottom padding comes off the height, so the
// status fills the window and the page doesn't scroll for it. The header is
// the page's, not the status's: `slot` names the status alone, so a caller
// can find the status without the header's Back.
function PickScreen({
  header,
  banner,
  slot,
  label,
  children,
}: {
  header: ReactNode;
  banner?: ReactNode;
  slot: string;
  label: string;
  children: ReactNode;
}) {
  return (
    <div className="relative isolate flex min-h-[calc(100dvh-var(--spacing-bar)-4rem)] flex-col">
      {/* Fixed: the sunrise sits on the window's bottom edge, not on the
          column's, which stops short of it by the page's bottom padding
          (and the tab bar's, on the phone). */}
      <Ambient tone="sun" className="fixed inset-0" />
      {header}
      {banner && <div className="pt-4">{banner}</div>}
      <section
        data-slot={slot}
        aria-label={label}
        className="mx-auto flex w-full max-w-md flex-1 flex-col items-center justify-center gap-8 px-6 py-12 text-center"
      >
        {children}
      </section>
    </div>
  );
}

// The autoplay's page: finding the top pick, then opening it. The list is
// one press away ("Choose myself" while it looks, Cancel while it opens),
// and the header's Back leaves.
function AutoplayPick({
  header,
  banner,
  status,
  detail,
  playNow,
  chooseMyself,
}: {
  header: ReactNode;
  banner?: ReactNode;
  status: AutoplayScreen;
  detail: string | undefined;
  playNow?: (() => void) | undefined;
  chooseMyself: () => void;
}) {
  const heading = status.kind === "finding" ? t("Finding the best stream…") : status.title;
  return (
    <PickScreen header={header} banner={banner} slot="autoplay" label={t("Autoplay")}>
      <div className="flex flex-col items-center gap-3">
        <Spinner aria-hidden className="size-9 text-sun" />
        <output className="flex flex-col items-center gap-3">
          <span className="font-display text-[2rem] leading-tight text-balance">{heading}</span>
          <span className="max-w-sm text-[0.9375rem] text-pretty text-muted-foreground">
            {detail ?? t("Peli plays the top pick for you.")}
          </span>
        </output>
      </div>
      <div className="flex w-full flex-col gap-2">
        {playNow && (
          <Button
            size="lg"
            variant="sun"
            className={cn(pillButton, "w-full pointer-coarse:min-h-11")}
            onClick={playNow}
          >
            {t("Play best so far")}
          </Button>
        )}
        <Button
          size="lg"
          variant="ghost"
          className={cn(pillButton, glassButton, "w-full pointer-coarse:min-h-11")}
          onClick={chooseMyself}
        >
          {status.kind === "finding" ? (
            <>
              <ListIcon />
              {t("Choose myself")}
            </>
          ) : (
            t("Cancel")
          )}
        </Button>
      </div>
    </PickScreen>
  );
}

// What the autoplay has heard so far, under "Finding the best stream…".
function findingText(sources: StreamSource[], loading: boolean, total: number) {
  const waiting = sources.filter((source) => source.status === "pending").length;
  const plugins = sources.some((source) => source.kind === "plugin");
  const streams = tn(total, "{count} stream", "{count} streams", { count: total });
  if (waiting > 0) {
    const counts = { streams, waiting, total: sources.length };
    return plugins
      ? t("{streams} so far, {waiting} of {total} sources still answering", counts)
      : t("{streams} so far, {waiting} of {total} addons still answering", counts);
  }
  if (loading || sources.length === 0) {
    return plugins ? t("Asking your sources…") : t("Asking your addons…");
  }
  return t("{streams} in, choosing the best", { streams });
}

// Why the list is showing after all: the autoplay found nothing to play, or
// what it picked wouldn't open.
function AutoplayNotice({
  notice,
  openSettings,
}: {
  notice: PickNotice;
  openSettings: () => void;
}) {
  return (
    <div className="mx-page flex items-start gap-3 rounded-2xl bg-sun/10 px-5 py-4">
      <AlertCircle aria-hidden className="mt-0.5 size-5 shrink-0 text-sun-ink" />
      <output className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-body font-[590]">{notice.title}</span>
        <span className="text-small text-muted-foreground">{notice.description}</span>
      </output>
      {notice.settings && (
        <Button
          size="sm"
          variant="secondary"
          className="shrink-0 rounded-full"
          onClick={openSettings}
        >
          {t("Open Settings")}
        </Button>
      )}
    </div>
  );
}

// What a pick came to: the player opened, it failed (and said why), or it
// was cancelled (or the picker was left).
type PickOutcome = "played" | "failed" | "cancelled";

// What a failed pick says: a toast's title and description, or the notice
// above the list after an autoplay. `settings` offers Open Settings (a
// torrent that wouldn't open).
type PickNotice = { title: string; description: string; settings?: boolean };

// Where a pick that's opening says how it's going.
type OpeningReport = {
  // A torrent's peers, as they come.
  status: (description: string) => void;
  failed: (notice: PickNotice) => void;
  // It opened, or was cancelled.
  close: () => void;
};

// How many streams so far, and each addon's (and plugin's) answer, with Try
// again on one that failed.
export function StreamsSummary({
  sources,
  loading,
  total,
  shown = total,
  filter,
}: {
  sources: StreamSource[];
  loading: boolean;
  total: number;
  // How many the filters leave.
  shown?: number;
  // The chips choose addons, when the streams come from more than one.
  filter?: SourceFilter | undefined;
}) {
  const compact = useCompactShell();
  const waiting = sources.filter((source) => source.status === "pending").length;
  const failed = sources.filter((source) => source.status === "error");
  const plugins = sources.some((source) => source.kind === "plugin");
  const streams =
    shown === total
      ? tn(total, "{count} stream", "{count} streams", { count: total })
      : tn(total, "{shown} of {count} stream", "{shown} of {count} streams", {
          shown,
          count: total,
        });
  const counts = { streams, waiting, total: sources.length };
  const summary =
    waiting > 0
      ? plugins
        ? t("{streams}, {waiting} of {total} sources still answering", counts)
        : t("{streams}, {waiting} of {total} addons still answering", counts)
      : // An addon whose manifest is still loading may serve streams too,
        // and plugins wait for the title's TMDB id.
        loading
        ? plugins
          ? t("{streams}, still loading sources", { streams })
          : t("{streams}, still loading addons", { streams })
        : plugins
          ? tn(sources.length, "{streams} from {count} source", "{streams} from {count} sources", {
              streams,
            })
          : tn(sources.length, "{streams} from {count} addon", "{streams} from {count} addons", {
              streams,
            });
  return (
    <div className="flex flex-col gap-3">
      <p aria-live="polite" className="px-page text-body text-muted-foreground">
        {summary}
      </p>
      {failed.length > 1 && (
        <div className="px-page">
          <Button
            size="sm"
            variant="secondary"
            className="rounded-full"
            onClick={() => failed.forEach((source) => source.retry())}
          >
            <RotateCw aria-hidden />
            {t("Try all again")}
          </Button>
        </div>
      )}
      {/* One addon that answered is told by the line above, not a chip. */}
      {!(compact && sources.length === 1 && sources[0]?.status === "success") && (
        <ScrollRail>
          <ul
            aria-label={plugins ? t("Addons and plugins") : t("Addons")}
            className="flex shrink-0 gap-2"
          >
            {sources.map((source) => (
              <SourceStatus
                key={source.key}
                source={source}
                filter={filter && (source.streams?.length ?? 0) > 0 ? filter : undefined}
              />
            ))}
          </ul>
        </ScrollRail>
      )}
    </div>
  );
}

// P plays the top pick from anywhere on the picker (or the player's stream
// switcher), unless the user is typing.
export function usePlayKey(top: Candidate | null, play: (candidate: Candidate) => void) {
  const latest = useRef({ top, play });
  useLayoutEffect(() => {
    latest.current = { top, play };
  });
  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key.toLowerCase() !== "p" || event.defaultPrevented || event.repeat) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (typing(event.target)) return;
      const { top: best, play: start } = latest.current;
      if (!best) return;
      event.preventDefault();
      start(best);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);
}

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName));

// The autoplay's screen: still waiting on the sources, or opening the top
// pick (with a torrent's peers as they come).
type AutoplayScreen =
  | { kind: "finding" }
  | {
      kind: "opening";
      candidate: Candidate;
      queue: readonly Candidate[];
      title: string;
      detail?: string;
    };

const nothingToPlay: PickNotice = {
  title: t("Nothing to play by itself"),
  description: t("Peli couldn’t find a stream to start for you. Here’s what your addons sent."),
};

// What the autoplay is at. `list` is where it ends unless the player opens:
// the user chose, cancelled, or there was nothing to play (`notice` says).
type AutoplayStatus = AutoplayScreen | { kind: "list"; notice?: PickNotice };

// Up to `max` autoplay candidates: the top pick first, then the next best
// cached/linked non-collapsed streams in case #1 fails to resolve.
function autoplayQueue(ranked: RankedView, max = 3): Candidate[] {
  if (!ranked.top) return [];
  const out: Candidate[] = [ranked.top];
  for (const group of ranked.groups) {
    if (collapsedTiers.has(group.tier)) continue;
    for (const item of group.items) {
      if (out.length >= max) return out;
      if (item.key === ranked.top.key) continue;
      if (item.parsed.cached === true || item.stream.url) out.push(item);
    }
  }
  return out;
}

function autoplayTitle(
  candidate: Candidate,
  index: number,
  names: ReadonlyMap<string, string>,
): string {
  const quality = resolutionLabel(candidate.parsed);
  const source = names.get(candidate.source);
  if (index === 0) {
    if (quality === null) {
      return source === undefined
        ? t("Opening the top pick from an addon…")
        : t("Opening the top pick from {source}…", { source });
    }
    return source === undefined
      ? t("Opening {quality} from an addon…", { quality })
      : t("Opening {quality} from {source}…", { quality, source });
  }
  if (quality === null) {
    return source === undefined
      ? t("Trying the top pick from an addon…")
      : t("Trying the top pick from {source}…", { source });
  }
  return source === undefined
    ? t("Trying {quality} from an addon…", { quality })
    : t("Trying {quality} from {source}…", { quality, source });
}

// Autoplay (profile setting): once every source has answered (or the user
// taps "Play best so far"), tries up to 3 top candidates before showing the
// list with a notice.
function useAutoplay({
  enabled,
  answered,
  candidates,
  names,
  play,
  cancelOpening,
}: {
  enabled: boolean;
  answered: boolean;
  candidates: readonly Candidate[];
  names: ReadonlyMap<string, string>;
  play: (candidate: Candidate, report: OpeningReport) => Promise<PickOutcome>;
  // Stops the pick that's opening, if any.
  cancelOpening: () => void;
}) {
  const navigate = useNavigate();
  const latest = useRef({ play, navigate, names });
  useLayoutEffect(() => {
    latest.current = { play, navigate, names };
  });
  const [status, setStatus] = useState<AutoplayStatus>({ kind: "finding" });
  const top = candidates[0] ?? null;
  if (enabled && answered && status.kind === "finding") {
    if (top) {
      setStatus({
        kind: "opening",
        candidate: top,
        queue: candidates,
        title: autoplayTitle(top, 0, names),
      });
    } else {
      setStatus({ kind: "list", notice: nothingToPlay });
    }
  }
  const openingQueue = status.kind === "opening" ? status.queue : null;
  const started = useRef(false);
  useEffect(() => {
    if (!openingQueue || started.current) return;
    started.current = true;
    const { play: start, navigate: go, names: sourceNames } = latest.current;
    // The list stays reachable, and doesn't autoplay again on the way back.
    void go({
      to: ".",
      search: (previous: StreamsSearch): StreamsSearch => ({ ...previous, choose: true }),
      replace: true,
    });
    void (async () => {
      let lastNotice: PickNotice | undefined;
      for (const [index, candidate] of openingQueue.entries()) {
        if (index > 0) {
          setStatus({
            kind: "opening",
            candidate,
            queue: openingQueue,
            title: autoplayTitle(candidate, index, sourceNames),
          });
        }
        let failedNotice: PickNotice | undefined;
        // oxlint-disable-next-line no-await-in-loop
        const outcome = await start(candidate, {
          status: (detail) =>
            setStatus((current) => (current.kind === "opening" ? { ...current, detail } : current)),
          failed: (notice) => {
            failedNotice = notice;
          },
          close: () => {},
        });
        if (outcome === "played") return;
        if (outcome === "cancelled") {
          setStatus((current) => (current.kind === "list" ? current : { kind: "list" }));
          return;
        }
        lastNotice = failedNotice;
      }
      setStatus({ kind: "list", ...(lastNotice ? { notice: lastNotice } : {}) });
    })();
  }, [openingQueue]);
  const playNow = () => {
    if (!top || status.kind !== "finding") return;
    setStatus({
      kind: "opening",
      candidate: top,
      queue: candidates,
      title: autoplayTitle(top, 0, names),
    });
  };
  return {
    // What to show in place of the list, or null for the list.
    screen: enabled && status.kind !== "list" ? status : null,
    // Why the list is showing after all.
    notice: enabled && status.kind === "list" ? status.notice : undefined,
    playNow,
    // "Choose myself" and Cancel: the user is choosing, so the profile
    // stands down, and what it was opening stops.
    chooseMyself: () => {
      cancelOpening();
      setStatus({ kind: "list" });
    },
  };
}

// An addon's answer. Once it has streams, and others do too, it's a toggle
// that keeps only its streams (with any other chosen).
function SourceStatus({
  source,
  filter,
}: {
  source: StreamSource;
  filter?: SourceFilter | undefined;
}) {
  const { name } = source;
  const count = source.streams?.length ?? 0;
  const chosen = filter?.chosen.includes(source.key) ?? false;
  const content = (
    <>
      {source.status === "pending" && <Spinner className="size-4 text-muted-foreground" />}
      {source.status === "success" && (
        <Check aria-hidden className={cn("size-4", chosen ? "text-current" : "text-sun-ink")} />
      )}
      {source.status === "error" && (
        <AlertCircle aria-hidden className="size-4 text-destructive-foreground" />
      )}
      <span className="font-medium">{name}</span>
      <span className={cn("pe-1.5", chosen ? "opacity-75" : "text-muted-foreground")}>
        {source.status === "pending"
          ? t("Asking…")
          : source.status === "success"
            ? tn(count, "{count} stream", "{count} streams", { count })
            : source.error?.message}
      </span>
    </>
  );
  return (
    <li
      aria-label={name}
      className={cn(
        "flex h-9 shrink-0 items-center gap-2 rounded-full border bg-card text-sm whitespace-nowrap",
        filter ? "p-0" : "ps-3 pe-1.5",
        chosen && "border-foreground bg-foreground text-background",
      )}
    >
      {filter ? (
        <button
          type="button"
          aria-pressed={chosen}
          title={chosen ? t("Show every addon’s streams") : t("Only {name}’s streams", { name })}
          onClick={() => filter.toggle(source.key)}
          className="flex h-full cursor-pointer items-center gap-2 rounded-full ps-3 pe-1.5 outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {content}
        </button>
      ) : (
        content
      )}
      {source.status === "error" && (
        <Button size="sm" variant="ghost" className="rounded-full" onClick={source.retry}>
          {t("Try again")}
        </Button>
      )}
    </li>
  );
}
