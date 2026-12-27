// `pnpm i18n` (ADR-0074): reads every t(), tn() and tx() call out of the
// source, writes src/locales/en.json (the strings to translate, in the shape
// of a catalogue) and reports what each language lacks. `--check` writes
// nothing and fails when en.json is stale or a translation's placeholders
// don't match. A call whose text isn't a literal always fails.
import { globSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseSync, Visitor, type ESTree } from "vite-plus";

type Entry = string | Record<string, string>;
type Catalogue = Record<string, Entry>;
const root = join(import.meta.dirname, "..");
const locales = join(root, "src/locales");
const check = process.argv.includes("--check");

const source: Catalogue = {};
const errors: string[] = [];

// The literal text of an argument, or undefined.
function literal(node: ESTree.Argument | undefined): string | undefined {
  if (node?.type === "Literal" && typeof node.value === "string") return node.value;
  if (node?.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? undefined;
  }
  return undefined;
}

// Where each function's text and context sit among its arguments.
const shapes: Record<string, { text: number[]; context: number }> = {
  t: { text: [0], context: 2 },
  tn: { text: [1, 2], context: 4 },
  tx: { text: [0], context: 2 },
};

function extract(file: string) {
  const code = readFileSync(join(root, file), "utf8");
  if (!code.includes("i18n")) return;
  const parsed = parseSync(file, code);
  if (parsed.errors.length > 0) {
    errors.push(`${file}: ${parsed.errors[0]!.message}`);
    return;
  }
  // The local names these functions were imported under, so another `t` in a
  // file that doesn't import them isn't taken for this one.
  const names = new Map<string, string>();
  for (const statement of parsed.program.body) {
    if (statement.type !== "ImportDeclaration") continue;
    if (!/^(@\/lib|\.\.?(\/lib)?)\/i18n$/.test(statement.source.value)) continue;
    for (const specifier of statement.specifiers) {
      if (specifier.type !== "ImportSpecifier" || specifier.imported.type !== "Identifier")
        continue;
      if (specifier.imported.name in shapes) {
        names.set(specifier.local.name, specifier.imported.name);
      }
    }
  }
  if (names.size === 0) return;

  new Visitor({
    CallExpression(call) {
      if (call.callee.type !== "Identifier") return;
      const called = names.get(call.callee.name);
      if (!called) return;
      const at = `${file}:${code.slice(0, call.start).split("\n").length}`;
      const args = call.arguments;
      const shape = shapes[called]!;
      const texts = shape.text.map((index) => literal(args[index]));
      const given = args[shape.context];
      const none = !given || (given.type === "Identifier" && given.name === "undefined");
      const context = none ? undefined : literal(given);
      if (texts.includes(undefined) || (!none && context === undefined)) {
        errors.push(`${at}: ${called}() needs literal text and context`);
        return;
      }
      const [one = "", other] = texts;
      const key = context ? `${context}\u0004${one}` : one;
      const entry: Entry = other === undefined ? one : { one, other };
      const known = source[key];
      if (known !== undefined && JSON.stringify(known) !== JSON.stringify(entry)) {
        errors.push(`${at}: ${JSON.stringify(one)} is already used with another plural form`);
        return;
      }
      source[key] = entry;
    },
  }).visit(parsed.program);
}

// {placeholders} and <tags>, sorted, as one comparable string each.
const marks = (text: string) => (text.match(/\{\w+\}|<\/?\w+\/?>/g) ?? []).toSorted();

function mismatch(english: Entry, translation: Entry, language: string): string | undefined {
  if (typeof english === "string") {
    if (typeof translation !== "string") return "has plural forms, the source has none";
    return marks(translation).join() === marks(english).join()
      ? undefined
      : `has ${marks(translation).join(" ") || "none"}, not ${marks(english).join(" ") || "none"}`;
  }
  if (typeof translation === "string") return "needs plural forms";
  const wanted = marks(english["other"]!);
  const categories: string[] = new Intl.PluralRules(language).resolvedOptions().pluralCategories;
  for (const [form, text] of Object.entries(translation)) {
    if (!categories.includes(form)) return `has "${form}", which ${language} doesn't use`;
    const have = marks(text);
    // "One file" may leave the number out; the other forms may not.
    const optional = ["zero", "one", "two"].includes(form) && !have.includes("{count}");
    const expected = optional ? wanted.filter((mark) => mark !== "{count}") : wanted;
    if (have.join() !== expected.join()) {
      return `"${form}" has ${have.join(" ") || "none"}, not ${expected.join(" ") || "none"}`;
    }
  }
  return undefined;
}

const complete = (english: Entry, translation: Entry | undefined, language: string) =>
  typeof english === "string"
    ? Boolean(translation)
    : typeof translation === "object" &&
      new Intl.PluralRules(language)
        .resolvedOptions()
        .pluralCategories.every((form) => Boolean(translation[form]));

const shown = (key: string) => JSON.stringify(key.replace("\u0004", " | "));

const files = globSync("src/**/*.{ts,tsx}", { cwd: root })
  .filter((file) => !/\.test\.tsx?$|^src\/test\/|^src\/lib\/i18n\.ts$/.test(file))
  .toSorted();
for (const file of files) extract(file);

if (errors.length > 0) {
  console.error(errors.join("\n"));
  process.exit(1);
}

const sorted = Object.fromEntries(Object.entries(source).toSorted(([a], [b]) => (a < b ? -1 : 1)));
const english = `${JSON.stringify(sorted, null, 2)}\n`;
const englishFile = join(locales, "en.json");
let failed = false;
if (check) {
  let current = "";
  try {
    current = readFileSync(englishFile, "utf8");
  } catch {
    // Missing is stale.
  }
  if (current !== english) {
    console.error("src/locales/en.json is stale: run `pnpm i18n`");
    failed = true;
  }
} else {
  writeFileSync(englishFile, english);
}
console.log(`en: ${Object.keys(sorted).length} strings`);

for (const name of readdirSync(locales).toSorted()) {
  if (!name.endsWith(".json") || name === "en.json") continue;
  const language = name.slice(0, -".json".length);
  const catalogue: Catalogue = JSON.parse(readFileSync(join(locales, name), "utf8"));
  const missing = Object.keys(sorted).filter(
    (key) => !complete(sorted[key]!, catalogue[key], language),
  );
  const unused = Object.keys(catalogue).filter((key) => !(key in sorted));
  const wrong = Object.entries(catalogue).flatMap(([key, translation]) => {
    const original = sorted[key];
    const problem = original === undefined ? undefined : mismatch(original, translation, language);
    return problem ? [`${shown(key)} ${problem}`] : [];
  });
  failed ||= wrong.length > 0;
  console.log(
    `${language}: ${missing.length} missing, ${unused.length} unused, ${wrong.length} mismatched`,
  );
  for (const key of missing) console.log(`  missing ${shown(key)}`);
  for (const key of unused) console.log(`  unused ${shown(key)}`);
  for (const line of wrong) console.log(`  mismatched ${line}`);
}

// Without --check this is a report; only the check fails on a bad translation.
if (check && failed) process.exit(1);
