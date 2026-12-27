import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useLocation } from "@tanstack/react-router";
import { ListVideo } from "lucide-react";
import { useCallback, useState, type ReactNode } from "react";

import { LandscapeCard, PosterCard } from "@/components/media/cards";
import { PosterGrid } from "@/components/media/poster-grid";
import { Row } from "@/components/media/row";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  ResponsiveMenu,
  ResponsiveMenuRadioGroup,
  ResponsiveMenuRadioItem,
} from "@/components/ui/responsive-menu";
import { ResponsiveSelect } from "@/components/ui/responsive-select";
import { Spinner } from "@/components/ui/spinner";
import {
  isPlayableStream,
  streamKey,
  useChannelCatalogs,
  useNowPlayingChannel,
  usePlayAddonChannel,
  useSwitchStream,
  type AddonChannelPlayer,
  type ChannelCatalog,
  type NowPlayingChannel,
} from "@/lib/addon-channels";
import {
  catalogPagesQuery,
  catalogQuery,
  type Extra,
  type MetaPreview,
} from "@/lib/addon-protocol";
import { canPage, catalogFilter } from "@/lib/browse";
import { t } from "@/lib/i18n";
import { useStreamAddons, useStreams } from "@/lib/streams";

// Addons' live channels on Live TV (ADR-0071): a rail for each "tv" catalog,
// with the genre and search it takes. Nothing for a kids profile or without
// such an addon.
export function AddonChannels({ profileId }: { profileId: number }) {
  const catalogs = useChannelCatalogs(profileId);
  const player = usePlayAddonChannel(profileId);
  if (catalogs.length === 0) return null;
  return (
    <div className="flex flex-col gap-4 pb-4">
      {catalogs.map((source) => (
        <CatalogChannels key={source.ref} source={source} player={player} />
      ))}
    </div>
  );
}

// One catalog. A catalog that pages can be opened in full as a grid; a
// search's answer is one page, so it stays a rail.
function CatalogChannels({
  source,
  player,
}: {
  source: ChannelCatalog;
  player: AddonChannelPlayer;
}) {
  const { catalog, title } = source;
  const filter = catalogFilter(catalog);
  const searchable = catalog.extra.some((extra) => extra.name === "search");
  const [chosen, setChosen] = useState("");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [all, setAll] = useState(false);
  const genre = chosen || (filter?.required ? (filter.options[0] ?? "") : "");
  const extra: Extra = { ...(genre ? { genre } : {}), ...(search ? { search } : {}) };
  const expandable = canPage(catalog) && !search;

  const controls = (
    <div className="flex flex-wrap items-center justify-end gap-2">
      {searchable && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(typed.trim());
          }}
        >
          <Input
            type="search"
            aria-label={t("Search {name}", { name: title })}
            placeholder={t("Search")}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
              // Clearing the field brings the whole catalog back at once.
              if (!event.target.value) setSearch("");
            }}
            className="w-44"
          />
        </form>
      )}
      {filter && (
        <ResponsiveSelect
          aria-label={t("Genre, {name}", { name: title })}
          items={[
            ...(filter.required ? [] : [{ value: "", label: t("All genres") }]),
            ...filter.options.map((option) => ({ value: option, label: option })),
          ]}
          value={genre}
          onValueChange={(next) => setChosen(next ?? "")}
          className="w-40"
        />
      )}
      {expandable && (
        <Button variant="ghost" size="sm" onClick={() => setAll(!all)}>
          {all ? t("Show less") : t("Show all")}
        </Button>
      )}
    </div>
  );
  const props = { source, extra, player, controls };
  return all && expandable ? <ChannelGrid {...props} /> : <ChannelRail {...props} />;
}

type ListProps = {
  source: ChannelCatalog;
  extra: Extra;
  player: AddonChannelPlayer;
  controls: ReactNode;
};

function ChannelRail({ source: { addon, catalog, title }, extra, player, controls }: ListProps) {
  const query = useQuery(catalogQuery(addon.url, catalog.type, catalog.id, extra));
  const metas = unique(query.data?.metas ?? []);
  return (
    <div>
      <Row
        title={title}
        action={controls}
        items={metas}
        getKey={(meta) => meta.id}
        card={shapeOf}
        renderItem={(meta) => <ChannelCard meta={meta} player={player} />}
      />
      <Status
        pending={query.isPending}
        failed={query.isError && !query.data}
        empty={metas.length === 0}
        retry={() => void query.refetch()}
      />
    </div>
  );
}

function ChannelGrid({ source: { addon, catalog, title }, extra, player, controls }: ListProps) {
  const pages = useInfiniteQuery(
    catalogPagesQuery(addon.url, catalog.type, catalog.id, { extra, paged: true }),
  );
  const metas = unique(pages.data?.pages.flatMap((page) => page.metas) ?? []);
  const { hasNextPage, isFetchingNextPage, fetchNextPage } = pages;
  const loadMore = useCallback(() => {
    if (hasNextPage && !isFetchingNextPage) void fetchNextPage();
  }, [hasNextPage, isFetchingNextPage, fetchNextPage]);
  return (
    <section aria-label={title} className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-4 px-page">
        <h2 className="type-row">{title}</h2>
        {controls}
      </div>
      <PosterGrid
        label={title}
        items={metas}
        getKey={(meta) => meta.id}
        renderItem={(meta) => <ChannelCard meta={meta} player={player} poster />}
        onEndReached={loadMore}
      />
      <Status
        pending={pages.isPending || isFetchingNextPage}
        failed={pages.isError}
        empty={metas.length === 0}
        retry={() => void (pages.data ? fetchNextPage() : pages.refetch())}
      />
    </section>
  );
}

// Addons repeat channels across pages and within one.
const unique = (metas: MetaPreview[]) => [
  ...new Map(metas.map((meta) => [meta.id, meta])).values(),
];

const shapeOf = (meta: MetaPreview) => (meta.posterShape === "landscape" ? "landscape" : "poster");

// A grid's cards are all posters, so its rows stay even.
function ChannelCard({
  meta,
  player,
  poster = false,
}: {
  meta: MetaPreview;
  player: AddonChannelPlayer;
  poster?: boolean;
}) {
  const Card = !poster && shapeOf(meta) === "landscape" ? LandscapeCard : PosterCard;
  return (
    <Card
      title={meta.name}
      meta={player.opening === meta.id ? t("Opening…") : undefined}
      src={meta.poster}
      onClick={() => void player.play(meta)}
    />
  );
}

function Status({
  pending,
  failed,
  empty,
  retry,
}: {
  pending: boolean;
  failed: boolean;
  empty: boolean;
  retry: () => void;
}) {
  if (pending) return <Spinner aria-label={t("Loading")} className="mx-page" />;
  if (failed) {
    return (
      <p className="flex items-center gap-3 px-page text-muted-foreground">
        {t("Couldn’t load these channels.")}
        <Button variant="outline" size="sm" onClick={retry}>
          {t("Try again")}
        </Button>
      </p>
    );
  }
  if (empty) return <p className="px-page text-muted-foreground">{t("No channels here.")}</p>;
  return null;
}

// The player's menu of a channel's other streams; nothing when it has one.
export function AddonStreamMenu() {
  const channel = useNowPlayingChannel();
  return channel ? <StreamChoices channel={channel} /> : null;
}

function StreamChoices({ channel }: { channel: NowPlayingChannel }) {
  const { addons } = useStreamAddons(channel.profileId);
  const sources = useStreams(addons, channel.type, channel.id);
  const playing = useLocation({ select: (location) => location.state.player?.source });
  const switchTo = useSwitchStream(channel, playing);
  // Names only: a stream's link never shows.
  const choices = sources.flatMap((source) =>
    (source.streams ?? []).filter(isPlayableStream).map((stream, index) => ({
      stream,
      label: `${source.name} · ${stream.name?.split("\n")[0] ?? t("Stream {number}", { number: index + 1 })}`,
    })),
  );
  if (choices.length < 2) return null;
  const current = streamKey(channel.stream);
  return (
    <ResponsiveMenu
      label={t("Streams")}
      header={t("Streams")}
      align="end"
      side="top"
      trigger={{
        render: <Button variant="ghost" size="icon" aria-label={t("Streams")} />,
        children: <ListVideo />,
      }}
    >
      <ResponsiveMenuRadioGroup
        value={choices.findIndex(({ stream }) => streamKey(stream) === current)}
        onValueChange={(value) => {
          const choice = typeof value === "number" ? choices[value] : undefined;
          if (choice && streamKey(choice.stream) !== current) void switchTo(choice.stream);
        }}
      >
        {choices.map((choice, index) => (
          // oxlint-disable-next-line react/no-array-index-key -- the list only grows at its end
          <ResponsiveMenuRadioItem key={index} value={index}>
            {choice.label}
          </ResponsiveMenuRadioItem>
        ))}
      </ResponsiveMenuRadioGroup>
    </ResponsiveMenu>
  );
}
