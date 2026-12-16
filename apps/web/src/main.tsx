// Keep this first: it disables Zod's `new Function` JIT probe before any schema module is
// evaluated, so a strict `script-src 'self'` CSP never logs a violation. See @inkade/editor-host/zod-jitless.
import "@inkade/editor-host/zod-jitless";
import { DEFAULT_LOCALE, detectInitialLocale, ensureInkadeLocaleLoaded } from "@inkade/i18n";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import "./index.css";
import {
  applyEmbedDatasetAttributes,
  resolveCurrentEmbedConfig,
} from "./lib/embed-config.ts";
import { installGlobalErrorTelemetry } from "./lib/error-telemetry.ts";
import { registerSafePwa } from "./lib/pwa-update.ts";

installGlobalErrorTelemetry();
const initialEmbedConfig = resolveCurrentEmbedConfig();
applyEmbedDatasetAttributes(initialEmbedConfig);

registerSafePwa({ embed: initialEmbedConfig.embed });

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}
const appRootEl: HTMLElement = rootEl;

function mountApp(): void {
  // React's first commit replaces the static boot shell in #root in the same frame.
  createRoot(appRootEl).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

if (detectInitialLocale() !== DEFAULT_LOCALE) {
  // A failed locale chunk must never leave an unhandled rejection / pageerror: mount the
  // already-bundled fallback catalog either way, keeping <html lang> synced by the runtime.
  void ensureInkadeLocaleLoaded().then(mountApp, mountApp);
} else {
  mountApp();
}
