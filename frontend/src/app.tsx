import { PersistQueryClientProvider } from "@tanstack/react-query-persist-client";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { ToastProvider, toastManager } from "@/components/ui/toast";
import { Service as Diagnostics } from "@bindings/diagnostics";
import { Service as Store } from "@bindings/store";
import { reportPageReady } from "@/lib/app-info";
import {
  installErrorHandlers,
  onMemoryWarning,
  restoreRoute,
  trimWebCacheOnNavigation,
} from "@/lib/diagnostics";
import { installDevCrash } from "@/lib/dev-crash";
import { currentLanguage, rememberLanguage, resolveLanguage, t } from "@/lib/i18n";
import { startInputDevices } from "@/lib/input-devices";
import { createPersistOptions, createQueryClient } from "@/lib/query";
import { startNativeTabBar } from "@/components/shell/use-tab-bar";
import { isIOS, startPlatform } from "@/lib/platform";
import { startTheme } from "@/lib/theme";
import { createAppRouter } from "@/router";

// The app's start, imported by main.tsx once the language is loaded.

startTheme();
startPlatform();
// Uncaught errors and rejections go to Go's log (#127).
installErrorHandlers();
// Back from a WebKit content-process kill: the route it was on, or Home if
// it died twice in a row. Before the router reads the address.
const recovered = restoreRoute();

const queryClient = createQueryClient();
const router = createAppRouter(queryClient);
// iOS is low on memory: drop the queries nothing shows, and WebKit's
// memory cache whenever the page changes (#128).
onMemoryWarning(queryClient);
trimWebCacheOnNavigation(router);
// The rig's crash commands as window.peliDev, for the simulator's cmd.js
// (a pelidev build only).
if (isIOS()) {
  Diagnostics.Info()
    .then((info) => info.dev && installDevCrash())
    .catch(() => {});
}

// An iPad's hardware keyboard and trackpad turn the desktop shortcuts and
// controls on while they're attached (#138).
startInputDevices();

// The saved language is Go's; startup went by the webview's copy of it
// (ADR-0074). When they differ, keep Go's and start again if that changes
// what's on screen.
Store.DeviceSettings()
  .then(({ language }) => {
    if (rememberLanguage(language) && resolveLanguage(language) !== currentLanguage()) {
      window.location.reload();
    }
  })
  .catch(() => {});

const root = document.getElementById("root");
if (!root) throw new Error("missing #root element");

// The iOS app asks once whether it has the native tab bar (iOS 26, #129)
// before the first paint, so the CSS one never flashes in first.
// The desktop renders at once, as before.
if (isIOS()) void startNativeTabBar().then(() => render(root));
else render(root);

function render(container: HTMLElement) {
  createRoot(container).render(
    <StrictMode>
      <PersistQueryClientProvider client={queryClient} persistOptions={createPersistOptions()}>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </PersistQueryClientProvider>
    </StrictMode>,
  );
  // The iOS webview stays clear until now (#139): after the first render,
  // which on iOS waits for the native tab bar check (#129).
  reportPageReady();
  // After the toast provider has mounted: a toast added before it is lost.
  if (recovered === "home") {
    setTimeout(() => toastManager.add({ title: t("Peli reloaded to free memory") }), 500);
  }
}
