import type { Section } from "@/sections";

// The asset-catalog image a section's tab shows in the native iOS tab bar
// (#129): build/ios/Assets.xcassets/Tab<Name>.imageset, a template SVG of
// the same lucide glyph as the web. tab-icons.test.ts checks every section
// has one, and rewrites them with UPDATE_TAB_ICONS=1. Named by the route,
// since the label is translated (ADR-0074).
const names: Partial<Record<string, string>> = {
  "/": "TabHome",
  "/movies": "TabMovies",
  "/shows": "TabShows",
  "/anime": "TabAnime",
  "/search": "TabSearch",
  "/library": "TabLibrary",
  "/live": "TabLiveTV",
};

export function tabIconName(section: Pick<Section, "to">): string {
  return names[section.to] ?? "";
}
