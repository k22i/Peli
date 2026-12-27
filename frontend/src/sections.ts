import type { LinkProps } from "@tanstack/react-router";
import {
  Clapperboard,
  House,
  Library,
  type LucideIcon,
  RadioTower,
  Search,
  Sparkles,
  Tv,
} from "lucide-react";

import { t } from "@/lib/i18n";

export type Section = {
  label: string;
  to: NonNullable<LinkProps["to"]>;
  icon: LucideIcon;
};

// The top-level navigation, in order: Ctrl/⌘+1–6 jump to them. Capped at 6
// items (epic #9); any new item needs a written case. Settings, the profile
// switcher and addons live in the profile menu instead.
export const sections = [
  { label: t("Home"), to: "/", icon: House },
  { label: t("Movies"), to: "/movies", icon: Clapperboard },
  { label: t("Shows"), to: "/shows", icon: Tv },
  { label: t("Anime"), to: "/anime", icon: Sparkles },
  { label: t("Search"), to: "/search", icon: Search },
  { label: t("Library"), to: "/library", icon: Library },
] as const satisfies readonly Section[];

// Live TV (ADR-0066): not one of the six, so no ⌘ number. It joins the
// navs (lib/nav-sections) only while the profile has a source.
export const liveSection = {
  label: t("Live TV"),
  to: "/live",
  icon: RadioTower,
} as const satisfies Section;
