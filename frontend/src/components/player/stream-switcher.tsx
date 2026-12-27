import { useQuery } from "@tanstack/react-query";
import { AlertCircle, Download, Users } from "lucide-react";

import type { Watching } from "@bindings/playback";
import { Connection } from "@bindings/syncer";
import { BottomSheet, BottomSheetTitle } from "@/components/ui/bottom-sheet";
import { Spinner } from "@/components/ui/spinner";
import {
  Sheet,
  SheetDescription,
  SheetHeader,
  SheetPopup,
  SheetTitle,
} from "@/components/ui/sheet";
import { StreamList } from "@/components/streams/stream-list";
import { useStreamChoices } from "@/components/streams/stream-choices";
import { StreamsSummary, usePlayKey } from "@/components/streams/streams-page";
import { filteredListProps } from "@/components/streams/stream-toolbar";
import type { Stream } from "@/lib/addon-protocol";
import { formatBytes, playableQuery, type Playable } from "@/lib/downloads";
import { t } from "@/lib/i18n";
import { sharedStreamLabel, type SharedStream } from "@/lib/party";
import { useCompactShell } from "@/lib/shell-mode";
import { cn } from "@/lib/utils";
import { useConnection } from "@/lib/sync";
import type { Candidate } from "@/lib/ranking";
import { attempts, sameStream, type ResolveOptions } from "@/lib/resolve";

// Asks a stream's source (an addon, a plugin) again for a fresh link.
export type Refresh = ResolveOptions["refresh"];

// The opening/error status line shown in the stream switcher and the
// episodes sheet's stream view.
export function StreamStatus({
  status,
}: {
  status: { text: string; failed?: string } | undefined;
}) {
  return (
    <div aria-live="polite">
      {status &&
        (status.failed ? (
          <div role="alert" className="flex items-start gap-2 text-body">
            <AlertCircle
              aria-hidden
              className="mt-0.5 size-4 shrink-0 text-destructive-foreground"
            />
            <p>
              {status.text && <span className="font-medium">{status.text} </span>}
              <span className="text-muted-foreground">{status.failed}</span>
            </p>
          </div>
        ) : (
          <p className="flex items-center gap-2 text-body">
            <Spinner className="size-3.5" />
            {status.text}
          </p>
        ))}
    </div>
  );
}

// The stream switcher (#68, F24): the picker's ranked streams for the film
// or episode playing, in a panel over the video, with the one playing
// marked. Picking one hands it to the player, which plays it from where
// this one is. The addons are asked while it's open (usually answered from
// the picker's cache), and closing it aborts what's still out, as leaving
// the picker does. A finished download of the video (ADR-0064) leads the
// list as "Downloaded"; offline it is all the list has.
export function StreamSwitcher({
  open,
  onOpenChange,
  watching,
  title,
  playing,
  playingDownload,
  shared,
  playingShared = false,
  status,
  onPick,
  onPickDownload,
  onPickShared,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  watching: Watching;
  // The heading's title, for ranking until the details come.
  title: string;
  // The addon's stream playing now.
  playing: Stream | undefined;
  // Whether it's the downloaded copy playing.
  playingDownload: boolean;
  // The watch party host's shared link, when one is shared.
  shared?: SharedStream | undefined;
  // Whether it's the host's shared link playing.
  playingShared?: boolean;
  // The stream being opened, or why the last pick couldn't be.
  status: { text: string; failed?: string } | undefined;
  onPick: (candidate: Candidate, names: ReadonlyMap<string, string>, refresh: Refresh) => void;
  onPickDownload: (playable: Playable) => void;
  onPickShared?: (shared: SharedStream) => void;
}) {
  const compact = useCompactShell();
  const statusLine = <StreamStatus status={status} />;
  const content = (
    <StreamChoices
      profileId={watching.profileId}
      contentType={watching.contentType}
      contentId={watching.contentId}
      videoId={watching.videoId}
      title={title || (watching.title ?? "")}
      playing={playing}
      playingDownload={playingDownload}
      shared={shared}
      playingShared={playingShared}
      onPick={onPick}
      onPickDownload={onPickDownload}
      onPickShared={onPickShared}
    />
  );

  if (compact) {
    return (
      <BottomSheet
        open={open}
        onOpenChange={onOpenChange}
        label={t("Streams")}
        header={
          <>
            <BottomSheetTitle>{t("Streams")}</BottomSheetTitle>
            <p className="px-5 pb-3 text-center text-small text-muted-foreground">
              {t("Another stream plays from where this one is.")}
            </p>
            {status && <div className="px-5 pb-3">{statusLine}</div>}
          </>
        }
        className="dark h-[min(44rem,85dvh)] max-h-none text-foreground [--spacing-page:--spacing(3)]"
      >
        <div className="flex h-full min-h-0 flex-col">{content}</div>
      </BottomSheet>
    );
  }

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetPopup
        side="right"
        className="dark max-w-lg text-foreground [--spacing-page:--spacing(3)]"
      >
        <SheetHeader className="px-6 pb-3">
          <SheetTitle>{t("Streams")}</SheetTitle>
          <SheetDescription>{t("Another stream plays from where this one is.")}</SheetDescription>
          {statusLine}
        </SheetHeader>
        {content}
      </SheetPopup>
    </Sheet>
  );
}

// Mounted only while the panel is open: the downloaded copy, if there is
// one, then the addons' streams, which need a connection. Shared by the
// stream switcher and the episodes sheet's per-episode stream drill-down.
export function StreamChoices({
  profileId,
  contentType,
  contentId,
  videoId,
  title,
  playing,
  playingDownload = false,
  shared,
  playingShared = false,
  onPick,
  onPickDownload,
  onPickShared,
}: {
  profileId: number;
  contentType: string;
  contentId: string;
  videoId: string;
  title: string;
  playing?: Stream | undefined;
  playingDownload?: boolean;
  shared?: SharedStream | undefined;
  playingShared?: boolean;
  onPick: (candidate: Candidate, names: ReadonlyMap<string, string>, refresh: Refresh) => void;
  onPickDownload: (playable: Playable) => void;
  onPickShared?: ((shared: SharedStream) => void) | undefined;
}) {
  const offline = useConnection() === Connection.Offline;
  const local = useQuery(playableQuery(profileId, videoId)).data;
  return (
    <>
      {shared && onPickShared && !offline && (
        <SharedStreamRow shared={shared} playing={playingShared} onPick={onPickShared} />
      )}
      {local && (
        <DownloadedCopy playable={local} playing={playingDownload} onPick={onPickDownload} />
      )}
      {offline ? (
        <p className="px-6 py-4 text-body text-muted-foreground">
          {t("Other streams need a connection.")}
        </p>
      ) : (
        <Streams
          profileId={profileId}
          contentType={contentType}
          contentId={contentId}
          videoId={videoId}
          title={title}
          playing={playing}
          onPick={onPick}
        />
      )}
    </>
  );
}

// The watch party host's shared link, as a row ahead of the list.
function SharedStreamRow({
  shared,
  playing,
  onPick,
}: {
  shared: SharedStream;
  playing: boolean;
  onPick: (shared: SharedStream) => void;
}) {
  const detail =
    [shared.name, shared.filename, shared.videoSize > 0 ? formatBytes(shared.videoSize) : ""]
      .filter(Boolean)
      .join(" · ") || t("Shared by the host");
  return (
    <div className="px-6 pb-3">
      <button
        type="button"
        onClick={() => onPick(shared)}
        aria-current={playing ? "true" : undefined}
        className={cn(
          "flex w-full items-center gap-3 rounded-2xl border border-sun/30 bg-sun/10 px-4 py-3 text-left transition-colors hover:bg-sun/15 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          playing && "border-sun/60",
        )}
      >
        <Users aria-hidden className="size-4 shrink-0 text-sun-ink" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">{sharedStreamLabel(shared)}</span>
          <span className="truncate text-small text-muted-foreground">{detail}</span>
        </span>
        {playing && <span className="text-small text-muted-foreground">{t("Playing")}</span>}
      </button>
    </div>
  );
}

// The local copy, as a row ahead of the list.
function DownloadedCopy({
  playable,
  playing,
  onPick,
}: {
  playable: Playable;
  playing: boolean;
  onPick: (playable: Playable) => void;
}) {
  const { download } = playable;
  const detail = [download.resolution, download.streamName, formatBytes(download.total)]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="px-6 pb-3">
      <button
        type="button"
        onClick={() => onPick(playable)}
        aria-current={playing ? "true" : undefined}
        className={cn(
          "flex w-full items-center gap-3 rounded-2xl border border-border bg-card/60 px-4 py-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
          playing && "border-foreground/40",
        )}
      >
        <Download aria-hidden className="size-4 shrink-0 text-muted-foreground" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="font-medium">{t("Downloaded")}</span>
          {detail && <span className="truncate text-small text-muted-foreground">{detail}</span>}
        </span>
        {playing && <span className="text-small text-muted-foreground">{t("Playing")}</span>}
      </button>
    </div>
  );
}

// The addons' ranked streams.
function Streams({
  profileId,
  contentType,
  contentId,
  videoId,
  title,
  playing,
  onPick,
}: {
  profileId: number;
  contentType: string;
  contentId: string;
  videoId: string;
  title: string;
  playing: Stream | undefined;
  onPick: (candidate: Candidate, names: ReadonlyMap<string, string>, refresh: Refresh) => void;
}) {
  const {
    loading,
    sources,
    names,
    view,
    ranked,
    pin,
    rows,
    toggleGroup,
    refresh,
    usual,
    filtering,
    sourceFilter,
  } = useStreamChoices(profileId, contentType, contentId, videoId, title);
  const pick = (candidate: Candidate) => {
    pin();
    onPick(candidate, names, refresh);
  };
  usePlayKey(view.top, pick);
  const isPlaying = (candidate: Candidate) =>
    playing !== undefined && attempts(candidate).some(({ stream }) => sameStream(stream, playing));

  if (sources.length === 0) {
    return (
      <div className="flex justify-center px-6 py-12 text-center text-body text-muted-foreground">
        {loading ? (
          <Spinner className="size-6" />
        ) : (
          t("None of your enabled addons serves streams for this.")
        )}
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pb-6">
      <StreamsSummary
        sources={sources}
        loading={loading}
        total={ranked.total}
        shown={view.total}
        filter={sourceFilter}
      />
      <StreamList
        rows={rows}
        names={names}
        onNavigate={pin}
        onPick={pick}
        onToggleGroup={toggleGroup}
        playing={isPlaying}
        usual={usual}
        panel
        {...filteredListProps(filtering, view, { stacked: true })}
      />
    </div>
  );
}
