// Keep this first: disables Zod's `new Function` JIT probe before any schema module evaluates
// so strict `script-src 'self'` CSP never triggers a violation.
import "./lib/zod-jitless.ts";
import { safeDecodeUriComponent } from "@inkade/core";
import {
  InkadeI18nProvider,
  initInkadeI18n,
  normalizeInkadeLocale,
  type InkadeLocale,
} from "@inkade/i18n";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MobileEditorCanvasPage } from "./features/mobile-editor/MobileEditorCanvasPage.tsx";
import { MOBILE_PRELOAD_DOC_ID } from "./features/mobile-editor/mobile-editor-protocol.ts";
import "./mobile-editor.css";

function resolveInitialMobileLocale(): InkadeLocale {
  const params = new URLSearchParams(window.location.search);
  const rawLocale = params.get("locale")?.trim();
  if (rawLocale) {
    return initInkadeI18n(normalizeInkadeLocale(rawLocale));
  }
  return initInkadeI18n();
}

function resolveInitialMobileDocId(): string {
  const match = window.location.pathname.match(/^\/mobile-editor\/([^/?#]+)/);
  if (match?.[1]) {
    const decoded = safeDecodeUriComponent(match[1]).trim();
    if (decoded) {
      return decoded;
    }
  }
  const queryDocId = new URLSearchParams(window.location.search).get("docId")?.trim();
  return queryDocId || MOBILE_PRELOAD_DOC_ID;
}

const initialLocale = resolveInitialMobileLocale();
const initialDocId = resolveInitialMobileDocId();

const rootEl = document.getElementById("root");
if (!rootEl) {
  throw new Error("Root element #root not found");
}

createRoot(rootEl).render(
  <StrictMode>
    <InkadeI18nProvider locale={initialLocale}>
      <MobileEditorCanvasPage docId={initialDocId} />
    </InkadeI18nProvider>
  </StrictMode>,
);
