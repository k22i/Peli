import { Check, Ear, Eye, RotateCcw, X } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

import { Field, PanelSlider, Segmented, Stepper, Toggle } from "@/components/player/panel-controls";
import { Spinner } from "@/components/ui/spinner";
import { locale, t, tx } from "@/lib/i18n";
import { maxSubtitleDelay, trackLabel } from "@/lib/player";
import {
  isPictureSubtitle,
  isStyledSubtitle,
  isTextSubtitle,
  languageLabel,
  subtitleLanguage,
  syncSummary,
  textInstead,
  type AddonSubtitle,
  type SubtitleSync,
} from "@/lib/subtitles";
import { cn } from "@/lib/utils";
import type { Track } from "@bindings/playback";

// How text subtitles look: the profile's, as Go's SubtitleStyle.
export type SubtitleStyle = {
  font: string;
  size: number;
  color: string;
  edge: string;
  backdrop: number;
  lift: number;
  bold: boolean;
  override: boolean;
};

export const defaultSubtitleStyle: SubtitleStyle = {
  font: "sans",
  size: 100,
  color: "#FFFFFF",
  edge: "outline",
  backdrop: 60,
  lift: 0,
  bold: false,
  override: false,
};

export type PanelTab = "subtitles" | "audio" | "style" | "timing";

// Keeping the live style as the profile's: whether it differs from the saved
// one, and saving it. Settings has its own save, so doesn't pass this.
export type StyleSave = { unsaved: boolean; onSave: () => void };

// The main subtitles are pictures (a Blu-ray's or a DVD's track), which the
// style can't reach: the Style tab says so, and offers text subtitles in the
// same language when there are some.
type PictureNote = {
  language: string;
  instead?: { label: string; onPick: () => void } | undefined;
};

// One subtitle the user can pick: a track in the file, or an addon's file
// (added to the player when picked).
type Choice =
  | { kind: "track"; key: string; language: string; track: Track }
  | { kind: "addon"; key: string; language: string; subtitle: AddonSubtitle; number: number };

// The player's audio and subtitles, in one panel at the side of the video
//. Subtitles lists every subtitle there is, in the file and from
// addons, in one list grouped by language, with a row of languages to narrow
// it; Audio the file's audio tracks; Style how text subtitles look, with a
// live preview; Timing moves them earlier or later, by a ruler, by steps, or
// by ear: mark when a line is heard and when its subtitle shows, and the
// difference is taken off.
export function SubtitlePanel({
  open,
  tab,
  onTabChange,
  onClose,
  subtitleTracks,
  addedIds,
  subtitleId,
  onPickTrack,
  addonSubtitles,
  addonLoading,
  addonKey,
  loadingKey,
  onPickAddon,
  secondaryId,
  secondaryAddonKey,
  onPickSecondaryTrack,
  onPickSecondaryAddon,
  preferredLanguage,
  audioTracks,
  audioId,
  onPickAudio,
  style,
  onStyleChange,
  save,
  delay,
  onDelayChange,
  position,
  subtitleText,
  sync,
  onOriginalTiming,
}: {
  open: boolean;
  tab: PanelTab;
  onTabChange: (tab: PanelTab) => void;
  onClose: () => void;
  subtitleTracks: Track[];
  // Tracks that are addon files already added: listed as the addon's row.
  addedIds: ReadonlySet<number>;
  subtitleId: number;
  onPickTrack: (id: number) => void;
  addonSubtitles: AddonSubtitle[];
  addonLoading: boolean;
  addonKey: string | undefined;
  loadingKey: string | undefined;
  onPickAddon: (subtitle: AddonSubtitle) => void;
  // The second line (dual subtitles): its track, the addon file it came from,
  // and picking one (0 for none).
  secondaryId: number;
  secondaryAddonKey: string | undefined;
  onPickSecondaryTrack: (id: number) => void;
  onPickSecondaryAddon: (subtitle: AddonSubtitle) => void;
  preferredLanguage: string;
  audioTracks: Track[];
  audioId: number;
  onPickAudio: (id: number) => void;
  style: SubtitleStyle;
  onStyleChange: (style: SubtitleStyle) => void;
  save?: StyleSave;
  delay: number;
  onDelayChange: (delay: number) => void;
  position: number;
  subtitleText: string;
  // How the addon subtitles showing were lined up with the video, and
  // going back to the addon's own timing (only once they were moved).
  sync?: SubtitleSync | undefined;
  onOriginalTiming?: (() => void) | undefined;
}) {
  const panel = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (!open) return undefined;
    const frame = requestAnimationFrame(() =>
      panel.current?.querySelector<HTMLElement>("[data-autofocus]")?.focus({ preventScroll: true }),
    );
    return () => cancelAnimationFrame(frame);
  }, [open]);
  if (!open) return null;

  const mainTrack = addedIds.has(subtitleId)
    ? undefined
    : subtitleTracks.find((track) => track.id === subtitleId);
  const picture = mainTrack && isPictureSubtitle(mainTrack) ? mainTrack : undefined;
  const instead = picture && textInstead(picture, subtitleTracks, addonSubtitles);
  const pictureNote: PictureNote | undefined = picture && {
    language: languageLabel(subtitleLanguage(picture.lang ?? "").language),
    instead:
      instead &&
      ("track" in instead
        ? {
            label: addedIds.has(instead.track.id)
              ? t("Use the added text subtitles")
              : t("Use the text track in this file"),
            onPick: () => onPickTrack(instead.track.id),
          }
        : {
            label: instead.addon.addon
              ? t("Use {addon}’s text subtitles", { addon: instead.addon.addon })
              : t("Use an addon’s text subtitles"),
            onPick: () => onPickAddon(instead.addon),
          }),
  };

  const tabs: { id: PanelTab; label: string }[] = [
    { id: "subtitles", label: t("Subtitles") },
    ...(audioTracks.length > 1 ? [{ id: "audio" as const, label: t("Audio") }] : []),
    { id: "style", label: t("Style") },
    { id: "timing", label: t("Timing") },
  ];

  return (
    <dialog
      ref={panel}
      open
      aria-label={t("Audio and subtitles")}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          onClose();
        }
      }}
      className="dark absolute inset-y-3 start-auto end-3 z-20 m-0 flex h-auto w-[min(25rem,calc(100%-1.5rem))] max-w-none border-0 p-0 flex-col overflow-hidden rounded-[1.75rem] bg-[rgb(18_16_14/0.86)] text-foreground shadow-[0_30px_80px_-20px_rgb(0_0_0/0.8)] ring-1 ring-white/10 backdrop-blur-3xl backdrop-saturate-150 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-right-6 motion-safe:duration-300"
    >
      <header className="flex items-center gap-2 px-4 pt-4 pb-3">
        <div
          role="tablist"
          aria-label={t("Panel")}
          className="flex flex-1 gap-0.5 rounded-full bg-white/7 p-0.5"
        >
          {tabs.map((each) => (
            <button
              key={each.id}
              type="button"
              role="tab"
              aria-selected={tab === each.id}
              data-autofocus={tab === each.id || undefined}
              onClick={() => onTabChange(each.id)}
              className={cn(
                "h-8 flex-1 rounded-full text-small font-[600] outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                tab === each.id ? "bg-white text-black" : "text-white/65 hover:text-white",
              )}
            >
              {each.label}
            </button>
          ))}
        </div>
        <button
          type="button"
          aria-label={t("Close")}
          onClick={onClose}
          className="grid size-9 shrink-0 place-items-center rounded-full text-white/70 outline-none hover:bg-white/10 hover:text-white focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-4.5"
        >
          <X />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {tab === "subtitles" && (
          <SubtitlesTab
            subtitleTracks={subtitleTracks}
            addedIds={addedIds}
            subtitleId={subtitleId}
            onPickTrack={onPickTrack}
            addonSubtitles={addonSubtitles}
            addonLoading={addonLoading}
            addonKey={addonKey}
            loadingKey={loadingKey}
            onPickAddon={onPickAddon}
            secondaryId={secondaryId}
            secondaryAddonKey={secondaryAddonKey}
            onPickSecondaryTrack={onPickSecondaryTrack}
            onPickSecondaryAddon={onPickSecondaryAddon}
            preferredLanguage={preferredLanguage}
            addonSynced={sync?.status === "synced"}
          />
        )}
        {tab === "audio" && (
          <AudioTab audioTracks={audioTracks} audioId={audioId} onPickAudio={onPickAudio} />
        )}
        {tab === "style" && (
          <StyleTab style={style} onStyleChange={onStyleChange} save={save} picture={pictureNote} />
        )}
        {tab === "timing" && (
          <TimingTab
            delay={delay}
            onDelayChange={onDelayChange}
            position={position}
            subtitleText={subtitleText}
            hasSubtitles={subtitleId > 0}
            sync={sync}
            onOriginalTiming={onOriginalTiming}
          />
        )}
      </div>
    </dialog>
  );
}

// --- Subtitles ------------------------------------------------------------

function SubtitlesTab({
  subtitleTracks,
  addedIds,
  subtitleId,
  onPickTrack,
  addonSubtitles,
  addonLoading,
  addonKey,
  loadingKey,
  onPickAddon,
  secondaryId,
  secondaryAddonKey,
  onPickSecondaryTrack,
  onPickSecondaryAddon,
  preferredLanguage,
  addonSynced,
}: {
  subtitleTracks: Track[];
  addedIds: ReadonlySet<number>;
  subtitleId: number;
  onPickTrack: (id: number) => void;
  addonSubtitles: AddonSubtitle[];
  addonLoading: boolean;
  addonKey: string | undefined;
  loadingKey: string | undefined;
  onPickAddon: (subtitle: AddonSubtitle) => void;
  secondaryId: number;
  secondaryAddonKey: string | undefined;
  onPickSecondaryTrack: (id: number) => void;
  onPickSecondaryAddon: (subtitle: AddonSubtitle) => void;
  preferredLanguage: string;
  // The addon file showing (addonKey) was moved to match the video.
  addonSynced: boolean;
}) {
  const choices: Choice[] = subtitleTracks
    .filter((track) => !addedIds.has(track.id))
    .map((track) => ({
      kind: "track" as const,
      key: `track:${track.id}`,
      language: subtitleLanguage(track.lang ?? "").language,
      track,
    }));
  const numbers = new Map<string, number>();
  for (const subtitle of addonSubtitles) {
    const number = (numbers.get(subtitle.language) ?? 0) + 1;
    numbers.set(subtitle.language, number);
    choices.push({
      kind: "addon",
      key: subtitle.key,
      language: subtitle.language,
      subtitle,
      number,
    });
  }

  // Languages: the profile's first, then by name; each with its count.
  const want = subtitleLanguage(preferredLanguage).code;
  const languages = [...new Set(choices.map((choice) => choice.language))].toSorted(
    (a, b) =>
      rankLanguage(a, want) - rankLanguage(b, want) ||
      languageLabel(a).localeCompare(languageLabel(b), locale()),
  );
  const [filter, setFilter] = useState<string>("all");
  const shownLanguages = filter === "all" ? languages : languages.filter((l) => l === filter);
  // Which line the list picks for: the main subtitles, or the second line
  // shown smaller above them. Only worth asking with something to pair.
  const [line, setLine] = useState<"main" | "second">("main");
  const second = line === "second" && choices.length > 1;
  const keyOf = (id: number, key: string | undefined) =>
    id === 0 ? "off" : (key ?? (addedIds.has(id) ? undefined : `track:${id}`));
  const mainKey = keyOf(subtitleId, addonKey);
  const selectedKey = second ? keyOf(secondaryId, secondaryAddonKey) : mainKey;
  // The second line can't repeat the main one, or be pictures.
  const whyNot = (choice: Choice): string | undefined => {
    if (!second) return undefined;
    if (choice.key === mainKey) return t("Showing as the main subtitles");
    if (choice.kind === "track" && !isTextSubtitle(choice.track))
      return t("Pictures can’t be shown as a second line");
    return undefined;
  };

  return (
    <div className="flex flex-col pb-4">
      {choices.length > 1 && (
        <div className="flex flex-col gap-2 px-4 pb-2">
          <Segmented
            label={t("Subtitle line")}
            value={line}
            onChange={(next) => setLine(next === "second" ? "second" : "main")}
            options={[
              { value: "main", name: t("Main") },
              { value: "second", name: t("Second line") },
            ]}
          />
          {second && (
            <p className="px-1 text-tiny leading-snug text-white/50">
              {t("A second language, smaller, above the main subtitles. Shift+C changes it.")}
            </p>
          )}
        </div>
      )}
      <div className="px-4">
        <ChoiceRow
          selected={selectedKey === "off"}
          onPick={() => (second ? onPickSecondaryTrack(0) : onPickTrack(0))}
          title={t("Off")}
          detail={second ? t("No second line") : t("No subtitles, except forced ones")}
        />
      </div>
      {languages.length > 1 && (
        <fieldset className="no-scrollbar sticky top-0 z-10 flex min-w-0 gap-1.5 overflow-x-auto border-0 bg-[rgb(18_16_14/0.92)] px-4 py-3 backdrop-blur-xl">
          <legend className="sr-only">{t("Languages")}</legend>
          <LanguageChip active={filter === "all"} onClick={() => setFilter("all")}>
            {tx("All {count}", {
              count: <span className="tnum opacity-60">{choices.length}</span>,
            })}
          </LanguageChip>
          {languages.map((language) => (
            <LanguageChip
              key={language}
              active={filter === language}
              onClick={() => setFilter(language)}
            >
              {languageLabel(language)}{" "}
              <span className="tnum opacity-60">
                {choices.filter((choice) => choice.language === language).length}
              </span>
            </LanguageChip>
          ))}
        </fieldset>
      )}
      {shownLanguages.map((language) => (
        <section key={language} aria-label={languageLabel(language)} className="px-4 pt-2">
          <h3 className="px-2 pt-2 pb-1.5 font-display text-[1.375rem] leading-none">
            {languageLabel(language)}
          </h3>
          <ul className="flex flex-col">
            {choices
              .filter((choice) => choice.language === language)
              .map((choice) => (
                <li key={choice.key}>
                  {choice.kind === "track" ? (
                    <TrackRow
                      track={choice.track}
                      selected={selectedKey === choice.key}
                      disabledWhy={whyNot(choice)}
                      onPick={() =>
                        second
                          ? onPickSecondaryTrack(choice.track.id)
                          : onPickTrack(choice.track.id)
                      }
                    />
                  ) : (
                    <ChoiceRow
                      selected={selectedKey === choice.key}
                      loading={loadingKey === choice.key}
                      disabled={whyNot(choice) !== undefined}
                      onPick={() =>
                        second
                          ? onPickSecondaryAddon(choice.subtitle)
                          : onPickAddon(choice.subtitle)
                      }
                      title={choice.subtitle.name || `${languageLabel(language)} ${choice.number}`}
                      detail={
                        addonSynced && !second && choice.key === addonKey ? (
                          <>
                            <Badge
                              title={t(
                                "Lined up with the subtitles this video comes with: see Timing",
                              )}
                            >
                              {t("Synced")}
                            </Badge>
                            <span className="truncate">{choice.subtitle.addon}</span>
                          </>
                        ) : (
                          (whyNot(choice) ?? choice.subtitle.addon)
                        )
                      }
                    />
                  )}
                </li>
              ))}
          </ul>
        </section>
      ))}
      {addonLoading && (
        <p className="flex items-center gap-2 px-6 pt-4 text-small text-white/55">
          <Spinner className="size-3.5" />
          {t("Asking your subtitle addons…")}
        </p>
      )}
      {choices.length === 0 && !addonLoading && (
        <p className="px-6 pt-4 text-small text-white/55">
          {t("This file has no subtitles, and none of your addons has any for it.")}
        </p>
      )}
    </div>
  );
}

// The profile's language first.
const rankLanguage = (language: string, want: string) =>
  want && subtitleLanguage(language).code === want ? 0 : 1;

function TrackRow({
  track,
  selected,
  disabledWhy,
  onPick,
}: {
  track: Track;
  selected: boolean;
  // Why this one can't be picked now, if it can't.
  disabledWhy?: string | undefined;
  onPick: () => void;
}) {
  const { name, detail } = trackLabel(track, { image: false });
  return (
    <ChoiceRow
      selected={selected}
      disabled={disabledWhy !== undefined}
      onPick={onPick}
      title={name}
      detail={
        <>
          <Badge>{t("In file")}</Badge>
          {isPictureSubtitle(track) && (
            <Badge
              title={t("A picture of the text, from a Blu-ray or DVD: your style can’t change it")}
            >
              {t("Image")}
            </Badge>
          )}
          {isStyledSubtitle(track) && (
            <Badge
              title={t(
                "Brings its own look: Restyle gives it your font, size, colour and edge, but coloured or italic words and on-screen signs stay as made",
              )}
            >
              {t("Styled")}
            </Badge>
          )}
          <span className="truncate">{disabledWhy ?? detail}</span>
        </>
      }
    />
  );
}

function Badge({ title, children }: { title?: string; children: ReactNode }) {
  return (
    <span
      title={title}
      className="shrink-0 rounded-[4px] bg-white/12 px-1.5 py-px text-[0.625rem] font-[700] tracking-[0.06em] text-white/75 uppercase"
    >
      {children}
    </span>
  );
}

function ChoiceRow({
  selected,
  loading = false,
  disabled = false,
  onPick,
  title,
  detail,
}: {
  selected: boolean;
  loading?: boolean;
  disabled?: boolean;
  onPick: () => void;
  title: ReactNode;
  detail?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onPick}
      className={cn(
        "group/choice flex w-full items-center gap-3 rounded-2xl px-2 py-2.5 text-start outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-45",
        selected ? "bg-white/9" : "enabled:hover:bg-white/5",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "grid size-5 shrink-0 place-items-center rounded-full transition-colors",
          selected ? "bg-sun text-sun-foreground" : "ring-1.5 ring-white/25 ring-inset",
        )}
      >
        {selected && <Check className="size-3" strokeWidth={3.5} />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="truncate text-[0.875rem] font-[580]">{title}</span>
        {detail && (
          <span className="flex min-w-0 items-center gap-1.5 text-tiny text-white/50">
            {detail}
          </span>
        )}
      </span>
      {loading && <Spinner className="size-4 shrink-0 text-white/60" />}
    </button>
  );
}

function LanguageChip({
  active,
  onClick,
  children,
}: {
  active: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={cn(
        "h-7.5 shrink-0 rounded-full px-3 text-small font-[560] whitespace-nowrap outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
        active
          ? "bg-white text-black"
          : "bg-white/8 text-white/75 hover:bg-white/14 hover:text-white",
      )}
    >
      {children}
    </button>
  );
}

// --- Audio ----------------------------------------------------------------

function AudioTab({
  audioTracks,
  audioId,
  onPickAudio,
}: {
  audioTracks: Track[];
  audioId: number;
  onPickAudio: (id: number) => void;
}) {
  return (
    <ul className="flex flex-col px-4 pb-4">
      {audioTracks.map((track) => {
        const { name, detail } = trackLabel(track);
        return (
          <li key={track.id}>
            <ChoiceRow
              selected={track.id === audioId}
              onPick={() => onPickAudio(track.id)}
              title={name}
              detail={detail}
            />
          </li>
        );
      })}
    </ul>
  );
}

// --- Style ----------------------------------------------------------------

const fontFamilies: { sans: string; serif: string; mono: string } & Record<string, string> = {
  sans: '"Helvetica Neue", "Segoe UI", system-ui, sans-serif',
  serif: 'Georgia, "Times New Roman", serif',
  mono: "Menlo, Consolas, ui-monospace, monospace",
};

const colors = [
  { value: "#FFFFFF", name: t("White") },
  { value: "#F4EFE7", name: t("Cream") },
  { value: "#FFE14D", name: t("Yellow") },
  { value: "#FFC46B", name: t("Amber") },
  { value: "#7FE3FF", name: t("Cyan") },
  { value: "#9BF0A7", name: t("Green") },
];

const edges = [
  { value: "none", name: t("None") },
  { value: "outline", name: t("Outline") },
  { value: "shadow", name: t("Shadow") },
  { value: "box", name: t("Box") },
];

// The sample line, drawn as the player will draw it, near enough.
export function subtitlePreviewStyle(style: SubtitleStyle, base = 17): CSSProperties {
  const edge: CSSProperties =
    style.edge === "outline"
      ? {
          textShadow: [
            "-1.5px -1.5px 0 #000",
            "1.5px -1.5px 0 #000",
            "-1.5px 1.5px 0 #000",
            "1.5px 1.5px 0 #000",
            "0 0 2px #000",
          ].join(", "),
        }
      : style.edge === "shadow"
        ? { textShadow: "0 0 1px rgb(0 0 0 / 0.6), 2px 2px 3px rgb(0 0 0 / 0.75)" }
        : style.edge === "box"
          ? {
              backgroundColor: `rgb(0 0 0 / ${style.backdrop / 100})`,
              padding: "0.1em 0.4em",
              boxDecorationBreak: "clone",
              WebkitBoxDecorationBreak: "clone",
            }
          : {};
  return {
    fontFamily: fontFamilies[style.font],
    fontSize: `${(base * style.size) / 100}px`,
    fontWeight: style.bold ? 700 : 500,
    color: style.color,
    lineHeight: 1.3,
    ...edge,
  };
}

// The style editor, for Settings too: the preview and every control.
export function SubtitleStyleEditor(props: {
  style: SubtitleStyle;
  onStyleChange: (style: SubtitleStyle) => void;
}) {
  return <StyleTab {...props} />;
}

const lineBreak = () => <br />;

function StyleTab({
  style,
  onStyleChange,
  save,
  picture,
}: {
  style: SubtitleStyle;
  onStyleChange: (style: SubtitleStyle) => void;
  save?: StyleSave | undefined;
  picture?: PictureNote | undefined;
}) {
  const set = (patch: Partial<SubtitleStyle>) => onStyleChange({ ...style, ...patch });
  const isDefault = JSON.stringify(style) === JSON.stringify(defaultSubtitleStyle);
  return (
    <div className="flex flex-col gap-6 px-5 pb-6">
      {/* The preview: a dusky frame with the line where the player puts it. */}
      <div
        aria-hidden
        className="relative aspect-video overflow-hidden rounded-2xl ring-1 ring-white/10"
        style={{
          backgroundImage: [
            "radial-gradient(70% 60% at 70% 30%, oklch(0.72 0.12 60), transparent 70%)",
            "radial-gradient(60% 70% at 20% 80%, oklch(0.4 0.08 250), transparent 70%)",
            "linear-gradient(170deg, oklch(0.55 0.08 40), oklch(0.18 0.03 260))",
          ].join(", "),
        }}
      >
        <p
          className="absolute inset-x-4 text-center text-balance"
          style={{ bottom: `${6 + style.lift * 0.9}%` }}
        >
          <span style={subtitlePreviewStyle(style)}>
            {tx("The light finds a way in,<br/>even through the smallest crack.", {
              br: lineBreak,
            })}
          </span>
        </p>
      </div>

      {picture && (
        <section
          aria-label={t("Picture subtitles")}
          className="flex flex-col gap-3 rounded-2xl bg-white/5 p-4 ring-1 ring-white/8"
        >
          <p className="text-small leading-snug text-white/75">
            {t(
              "These {language} subtitles are pictures, from the disc, so this style can’t change them. They show as they were made; only Position moves them.",
              { language: picture.language },
            )}
          </p>
          {picture.instead && (
            <button
              type="button"
              onClick={picture.instead.onPick}
              className="h-10 self-start rounded-full bg-white px-4 text-small font-[620] text-black outline-none transition-[background-color,scale] hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-ring motion-safe:active:scale-95"
            >
              {picture.instead.label}
            </button>
          )}
        </section>
      )}

      <Field label={t("Font")}>
        <Segmented
          label={t("Font")}
          value={style.font}
          onChange={(font) => set({ font })}
          options={[
            { value: "sans", name: t("Sans"), family: fontFamilies.sans },
            { value: "serif", name: t("Serif"), family: fontFamilies.serif },
            { value: "mono", name: t("Mono"), family: fontFamilies.mono },
          ]}
        />
      </Field>

      <Field label={t("Size")} value={t("{percent}%", { percent: style.size })}>
        <Stepper
          label={t("Size")}
          value={style.size}
          min={50}
          max={200}
          step={5}
          onChange={(size) => set({ size })}
        />
      </Field>

      <Field label={t("Colour")}>
        <div className="flex gap-2.5">
          {colors.map((color) => (
            <button
              key={color.value}
              type="button"
              aria-pressed={style.color === color.value}
              aria-label={color.name}
              title={color.name}
              onClick={() => set({ color: color.value })}
              className={cn(
                "size-8 rounded-full outline-none transition-[box-shadow,scale] focus-visible:ring-2 focus-visible:ring-ring motion-safe:active:scale-90",
                style.color === color.value
                  ? "shadow-[0_0_0_2px_rgb(18_16_14),0_0_0_4px_white]"
                  : "shadow-[inset_0_0_0_1px_rgb(0_0_0/0.25)]",
              )}
              style={{ backgroundColor: color.value }}
            />
          ))}
        </div>
      </Field>

      <Field label={t("Edge")}>
        <Segmented
          label={t("Edge")}
          value={style.edge}
          onChange={(edge) => set({ edge })}
          options={edges}
        />
      </Field>

      {style.edge === "box" && (
        <Field label={t("Box opacity")} value={t("{percent}%", { percent: style.backdrop })}>
          <PanelSlider
            label={t("Box opacity")}
            value={style.backdrop}
            min={0}
            max={100}
            step={5}
            onChange={(backdrop) => set({ backdrop })}
          />
        </Field>
      )}

      <Field
        label={t("Position")}
        value={style.lift === 0 ? t("Bottom") : t("Raised {percent}%", { percent: style.lift })}
      >
        <PanelSlider
          label={t("Raise subtitles")}
          value={style.lift}
          min={0}
          max={30}
          step={1}
          onChange={(lift) => set({ lift })}
        />
        {save && (
          <p className="text-tiny leading-snug text-white/50">
            {t(
              "R and Shift+R move them while you watch. They also rise on their own while the controls show, so this is for how you like them when the controls are away.",
            )}
          </p>
        )}
      </Field>

      <div className="flex flex-col divide-y divide-white/8 rounded-2xl bg-white/5">
        <Toggle label={t("Bold")} checked={style.bold} onChange={(bold) => set({ bold })} />
        <Toggle
          label={t("Restyle styled subtitles")}
          hint={t(
            "Anime and some films bring their own fonts and colours. On, they take yours. Image subtitles (from a disc) are pictures and stay as they are.",
          )}
          checked={style.override}
          onChange={(override) => set({ override })}
        />
      </div>

      {save && (
        <div className="flex flex-col gap-2 rounded-2xl bg-white/5 p-4">
          <button
            type="button"
            disabled={!save.unsaved}
            onClick={save.onSave}
            className="h-11 rounded-full bg-white text-[0.875rem] font-[620] text-black outline-none transition-[background-color,scale] hover:bg-white/90 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35 motion-safe:active:scale-95"
          >
            {t("Save as my style")}
          </button>
          <p className="text-center text-tiny leading-snug text-white/55">
            {save.unsaved
              ? t("Changes last until this video ends. Save them to use them everywhere.")
              : t("This is your saved style.")}
          </p>
        </div>
      )}

      <button
        type="button"
        disabled={isDefault}
        onClick={() => onStyleChange(defaultSubtitleStyle)}
        className="flex items-center justify-center gap-2 self-center rounded-full px-4 py-2 text-small font-[590] text-white/70 outline-none hover:bg-white/8 hover:text-white focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35 [&_svg]:size-3.5"
      >
        <RotateCcw />
        {t("Back to the default look")}
      </button>
    </div>
  );
}

// --- Timing ---------------------------------------------------------------

// A button's name inside a sentence.
const buttonName = (children: ReactNode) => <b className="text-white/80">{children}</b>;

// The ruler's reach either way; the steps and the keys go further.
const rulerReach = 5;

// A delay Go takes: within its reach, to the hundredth.
const clamp = (to: number) =>
  Math.max(-maxSubtitleDelay, Math.min(maxSubtitleDelay, Math.round(to * 100) / 100));

// "0.4", "1.0", "0.05": a delay's size, to the hundredth, one decimal at least.
const amount = (delay: number) => Math.abs(delay).toFixed(2).replace(/0$/, "");

// "+0.4 s", "−1.25 s", "0.0 s".
function signedSeconds(delay: number): string {
  if (Math.abs(delay) < 0.005) return t("0.0 s");
  return t("{seconds} s", { seconds: `${delay > 0 ? "+" : "−"}${amount(delay)}` });
}

function TimingTab({
  delay,
  onDelayChange,
  position,
  subtitleText,
  hasSubtitles,
  sync,
  onOriginalTiming,
}: {
  delay: number;
  onDelayChange: (delay: number) => void;
  position: number;
  subtitleText: string;
  hasSubtitles: boolean;
  sync?: SubtitleSync | undefined;
  onOriginalTiming?: (() => void) | undefined;
}) {
  const summary = syncSummary(sync);
  const nudge = (by: number) => onDelayChange(clamp(delay + by));
  // Sync by ear: when the line was heard, by the player's clock.
  const [heard, setHeard] = useState<number>();
  const [lastFix, setLastFix] = useState<number>();
  const markHeard = () => {
    setHeard(position);
    setLastFix(undefined);
  };
  const markSeen = () => {
    if (heard === undefined) return;
    // The subtitle came `late` seconds after the speech: show it that much
    // earlier. (Negative: it came first, show it later.)
    const late = position - heard;
    const fix = clamp(delay - late);
    onDelayChange(fix);
    setLastFix(fix - delay);
    setHeard(undefined);
  };
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat) return;
      const key = event.key.toLowerCase();
      if (key === "h") {
        event.preventDefault();
        markHeard();
      } else if (key === "j") {
        event.preventDefault();
        markSeen();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const inSync = Math.abs(delay) < 0.005;
  return (
    <div className="flex flex-col gap-6 px-5 pb-6">
      {/* What AutoSync did, here and never over the subtitles. The delay
          below adds to it. */}
      {summary && (
        <section
          aria-label={t("Automatic sync")}
          className="flex flex-col gap-2 rounded-2xl bg-white/5 p-4"
        >
          <h3 className="flex items-center gap-2 text-[0.875rem] font-[650] text-white">
            {summary.synced && (
              <Check aria-hidden className="size-4 shrink-0 text-[#7ee2a8]" strokeWidth={2.5} />
            )}
            {summary.title}
          </h3>
          <p className="text-tiny leading-snug text-white/60">{summary.detail}</p>
          {summary.synced && onOriginalTiming && (
            <button
              type="button"
              onClick={onOriginalTiming}
              className="flex h-9 items-center justify-center gap-1.5 self-start rounded-full bg-white/10 px-3.5 text-small font-[620] text-white outline-none transition-colors hover:bg-white/16 focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-3.5"
            >
              <RotateCcw aria-hidden />
              {t("Use original timing")}
            </button>
          )}
        </section>
      )}
      <div className="flex flex-col items-center gap-1 pt-2 text-center">
        <p
          aria-live="polite"
          className={cn(
            "font-display text-[3.75rem] leading-none tnum",
            inSync ? "text-white" : "text-[#ffc46b]",
          )}
        >
          {signedSeconds(delay)}
        </p>
        <p className="text-small text-white/60">
          {inSync
            ? t("Subtitles show when the file says")
            : delay > 0
              ? t("Subtitles show {seconds} s later", { seconds: amount(delay) })
              : t("Subtitles show {seconds} s earlier", { seconds: amount(delay) })}
        </p>
      </div>

      <div className="flex flex-col gap-2">
        <PanelSlider
          label={t("Subtitle timing")}
          value={Math.max(-rulerReach, Math.min(rulerReach, delay))}
          min={-rulerReach}
          max={rulerReach}
          step={0.05}
          center
          onChange={(to) => onDelayChange(clamp(to))}
        />
        <div aria-hidden className="flex justify-between text-tiny text-white/40 tnum">
          <span>{t("Earlier · 5 s")}</span>
          <span>0</span>
          <span>{t("5 s · Later")}</span>
        </div>
      </div>

      <div className="grid grid-cols-5 gap-1.5">
        <NudgeButton onClick={() => nudge(-1)}>−1</NudgeButton>
        <NudgeButton onClick={() => nudge(-0.1)} keyHint="Z">
          −0.1
        </NudgeButton>
        <NudgeButton onClick={() => onDelayChange(0)} disabled={inSync}>
          0
        </NudgeButton>
        <NudgeButton onClick={() => nudge(0.1)} keyHint="X">
          +0.1
        </NudgeButton>
        <NudgeButton onClick={() => nudge(1)}>+1</NudgeButton>
      </div>

      <section
        aria-label={t("Sync by ear")}
        className="flex flex-col gap-4 rounded-2xl bg-white/5 p-4"
      >
        <div className="flex flex-col gap-1">
          <h3 className="font-display text-[1.375rem] leading-none">{t("Sync by ear")}</h3>
          <p className="text-tiny leading-snug text-white/55">
            {tx(
              "Press <b>Heard</b> the moment someone starts a line, then <b>Seen</b> when its subtitle appears. Peli takes the gap off.",
              { b: buttonName },
            )}
          </p>
        </div>
        <div
          aria-live="polite"
          className="flex min-h-14 items-center justify-center rounded-xl bg-black/40 px-3 py-2 text-center text-small text-balance text-white/85"
        >
          {hasSubtitles ? (
            subtitleText || <span className="text-white/35">{t("Waiting for a line…")}</span>
          ) : (
            <span className="text-white/35">{t("Pick subtitles first")}</span>
          )}
        </div>
        <div className="grid grid-cols-2 gap-2">
          <EarButton
            icon={<Ear />}
            label={t("Heard")}
            keyHint="H"
            active={heard !== undefined}
            onClick={markHeard}
            disabled={!hasSubtitles}
          />
          <EarButton
            icon={<Eye />}
            label={t("Seen")}
            keyHint="J"
            onClick={markSeen}
            disabled={heard === undefined}
          />
        </div>
        {lastFix !== undefined && (
          <p className="text-center text-tiny text-white/60">
            {lastFix < 0
              ? t("Moved {seconds} s earlier. Try another line to check.", {
                  seconds: amount(lastFix),
                })
              : t("Moved {seconds} s later. Try another line to check.", {
                  seconds: amount(lastFix),
                })}
          </p>
        )}
      </section>
    </div>
  );
}

function NudgeButton({
  onClick,
  disabled = false,
  keyHint,
  children,
}: {
  onClick: () => void;
  disabled?: boolean;
  keyHint?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-keyshortcuts={keyHint}
      className="relative flex h-11 flex-col items-center justify-center rounded-xl bg-white/7 text-small font-[620] text-white tnum outline-none transition-[background-color,scale] hover:bg-white/13 focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35 motion-safe:active:scale-95"
    >
      {children}
      {keyHint && (
        <span aria-hidden className="text-[0.5625rem] font-[700] tracking-[0.08em] text-white/40">
          {keyHint}
        </span>
      )}
    </button>
  );
}

function EarButton({
  icon,
  label,
  keyHint,
  active = false,
  disabled = false,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  keyHint: string;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-keyshortcuts={keyHint}
      className={cn(
        "flex h-12 items-center justify-center gap-2 rounded-xl text-[0.875rem] font-[620] outline-none transition-[background-color,color,scale] focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-35 motion-safe:active:scale-95 [&_svg]:size-4.5",
        active ? "bg-sun text-sun-foreground" : "bg-white text-black hover:bg-white/90",
      )}
    >
      {icon}
      {label}
      <span aria-hidden className="rounded-[4px] bg-black/12 px-1 text-[0.625rem] font-[750]">
        {keyHint}
      </span>
    </button>
  );
}
