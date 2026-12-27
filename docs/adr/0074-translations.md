---
status: accepted
date: 2026-12-27
---

# Translations: a small runtime, English as the key, a reload to change language

Peli's text was English only. It is offered in English, Spanish, French, German, Brazilian Portuguese and Japanese.

## Decisions

1. **No i18n library.** `frontend/src/lib/i18n.ts` has `t`, `tn` (plurals) and `tx` (JSX with tags). An ICU message format and its runtime are more than six short catalogues need.
2. **The English source text is the key.** Code reads as before, tests keep asserting English, and a missing or empty translation shows English. A word with two meanings takes a context: `t("Play", undefined, "noun")`, stored as `noun\u0004Play`. Placeholders are typed from the literal.
3. **Plural forms live in the catalogue**, one string per `Intl.PluralRules` category of that language. The key is English's singular.
4. **Plain functions, not hooks.** They work in `lib/` and in module constants. So the catalogue must be there before any app module evaluates: `main.tsx` loads it and then imports `app.tsx`. Changing the language saves it and reloads the page.
5. **One lazy chunk per language** (`src/locales/<lang>.json`). English loads none; its only new cost is the one `import("./app")` from the local asset server.
6. **The choice** is `DeviceSettings.language` (`""` = the system's). The webview keeps a copy in localStorage so startup doesn't wait for Go; when they differ, Go's wins and the page reloads. The system's language is the first of `navigator.languages` that Peli has, by tag and then by language (pt-PT reads pt-BR), else English. `<html lang>` follows.
7. **The picker** (Settings › Languages, "App language") lists System and each language in its own name, and refuses while something plays here or on a TV, since the reload would drop it.
8. **`locale()`** is what Intl formatting should use: the app's language, with the system's region when the system lists that language.
9. **`pnpm i18n`** (`scripts/i18n.ts`) reads the calls with the oxc parser in Vite+, writes `locales/en.json` (catalogue-shaped, no file references) and reports missing, unused and mismatched entries. Non-literal text fails. `--check` also fails on a stale `en.json` or mismatched placeholders.

## Where formatting still uses the system's locale or a fixed one

To move to `locale()` with the string extraction:

- `undefined` locale in `Intl.*` / `toLocaleString`: `lib/calendar.ts` (dates, weekdays, months, times, collator, and `navigator.language` for the week's first day), `lib/library.ts` (collator), `lib/livetv.ts` (clock), `lib/ends-at.ts` (default argument), `components/livetv/guide-details.tsx`, `components/party/party-chat.tsx`, `components/settings/diagnostics-rows.tsx`, `components/settings/livetv-pane.tsx` (counts, relative time), `components/title/episode-list.tsx`, `components/title/person-page.tsx`.
- `localeCompare` with no locale, on names shown to the user: `components/player/subtitle-panel.tsx`, `components/settings/audio-languages.tsx`, `routes/settings.tsx`, `lib/search.ts`, `lib/stream-filters.ts`, `lib/subtitles.ts`.
- `navigator.language` as a display locale: `lib/settings.ts` (`languageName`).
- Fixed `"en"`: `lib/search.ts` and `components/search/search-page.tsx` (`ListFormat`), `lib/stream-labels.ts` (sizes).

These read the system's languages for another reason and stay: `lib/device-languages.ts`, `lib/subtitles.ts` (which subtitle language to want), `lib/tmdb.ts` (region).

## Not done

- Existing strings are converted in a later step; the catalogues start empty.
- Text from addons, TMDB and Nuvio, log text and error codes are not translated.
- Native text (menus, permission prompts in `Info.plist`, anything Go words itself) is not covered.
- Right-to-left languages.

## Not checked

- What `navigator.languages` answers inside the iOS and macOS app without `CFBundleLocalizations`.
- A language switch in the built app on any platform, and first-paint timing.
