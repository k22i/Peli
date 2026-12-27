import { createElement, Fragment, type ReactNode } from "react";

// Peli's own text in the app's language (ADR-0074). The English text is the
// key, so code reads as before and a missing translation shows English.
//
// These are plain functions, not hooks: main.tsx awaits startLanguage() before
// it imports the app, so they also work in module-level constants, and a
// change of language reloads the page. Arguments must be literals, which
// `pnpm i18n` reads out of the source. This file must not import app modules:
// it runs before them.

export const appLanguages = ["en", "es", "fr", "de", "pt-BR", "ja"] as const;
export type AppLanguage = (typeof appLanguages)[number];

// Each in its own name, for the picker.
export const languageNames: Record<AppLanguage, string> = {
  en: "English",
  es: "Español",
  fr: "Français",
  de: "Deutsch",
  "pt-BR": "Português (Brasil)",
  ja: "日本語",
};

export const isAppLanguage = (value: string): value is AppLanguage =>
  Object.hasOwn(languageNames, value);

// A plural entry holds one string for each of the language's
// Intl.PluralRules categories.
export type Catalogue = Record<
  string,
  string | Partial<Record<Intl.LDMLPluralRule, string>> | undefined
>;

// One chunk each; English is the source, so it has none to load.
const catalogues: Record<Exclude<AppLanguage, "en">, () => Promise<{ default: Catalogue }>> = {
  es: () => import("@/locales/es.json"),
  fr: () => import("@/locales/fr.json"),
  de: () => import("@/locales/de.json"),
  "pt-BR": () => import("@/locales/pt-BR.json"),
  ja: () => import("@/locales/ja.json"),
};

let language: AppLanguage = "en";
let catalogue: Catalogue = {};

export const currentLanguage = () => language;

export function setCatalogue(next: AppLanguage, entries: Catalogue) {
  language = next;
  catalogue = entries;
}

const systemLanguages = (): readonly string[] =>
  typeof navigator === "undefined" ? [] : (navigator.languages ?? [navigator.language]);

const base = (tag: string) => tag.split("-", 1)[0]!.toLowerCase();

// The first of the system's languages Peli has: the same tag, else the same
// language in another region (pt-PT reads pt-BR). None of them is English.
export function matchLanguage(preferred: readonly string[] = systemLanguages()): AppLanguage {
  for (const tag of preferred) {
    const wanted = tag.toLowerCase();
    const match =
      appLanguages.find((code) => code.toLowerCase() === wanted) ??
      appLanguages.find((code) => base(code) === base(tag));
    if (match) return match;
  }
  return "en";
}

// What a saved choice means: "" (or a language this build doesn't have) is
// the system's.
export const resolveLanguage = (
  choice: string,
  preferred: readonly string[] = systemLanguages(),
): AppLanguage => (isAppLanguage(choice) ? choice : matchLanguage(preferred));

// For Intl: the app's language, in the system's region when the system lists
// that language (an en-GB device keeps its dates in English).
export function locale(preferred: readonly string[] = systemLanguages()): string {
  return preferred.find((tag) => base(tag) === base(language)) ?? language;
}

// --- Startup -------------------------------------------------------------------

// DeviceSettings.language is the choice; this copy means startup needn't wait
// for Go. Go's wins when they differ (app.tsx).
const storageKey = "peli.language";

export function storedLanguage(): string {
  try {
    return window.localStorage.getItem(storageKey) ?? "";
  } catch {
    return "";
  }
}

// False when it couldn't be kept, so a reload would not see it.
export function rememberLanguage(choice: string): boolean {
  try {
    window.localStorage.setItem(storageKey, choice);
    return true;
  } catch {
    return false;
  }
}

// Module constants are already made in the old language: start the page again.
export function applyLanguage(choice: string) {
  if (rememberLanguage(choice)) window.location.reload();
}

export async function startLanguage(): Promise<void> {
  const next = resolveLanguage(storedLanguage());
  if (next !== "en") {
    try {
      setCatalogue(next, (await catalogues[next]()).default);
    } catch {
      // The chunk didn't load: English is better than a blank window.
      return;
    }
  }
  document.documentElement.lang = next;
}

// --- Translating -----------------------------------------------------------------

type Value = string | number;

// The {placeholders} and <tags> of a source string, from its literal type.
type Names<S extends string> = S extends `${string}{${infer Name}}${infer Rest}`
  ? Name | Names<Rest>
  : never;
type Tags<S extends string> = S extends `${string}<${infer Tag}>${infer Rest}`
  ? (Tag extends `/${string}` ? never : Tag extends `${infer Name}/` ? Name : Tag) | Tags<Rest>
  : never;

type Args<Name extends string> = [Name] extends [never]
  ? [vars?: undefined, context?: string]
  : [vars: Record<Name, Value>, context?: string];

type CountArgs<Name extends string> = [Name] extends [never]
  ? [vars?: { count?: Value }, context?: string]
  : [vars: Record<Name, Value> & { count?: Value }, context?: string];

export type TagRender = (children: ReactNode) => ReactNode;

type NodeArgs<Name extends string, Tag extends string> = [Name | Tag] extends [never]
  ? [values?: undefined, context?: string]
  : [values: Record<Name, ReactNode> & Record<Tag, TagRender>, context?: string];

// gettext's separator, so a context can't run into the text.
const lookup = (source: string, context: string | undefined) =>
  catalogue[context ? `${context}\u0004${source}` : source];

const translated = (source: string, context: string | undefined): string => {
  const entry = lookup(source, context);
  return typeof entry === "string" && entry ? entry : source;
};

const placeholder = /\{(\w+)\}/g;

const fill = (template: string, vars: Partial<Record<string, Value>>) =>
  template.replace(placeholder, (whole, name: string) => String(vars[name] ?? whole));

export function t<const S extends string>(source: S, ...args: Args<Names<S>>): string {
  const [vars, context]: [(Record<string, Value> | undefined)?, (string | undefined)?] = args;
  const text = translated(source, context);
  return vars ? fill(text, vars) : text;
}

const pluralRules = new Map<string, Intl.PluralRules>();
function category(tag: string, count: number): Intl.LDMLPluralRule {
  let rules = pluralRules.get(tag);
  if (!rules) {
    rules = new Intl.PluralRules(tag);
    pluralRules.set(tag, rules);
  }
  return rules.select(count);
}

// `one` and `other` are English's forms; `one` is the catalogue key. {count}
// is the number in the app's format unless vars says otherwise.
export function tn<const One extends string, const Other extends string>(
  count: number,
  one: One,
  other: Other,
  ...args: CountArgs<Exclude<Names<One> | Names<Other>, "count">>
): string {
  const [vars, context]: [(Record<string, Value> | undefined)?, (string | undefined)?] = args;
  const entry = lookup(one, context);
  const form =
    typeof entry === "object" ? entry[category(language, count)] || entry.other : undefined;
  const template = form || (category("en", count) === "one" ? one : other);
  return fill(template, { count: count.toLocaleString(locale()), ...vars });
}

const token = /<(\/?)(\w+)(\/?)>|\{(\w+)\}/g;

// t() for JSX: <name>…</name> (or <name/>) in the text is handed to
// values.name, and {name} is replaced by values.name.
export function tx<const S extends string>(
  source: S,
  ...args: NodeArgs<Names<S>, Tags<S>>
): ReactNode {
  const [values = {}, context]: [
    (Record<string, ReactNode | TagRender> | undefined)?,
    (string | undefined)?,
  ] = args;
  const text = translated(source, context);
  const root: ReactNode[] = [];
  const open: { name: string; render: TagRender; children: ReactNode[] }[] = [];
  let key = 0;
  let end = 0;
  const push = (node: ReactNode) => {
    if (node !== "") (open.at(-1)?.children ?? root).push(node);
  };
  const element = (node: ReactNode) => createElement(Fragment, { key: key++ }, node);
  const close = () => {
    const { render, children } = open.pop()!;
    push(element(render(children.length === 1 ? children[0] : children)));
  };
  for (const match of text.matchAll(token)) {
    const [whole, closing, tag, selfClosing, name] = match;
    push(text.slice(end, match.index));
    end = match.index + whole.length;
    const value = values[name ?? tag!];
    if (name !== undefined) {
      push(value === undefined || typeof value === "function" ? whole : element(value));
    } else if (typeof value !== "function") {
      push(whole);
    } else if (selfClosing) {
      push(element(value(undefined)));
    } else if (!closing) {
      open.push({ name: tag!, render: value, children: [] });
    } else if (open.at(-1)?.name === tag) {
      close();
    } else {
      push(whole);
    }
  }
  push(text.slice(end));
  // A translation that forgot a closing tag still shows its text.
  while (open.length > 0) close();
  return root.length === 1 ? root[0] : root;
}
