import {
  extractRegionFromElement,
  type ExtractedArticle,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/extractor";
import {
  asDocumentId,
  asHighlightId,
  type DocumentHighlight,
  type DocumentId,
  type HighlightColor,
  type HighlightId,
} from "@inkade/core";
import { InkadeI18nProvider, initInkadeI18n, useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { loadClipperSettings, saveClipperSettings } from "../shared/storage/settings.ts";
import type { ClipperReaderTheme } from "../shared/storage/types.ts";
import { getWebExt } from "../shared/webext.ts";
import { HighlightOverlay } from "./HighlightOverlay.tsx";
import { PAGE_UI_SHADOW_CSS } from "./page-ui-styles.ts";
import { runPageAction, sendBgMessage } from "./page-actions.ts";
import { ReaderOverlay } from "./ReaderOverlay.tsx";
import { RegionPicker } from "./RegionPicker.tsx";
import { SelectionToolbar } from "./SelectionToolbar.tsx";
import { usePageHighlights } from "./use-page-highlights.ts";
import { ToastCard, usePageToasts, type PushToast } from "./use-page-toasts.tsx";
import { usePageUiSettings } from "./use-page-ui-settings.ts";
import { useReaderState } from "./use-reader-state.ts";

declare global {
  interface Window {
    __inkadePageUiAttached?: boolean;
  }
}

export const CLIPPER_PAGE_UI_MESSAGES = {
  showToast: "INKADE_SHOW_TOAST",
  renderHighlights: "INKADE_RENDER_HIGHLIGHTS",
  scrollToHighlight: "INKADE_SCROLL_TO_HIGHLIGHT",
  startRegionPicker: "INKADE_START_REGION_PICKER",
  toggleReader: "INKADE_TOGGLE_READER",
} as const;

interface PageUiControllerHandles {
  pushToast: PushToast;
  setHighlightsState: (docId: DocumentId | undefined, items: readonly DocumentHighlight[]) => void;
  scrollToHighlight: (highlightId: HighlightId) => void;
  startRegionPicker: () => void;
  toggleReader: () => void;
}

function PageUiRoot({
  shadowRoot,
  initialFloatingToolbar,
  initialHighlightColor,
  initialReaderTheme,
  initialReaderFontSize,
  onBindHandles,
}: {
  readonly shadowRoot: ShadowRoot;
  readonly initialFloatingToolbar: boolean;
  readonly initialHighlightColor: HighlightColor;
  readonly initialReaderTheme: ClipperReaderTheme;
  readonly initialReaderFontSize: number;
  readonly onBindHandles: (handles: PageUiControllerHandles) => void;
}) {
  const { t } = useInkadeTranslation();
  const { toasts, pushToast, dismissToast } = usePageToasts();
  const settings = usePageUiSettings({
    initialFloatingToolbar,
    initialHighlightColor,
    initialReaderTheme,
    initialReaderFontSize,
  });
  const [regionPickerActive, setRegionPickerActive] = useState(false);
  const reader = useReaderState({ pushToast, t });
  const {
    documentId,
    highlights,
    pulseId,
    setHighlightsState,
    scrollToHighlight,
    createHighlight,
    updateHighlight,
    deleteHighlight,
  } = usePageHighlights({
    pushToast,
    t,
    readerOpen: reader.readerOpen,
    readerArticleEl: reader.readerArticleEl,
  });

  useEffect(() => {
    onBindHandles({
      pushToast,
      setHighlightsState,
      scrollToHighlight,
      startRegionPicker: () => setRegionPickerActive(true),
      toggleReader: reader.toggleReader,
    });
  }, [onBindHandles, pushToast, setHighlightsState, scrollToHighlight, reader.toggleReader]);

  const clipArticle = useCallback(
    async (article: ExtractedArticle) => {
      try {
        await runPageAction({
          message: { type: "INKADE_UI_CLIP_ARTICLE", article },
          errorKey: "clipper.clipFailed",
          t,
          pushToast,
        });
      } catch {
        // runPageAction already surfaces error toasts.
      }
    },
    [pushToast, t],
  );

  const handleClipSelection = useCallback(
    async (anchor: ExtractedHighlightAnchor, selectionMarkdown: string) => {
      await runPageAction({
        message: {
          type: "INKADE_UI_CLIP_SELECTION",
          url: anchor.url,
          title: anchor.title,
          selectionMarkdown: selectionMarkdown || anchor.quote,
        },
        errorKey: "clipper.clipFailed",
        t,
        pushToast,
      });
    },
    [pushToast, t],
  );

  const handleAskAde = useCallback(
    async (
      anchor: {
        readonly url?: string;
        readonly title?: string;
        readonly quote: string;
        readonly prefixContext?: string;
        readonly suffixContext?: string;
      },
      prompt?: string,
    ) => {
      await runPageAction({
        message: {
          type: "INKADE_UI_DISPATCH_ADE",
          url: anchor.url ?? window.location.href,
          title: anchor.title ?? document.title,
          documentId,
          prompt,
          anchor: {
            quote: anchor.quote,
            prefixContext: anchor.prefixContext ?? "",
            suffixContext: anchor.suffixContext ?? "",
          },
        },
        errorKey: "clipper.clipFailed",
        t,
        pushToast,
      });
    },
    [documentId, pushToast, t],
  );

  const selectionBroadcastRef = useRef<number | null>(null);
  const handleSelectionChange = useCallback(
    (sel: ExtractedHighlightAnchor | null, md: string) => {
      if (selectionBroadcastRef.current !== null) {
        window.clearTimeout(selectionBroadcastRef.current);
      }
      selectionBroadcastRef.current = window.setTimeout(() => {
        selectionBroadcastRef.current = null;
        void sendBgMessage({
          type: "INKADE_SELECTION_CHANGED",
          selection: sel,
          selectionMarkdown: md,
        }).catch(() => {});
      }, 160);
    },
    [],
  );

  return (
    <>
      <ReaderOverlay
        article={reader.readerArticle}
        initialFontSize={settings.readerFontSize}
        initialTheme={settings.readerTheme}
        loading={reader.readerLoading}
        onArticleElementChange={reader.setReaderArticleEl}
        onClip={clipArticle}
        onClose={reader.closeReader}
        onPrefsChange={(prefs) => {
          settings.setReaderTheme(prefs.readerTheme);
          settings.setReaderFontSize(prefs.readerFontSize);
          void saveClipperSettings(prefs);
        }}
        open={reader.readerOpen}
      />

      <HighlightOverlay
        documentId={documentId}
        highlights={highlights}
        onAskAde={handleAskAde}
        onDeleteHighlight={deleteHighlight}
        onOpenInInkade={(docId) =>
          void sendBgMessage({ type: "INKADE_UI_OPEN_DOC", documentId: docId })
        }
        onUpdateHighlight={updateHighlight}
        pulseHighlightId={pulseId}
        rootNode={reader.readerOpen && reader.readerArticleEl ? reader.readerArticleEl : undefined}
      />

      <SelectionToolbar
        defaultHighlightColor={settings.defaultHighlightColor}
        enabled={settings.floatingToolbarEnabled && !regionPickerActive && !reader.readerLoading}
        onAskAde={handleAskAde}
        onClipSelection={handleClipSelection}
        onCopied={() => pushToast({ kind: "success", text: t("clipper.sidePanelCopied") })}
        onCreateHighlight={createHighlight}
        onHiddenForSession={(restore) => {
          pushToast({
            kind: "info",
            text: t("clipper.toolbarHiddenNotice"),
            actionLabel: t("common.undo"),
            onAction: restore,
          });
        }}
        onSelectionChange={handleSelectionChange}
        readerArticleEl={reader.readerOpen ? reader.readerArticleEl : null}
        shadowRoot={shadowRoot}
      />

      <RegionPicker
        active={regionPickerActive}
        onCancel={() => setRegionPickerActive(false)}
        onSelectElement={(element) => {
          setRegionPickerActive(false);
          void clipArticle(extractRegionFromElement(element, window.location.href));
        }}
      />

      {toasts.length > 0 ? (
        <div className="ink-toast-stack" data-inkade-ui-chrome="true" role="status">
          {toasts.map((item) => (
            <ToastCard
              closeLabel={t("common.close")}
              item={item}
              key={item.id}
              onDismiss={dismissToast}
              openLabel={t("clipper.openInInkade")}
            />
          ))}
        </div>
      ) : null}
    </>
  );
}

function mountPageUi(): void {
  if (typeof window === "undefined" || typeof document === "undefined") return;
  if (window.__inkadePageUiAttached) return;
  window.__inkadePageUiAttached = true;

  let host = document.getElementById("inkade-clipper-root");
  if (!host) {
    host = document.createElement("div");
    host.id = "inkade-clipper-root";
    document.documentElement.appendChild(host);
  }

  const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = PAGE_UI_SHADOW_CSS;
  shadow.appendChild(style);

  const container = document.createElement("div");
  shadow.appendChild(container);

  let handles: PageUiControllerHandles | null = null;
  const queuedActions: Array<(h: PageUiControllerHandles) => void> = [];

  const dispatchOrQueue = (fn: (h: PageUiControllerHandles) => void) => {
    if (handles) fn(handles);
    else queuedActions.push(fn);
  };

  void loadClipperSettings()
    .then((initial) => {
      initInkadeI18n(initial.locale);
      createRoot(container).render(
        <InkadeI18nProvider>
          <PageUiRoot
            initialFloatingToolbar={initial.showFloatingToolbar}
            initialHighlightColor={initial.highlightColor}
            initialReaderFontSize={initial.readerFontSize}
            initialReaderTheme={initial.readerTheme}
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
    })
    .catch(() => {});

  const ext = getWebExt();
  ext?.runtime?.onMessage?.addListener((message, _sender, sendResponse) => {
    if (!message || typeof message !== "object") return false;
    const msg = message as {
      readonly type?: string;
      readonly kind?: "info" | "success" | "error";
      readonly text?: string;
      readonly openUrl?: string;
      readonly documentId?: string;
      readonly highlights?: readonly DocumentHighlight[];
      readonly highlightId?: string;
    };

    if (msg.type === CLIPPER_PAGE_UI_MESSAGES.showToast && msg.text) {
      const text = msg.text;
      dispatchOrQueue((h) => h.pushToast({ kind: msg.kind ?? "info", text, openUrl: msg.openUrl }));
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === CLIPPER_PAGE_UI_MESSAGES.renderHighlights) {
      const docId = msg.documentId ? asDocumentId(msg.documentId) : undefined;
      const items = msg.highlights ?? [];
      dispatchOrQueue((h) => h.setHighlightsState(docId, items));
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === CLIPPER_PAGE_UI_MESSAGES.scrollToHighlight && msg.highlightId) {
      const hlId = asHighlightId(msg.highlightId);
      dispatchOrQueue((h) => h.scrollToHighlight(hlId));
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === CLIPPER_PAGE_UI_MESSAGES.startRegionPicker) {
      dispatchOrQueue((h) => h.startRegionPicker());
      sendResponse({ ok: true });
      return true;
    }

    if (msg.type === CLIPPER_PAGE_UI_MESSAGES.toggleReader) {
      dispatchOrQueue((h) => h.toggleReader());
      sendResponse({ ok: true });
      return true;
    }

    return false;
  });
}

mountPageUi();
