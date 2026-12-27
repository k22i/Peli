import type { HistoryState } from "@tanstack/react-router";
import { useEffect, useRef, useState, type CSSProperties } from "react";

import { partyDockWidth } from "@/components/party/party-dock";
import type { NextUp } from "@/components/player/use-next-up";
import { feature } from "@/lib/features";
import {
  noticeText,
  Party,
  partyMedia,
  samePartyEpisode,
  sharedStream,
  useParty,
  usePartyChat,
  usePartyNotices,
  useWatchWithParty,
} from "@/lib/party";
import { Player } from "@/lib/player";
import { tmdbRef, useTmdbId, useTmdbImdbId } from "@/lib/tmdb";

// A watch party (ADR-0051): Go follows the player and keeps it in step;
// this screen says what it plays (as the party names it), shows the party's
// line at the top, and offers to follow the party when it watches something
// else.
export function usePlayerParty({
  playing,
  heading,
  torrent,
  downloaded,
  failed,
  mini,
  nextUp: { meta, next },
}: {
  playing: HistoryState["player"];
  // What the OS's media controls name, and the party does.
  heading: { title: string; subtitle: string };
  torrent: boolean;
  downloaded: boolean;
  failed: boolean;
  mini: boolean;
  nextUp: NextUp;
}) {
  const watching = playing?.watching;
  const partyState = useParty();
  const party = partyState?.party ?? undefined;
  // The party's reactions sit in the chrome, a row above the seek bar, while a
  // party runs and the picture has room for it: the mini player keeps its few
  // controls as they are.
  const reactionRow = party !== undefined && !mini;
  const partyChat = usePartyChat();
  // Cross-catalog id bridge for watch parties: only hits TMDB (from cache or
  // API when a key is set) if a tmdb: title lacks an IMDb id, or an active
  // party uses a tmdb: id while this player has only an IMDb id.
  const bridgeRef = watching ? tmdbRef(watching.contentType, watching.contentId, meta) : undefined;
  const needImdb =
    watching !== undefined &&
    bridgeRef !== undefined &&
    "tmdb" in bridgeRef &&
    !watching.ids?.["imdb"] &&
    meta?.["imdb_id"] === undefined &&
    !/^tt\d+(?::|$)/i.test(watching.videoId);
  const resolvedImdb = useTmdbImdbId(needImdb ? bridgeRef : undefined);
  const needTmdb =
    watching !== undefined &&
    party !== undefined &&
    /^tmdb:\d+$/i.test(party.media.id) &&
    bridgeRef !== undefined &&
    "imdb" in bridgeRef &&
    !watching.ids?.["tmdb"];
  const resolvedTmdb = useTmdbId(needTmdb ? bridgeRef : undefined);
  const media = watching
    ? partyMedia(watching, heading, meta, playing?.stream, {
        party,
        imdbId: resolvedImdb,
        tmdbId: resolvedTmdb?.tmdb,
      })
    : undefined;
  const shared =
    playing?.source && !torrent && !downloaded
      ? sharedStream(playing.source, playing.stream)
      : undefined;
  const partyShared =
    party && !party.isHost && (party.watching || failed) ? (party.shared ?? undefined) : undefined;
  const mediaKey = media
    ? [
        media.type,
        media.id,
        media.videoId,
        media.season,
        media.episode,
        media.source?.infoHash,
        media.source?.filename,
        media.poster,
      ].join("|")
    : "";
  useEffect(() => {
    if (media && feature("party")) Party.Watch(media, shared ?? null).catch(() => {});
    // oxlint-disable-next-line react/exhaustive-deps -- once per file and stream
  }, [mediaKey, shared?.url]);
  const [partyNotice, setPartyNotice] = useState<string>();
  useEffect(() => {
    if (!partyNotice) return undefined;
    const timer = setTimeout(() => setPartyNotice(undefined), 3000);
    return () => clearTimeout(timer);
  }, [partyNotice]);
  usePartyNotices((said) => {
    // The party moving on is the prompt's to offer.
    if (said.kind === "media") return;
    const text = noticeText(said);
    if (text) setPartyNotice(text);
  });
  const watchWithParty = useWatchWithParty();
  const partyElsewhere = party && !party.watching && media ? party.media : undefined;
  const partyIsNext =
    partyElsewhere !== undefined &&
    meta !== undefined &&
    next !== undefined &&
    samePartyEpisode(partyElsewhere, meta, next, {
      imdbId: resolvedImdb,
      tmdbId: resolvedTmdb?.tmdb,
    });

  return {
    partyState,
    party,
    reactionRow,
    partyChat,
    media,
    shared,
    partyShared,
    partyNotice,
    watchWithParty,
    partyElsewhere,
    partyIsNext,
  };
}

export type PlayerParty = ReturnType<typeof usePlayerParty>;

// The docked party sits to the player's right: the root is narrowed by it,
// and so is the picture.
export function useDockInset(dockShown: boolean) {
  const dockRef = useRef<HTMLDivElement>(null);
  const dockStyle: CSSProperties & Record<`--${string}`, string> = {
    "--party-dock-w": dockShown ? partyDockWidth : "0px",
  };

  // The picture moves left by the dock's width (Go's margin is a share of the
  // window, so it also takes it again when the window changes); back to 0
  // when the dock goes: undocked, closed, the mini player, the page.
  useEffect(() => {
    if (!dockShown) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const apply = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const measured = dockRef.current?.getBoundingClientRect().width ?? 0;
        const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
        Player.SetVideoInset(Math.round(measured || parseFloat(partyDockWidth) * rem)).catch(
          () => {},
        );
      }, 100);
    };
    apply();
    window.addEventListener("resize", apply);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("resize", apply);
      Player.SetVideoInset(0).catch(() => {});
    };
  }, [dockShown]);
  return { dockRef, dockStyle };
}
