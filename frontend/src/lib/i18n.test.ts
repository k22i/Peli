import { createElement, isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { locale, matchLanguage, resolveLanguage, setCatalogue, t, tn, tx } from "@/lib/i18n";

afterEach(() => setCatalogue("en", {}));

const html = (node: ReactNode) => renderToStaticMarkup(createElement("p", null, node));

const files = (count: number) => tn(count, "{count} file", "{count} files");
const films = (count: number) => tn(count, "{count} film", "{count} films");
const b = (children: ReactNode) => createElement("b", null, children);
const a = (children: ReactNode) => createElement("a", null, children);

describe("t", () => {
  it("fills placeholders, in the translation's order", () => {
    expect(t("Playing on {name}", { name: "TV" })).toBe("Playing on TV");
    setCatalogue("ja", { "{title} on {name}": "{name}で{title}" });
    expect(t("{title} on {name}", { title: "Heat", name: "TV" })).toBe("TVでHeat");
  });

  it("falls back to English for what a catalogue lacks or left empty", () => {
    setCatalogue("fr", { Stop: "" });
    expect(t("Play")).toBe("Play");
    expect(t("Stop")).toBe("Stop");
    expect(tn(2, "{count} episode", "{count} episodes")).toBe("2 episodes");
  });

  it("keeps words apart by context", () => {
    setCatalogue("fr", { Play: "Lire", "noun\u0004Play": "Pièce" });
    expect(t("Play")).toBe("Lire");
    expect(t("Play", undefined, "noun")).toBe("Pièce");
  });
});

describe("tn", () => {
  it("picks among a language's plural forms", () => {
    // French has three: 0 counts as one, and a round million is "many".
    setCatalogue("fr", {
      "{count} file": {
        one: "{count} fichier",
        many: "{count} de fichiers",
        other: "{count} fichiers",
      },
    });
    const forms = [0, 2, 1_000_000].map((count) => files(count).replace(/^.*?\s(?=\D)/, ""));
    expect(forms).toEqual(["fichier", "fichiers", "de fichiers"]);
  });

  it("uses English's forms in English", () => {
    expect([films(0), films(1), films(2)]).toEqual(["0 films", "1 film", "2 films"]);
  });
});

describe("tx", () => {
  it("renders nested tags and placeholders", () => {
    const node = tx("Read <a>the <b>{name}</b> licence</a> first", { a, b, name: "MIT" });
    expect(html(node)).toBe("<p>Read <a>the <b>MIT</b> licence</a> first</p>");
  });

  it("follows the translation's order, and survives a broken one", () => {
    setCatalogue("de", { "<b>Bold</b> <a>link</a>": "<a>Link</a> <b>fett</i>" });
    expect(html(tx("<b>Bold</b> <a>link</a>", { a, b }))).toBe(
      "<p><a>Link</a> <b>fett&lt;/i&gt;</b></p>",
    );
  });

  it("hands a self-closing tag to its renderer", () => {
    const node = tx("One<br/>two", { br: () => createElement("br") });
    expect(Array.isArray(node) && isValidElement(node[1])).toBe(true);
    expect(html(node)).toBe("<p>One<br/>two</p>");
  });
});

describe("the system's language", () => {
  it("matches a region to the language Peli has", () => {
    expect(matchLanguage(["pt-PT"])).toBe("pt-BR");
    expect(matchLanguage(["es-MX"])).toBe("es");
  });

  it("takes the first one Peli has, else English", () => {
    expect(matchLanguage(["it-IT", "de-AT"])).toBe("de");
    expect(matchLanguage(["it-IT", "ko"])).toBe("en");
  });

  it("is overridden by a saved choice", () => {
    expect(resolveLanguage("ja", ["fr"])).toBe("ja");
    expect(resolveLanguage("", ["fr"])).toBe("fr");
  });

  it("gives dates the system's region in the app's language", () => {
    setCatalogue("fr", {});
    expect(locale(["en-US", "fr-CA"])).toBe("fr-CA");
    expect(locale(["en-US"])).toBe("fr");
  });
});
