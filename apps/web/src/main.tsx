// Keep this first: it disables Zod's `new Function` JIT probe before any schema module is
// evaluated, so a strict `script-src 'self'` CSP never logs a violation. See ./lib/zod-jitless.ts.
import "./lib/zod-jitless.ts";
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

createRoot(rootEl).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
