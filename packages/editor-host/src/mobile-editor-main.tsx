// Keep this first: disables Zod's `new Function` JIT probe before any schema module evaluates
// so strict `script-src 'self'` CSP never triggers a violation.
import "./zod-jitless.ts";
import { safeDecodeUriComponent } from "@inkade/core";
import {
  DEFAULT_LOCALE,
  detectInitialLocale,
  ensureInkadeLocaleLoaded,
  InkadeI18nProvider,
  normalizeInkadeLocale,
  type InkadeLocale,
} from "@inkade/i18n";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { MobileEditorCanvasPage } from "./MobileEditorCanvasPage.tsx";
import { MOBILE_PRELOAD_DOC_ID } from "./bridge-contract.ts";
import "./mobile-editor.css";

export function resolveInitialMobileLocale(): InkadeLocale {
  const rawLocale = new URLSearchParams(window.location.search).get("locale")?.trim();
  return rawLocale ? normalizeInkadeLocale(rawLocale) : detectInitialLocale();
}

/**
 * Preloads only the catalog for the locale this session actually renders. Both catalogs are
 * dynamic chunks in the mobile-editor build, so neither is fetched here. A failed chunk never
 * rejects into the global scope and never blocks the editor from mounting.
 */
export async function preloadInitialLocale(locale: InkadeLocale): Promise<void> {
  try {
    await ensureInkadeLocaleLoaded(locale);
  } catch {
    try {
      await ensureInkadeLocaleLoaded(DEFAULT_LOCALE);
    } catch {
      // Both catalog chunks are unavailable; the runtime keeps untranslated keys renderable and
      // a later locale switch retries the failed lazy load from scratch.
    }
  }
}

export function resolveInitialMobileDocId(): string {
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

export async function mountMobileEditor(
  rootEl: HTMLElement,
  locale: InkadeLocale,
  initialDocId: string,
): Promise<ReturnType<typeof createRoot>> {
  await preloadInitialLocale(locale);
  const root = createRoot(rootEl);
  root.render(
    <StrictMode>
      <InkadeI18nProvider locale={locale}>
        <MobileEditorCanvasPage docId={initialDocId} />
      </InkadeI18nProvider>
    </StrictMode>,
  );
  return root;
}

const isTestEnvironment =
  typeof process !== "undefined" && process.env.NODE_ENV === "test";

if (!isTestEnvironment) {
  const rootEl = document.getElementById("root");
  if (!rootEl) {
    throw new Error("Root element #root not found");
  }
  const initialLocale = resolveInitialMobileLocale();
  const initialDocId = resolveInitialMobileDocId();
  void mountMobileEditor(rootEl, initialLocale, initialDocId).catch((error: unknown) => {
    // Mount failures are reported instead of leaking an unhandled rejection.
    console.error("[mobile-editor] failed to mount canvas", error);
  });
}
