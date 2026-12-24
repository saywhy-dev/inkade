import { CLIPPER_ROOT_ELEMENT_ID } from "@inkade/clipper-core/dom";
import { asDocumentId, asEntityCommentId, type EntityCommentRecord } from "@inkade/core/clipper-lite";
import { InkadeI18nProvider, initInkadeI18n } from "@inkade/i18n/clipper";
import { createRoot } from "react-dom/client";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { DEFAULT_CLIPPER_SETTINGS, loadClipperSettings } from "../shared/storage/settings.ts";
import { getWebExt } from "../shared/webext.ts";
import { PAGE_UI_SHADOW_CSS } from "./page-ui-styles.ts";
import { PageUiRoot, type PageUiControllerHandles } from "./PageUiRoot.tsx";

declare global {
  interface Window {
    __inkadePageUiAttached?: boolean;
  }
}

export const HOST_ISOLATION_STYLES: ReadonlyArray<readonly [string, string]> = [
  ["all", "initial"],
  ["position", "fixed"],
  ["inset", "0"],
  ["width", "0"],
  ["height", "0"],
  ["pointer-events", "none"],
  ["z-index", "2147483647"],
  ["font-size", "16px"],
];

export function applyClipperHostIsolation(host: HTMLElement): void {
  for (const [prop, value] of HOST_ISOLATION_STYLES) {
    host.style.setProperty(prop, value, "important");
  }
}

function mountPageUi(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__inkadePageUiAttached) return;
  window.__inkadePageUiAttached = true;

  let host = document.getElementById(CLIPPER_ROOT_ELEMENT_ID);
  if (!host) {
    host = document.createElement("div");
    host.id = CLIPPER_ROOT_ELEMENT_ID;
    document.documentElement.appendChild(host);
  }
  // Always enforce isolation styles even when reusing a host left over from an extension reload.
  applyClipperHostIsolation(host);

  const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  // Clear stale stylesheets & orphaned mount containers left by a previous extension version.
  for (const staleStyle of Array.from(shadow.querySelectorAll("style"))) {
    staleStyle.remove();
  }
  for (const staleMount of Array.from(shadow.querySelectorAll("[data-inkade-page-ui-mount]"))) {
    staleMount.remove();
  }

  const style = document.createElement("style");
  style.setAttribute("data-inkade-page-ui-style", "1");
  style.textContent = PAGE_UI_SHADOW_CSS;
  shadow.appendChild(style);

  const container = document.createElement("div");
  container.setAttribute("data-inkade-page-ui-mount", "1");
  shadow.appendChild(container);

  let handles: PageUiControllerHandles | null = null;
  const queuedActions: Array<(h: PageUiControllerHandles) => void> = [];

  const dispatchOrQueue = (fn: (h: PageUiControllerHandles) => void) => {
    if (handles) fn(handles);
    else queuedActions.push(fn);
  };

  void loadClipperSettings()
    .catch((err) => {
      console.warn("[Inkade Clipper] Failed to load page-ui settings, using defaults:", err);
      return DEFAULT_CLIPPER_SETTINGS;
    })
    .then((initial) => {
      initInkadeI18n(initial.locale);
      createRoot(container).render(
        <InkadeI18nProvider>
          <PageUiRoot
            initialAccentPreset={initial.accentPreset}
            initialAiActionsEnabled={initial.aiProvider.enabled}
            initialDisabledToolbarDomains={initial.disabledToolbarDomains}
            initialFloatingToolbar={initial.showFloatingToolbar}
            initialHighlightColor={initial.highlightColor}
            initialReaderFontFamily={initial.readerFontFamily}
            initialReaderFontSize={initial.readerFontSize}
            initialReaderLineHeight={initial.readerLineHeight}
            initialReaderTheme={initial.readerTheme}
            initialReaderWidth={initial.readerWidth}
            initialSurfaceTheme={initial.surfaceTheme}
            onBindHandles={(bound) => {
              handles = bound;
              while (queuedActions.length > 0) {
                const fn = queuedActions.shift();
                fn?.(bound);
              }
            }}
            shadowRoot={shadow}
          />
        </InkadeI18nProvider>,
      );
    });

  const ext = getWebExt();
  ext?.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;
    const msg = message as {
      readonly type?: string;
      readonly kind?: "info" | "success" | "error";
      readonly text?: string;
      readonly openUrl?: string;
      readonly documentId?: string;
      readonly comments?: readonly EntityCommentRecord[];
      readonly commentId?: string;
    };

    if (msg.type === CLIPPER_MESSAGES.showToast && msg.text) {
      const text = msg.text;
      dispatchOrQueue((h) => h.pushToast({ kind: msg.kind ?? "info", text, openUrl: msg.openUrl }));
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === CLIPPER_MESSAGES.renderHighlights) {
      const docId = msg.documentId ? asDocumentId(msg.documentId) : undefined;
      const items = msg.comments ?? [];
      dispatchOrQueue((h) => h.setHighlightsState(docId, items));
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === CLIPPER_MESSAGES.scrollToHighlight && msg.commentId) {
      const hlId = asEntityCommentId(msg.commentId);
      if (handles) {
        const found = handles.scrollToHighlight(hlId);
        sendResponse({ ok: true, found });
      } else {
        queuedActions.push((h) => {
          const found = h.scrollToHighlight(hlId);
          sendResponse({ ok: true, found });
        });
      }
      return true;
    }

    if (msg.type === CLIPPER_MESSAGES.startRegionPicker) {
      dispatchOrQueue((h) => h.startRegionPicker());
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === CLIPPER_MESSAGES.toggleReader) {
      dispatchOrQueue((h) => h.toggleReader());
      sendResponse({ ok: true });
      return true;
    }

    return false;
  });
}

mountPageUi();
