import { ChevronDownIcon, ChevronUpIcon, XIcon } from "lucide-react";
import { useState } from "react";

import { SettingRow } from "@/components/settings/settings-section";
import { Button } from "@/components/ui/button";
import { ResponsiveSelect } from "@/components/ui/responsive-select";
import { locale, t } from "@/lib/i18n";
import {
  addLanguage,
  audioLanguageLimit,
  languageName,
  languages,
  moveLanguage,
  removeLanguage,
} from "@/lib/settings";

const addId = "audio-languages-add";

// The profile's audio languages, most preferred first (#98): a row to add one,
// and the list under it with each language's move and remove buttons. Plain
// buttons rather than dragging, so the order is reachable from the keyboard;
// the first and last can't move past the ends, which is announced rather than
// disabled so focus stays where the user left it.
export function AudioLanguagesRow({
  value,
  onChange,
}: {
  value: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const [announcement, setAnnouncement] = useState("");
  const full = value.length >= audioLanguageLimit;
  const items = [
    { value: "", label: t("Add a language") },
    ...languages
      .filter((code) => !value.includes(code))
      .map((code) => ({ value: code, label: languageName(code) }))
      .toSorted((a, b) => a.label.localeCompare(b.label, locale())),
  ];

  const move = (code: string, by: -1 | 1) => {
    const next = moveLanguage(value, code, by);
    if (next.join() === value.join()) return;
    onChange(next);
    setAnnouncement(
      t("{name} is number {position} of {total}", {
        name: languageName(code),
        position: next.indexOf(code) + 1,
        total: next.length,
      }),
    );
  };
  const remove = (code: string) => {
    onChange(removeLanguage(value, code));
    setAnnouncement(t("{name} removed", { name: languageName(code) }));
    // The buttons that held focus are gone: the add control is the next stop.
    document.getElementById(addId)?.focus();
  };

  return (
    <>
      <SettingRow
        id="audio-languages"
        label={t("Audio languages")}
        description={t(
          "Streams in the first language rank highest, then the next. Playback starts with the first the video has; with none, the original.",
        )}
      >
        <ResponsiveSelect
          items={items}
          value=""
          disabled={full}
          onValueChange={(next) => {
            if (!next) return;
            onChange(addLanguage(value, next));
            setAnnouncement(
              t("{name} added, number {position}", {
                name: languageName(next),
                position: value.length + 1,
              }),
            );
          }}

          id={addId}
          aria-labelledby="audio-languages-label"
          aria-describedby="audio-languages-description"
          className="w-44"
        />
      </SettingRow>
      {value.length > 0 && (
        <ol
          aria-label={t("Audio languages, most preferred first")}
          className="flex flex-col divide-y"
        >
          {value.map((code, index) => {
            const name = languageName(code);
            return (
              <li key={code} className="flex items-center gap-3 px-4 py-2">
                <span aria-hidden className="w-5 text-small text-muted-foreground tabular-nums">
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1 truncate type-item">{name}</span>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("Move {name} earlier", { name })}
                  aria-disabled={index === 0}
                  className="aria-disabled:opacity-40"
                  onClick={() => move(code, -1)}
                >
                  <ChevronUpIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("Move {name} later", { name })}
                  aria-disabled={index === value.length - 1}
                  className="aria-disabled:opacity-40"
                  onClick={() => move(code, 1)}
                >
                  <ChevronDownIcon />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={t("Remove {name}", { name })}
                  onClick={() => remove(code)}
                >
                  <XIcon />
                </Button>
              </li>
            );
          })}
        </ol>
      )}
      <output className="sr-only">{announcement}</output>
    </>
  );
}
