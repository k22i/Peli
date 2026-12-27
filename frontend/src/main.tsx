import "@wailsio/runtime";

import { startLanguage } from "@/lib/i18n";
import "./index.css";

// The app's text is translated by plain functions, module constants included
// (ADR-0074), so the catalogue has to be there before any app module
// evaluates: nothing else is imported statically here. English loads none.
void startLanguage().then(() => import("./app"));
