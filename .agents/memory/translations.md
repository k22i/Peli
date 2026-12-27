---
name: translations
description: "ADR-0074 t/tn/tx in lib/i18n.ts (English is the key), main.tsx → app.tsx split so the catalogue loads first, pnpm i18n, LanguageRow, gotchas"
metadata:
  type: project
---

Built 2026-12-27 (ADR-0074).

**Layout:**
- `frontend/src/lib/i18n.ts`: `t`, `tn`, `tx`, `locale()`, `languageNames`, `matchLanguage`, `startLanguage`, `applyLanguage` (localStorage `peli.language` + reload). Imports only React.
- `frontend/src/main.tsx`: wails runtime, index.css, `startLanguage()`, then `import("./app")`. `app.tsx` is the old main.tsx plus the Go-wins check of `DeviceSettings.language`.
- `frontend/src/locales/<lang>.json`: lazy chunks. `en.json` is generated, never loaded.
- `frontend/scripts/i18n.ts` (`pnpm i18n`, `--check`): oxc via `parseSync` from vite-plus. Only calls imported from `lib/i18n` count.

**Why:** plain functions so module constants translate; that only works if nothing but i18n.ts is imported statically in main.tsx.

**Gotchas:**
- A static app import in main.tsx (or in i18n.ts) leaves module constants in English for every language.
- Arguments must be literals; translate label maps where they're defined, not where they're read.
- `t()` doesn't format numbers (years); `tn`'s `{count}` is formatted with `locale()`.
- Tests can set a catalogue with `setCatalogue`; reset to `("en", {})`.

**Checked in the built macOS app (2026-12-27):** the system language is followed (`-AppleLanguages '(es-MX)'` / `'(de-DE)'` as launch arguments).

**Not verified:** iOS and Windows, switching with the picker in the built app, and the machine-made translations by a native speaker. The pairing texts say "Settings › Integrations", a pane that is called Tracking now (English bug, translated as it stands).
