import {
  extractRegionFromElement,
  type ExtractedArticle,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/extractor";
import type {
  DocumentHighlight,
  DocumentId,
  HighlightColor,
  HighlightId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState } from "react";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { saveClipperSettings } from "../shared/storage/settings.ts";
import type { ClipperReaderTheme } from "../shared/storage/types.ts";
import { HighlightOverlay } from "./HighlightOverlay.tsx";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { runPageAction, sendBgMessage } from "./page-actions.ts";
import { ReaderOverlay } from "./ReaderOverlay.tsx";
import { RegionPicker } from "./RegionPicker.tsx";
import { SelectionToolbar } from "./SelectionToolbar.tsx";
import { usePageHighlights } from "./use-page-highlights.ts";
import { ToastCard, usePageToasts, type PushToast } from "./use-page-toasts.tsx";
import { usePageUiSettings } from "./use-page-ui-settings.ts";
import { useReaderState } from "./use-reader-state.ts";

export interface PageUiControllerHandles {
  pushToast: PushToast;
  setHighlightsState: (docId: DocumentId | undefined, items: readonly DocumentHighlight[]) => void;
  scrollToHighlight: (highlightId: HighlightId) => void;
  startRegionPicker: () => void;
  toggleReader: () => void;
}

export function PageUiRoot({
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
          message: { type: CLIPPER_MESSAGES.uiClipArticle, article },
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
          type: CLIPPER_MESSAGES.uiClipSelection,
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
          type: CLIPPER_MESSAGES.uiDispatchAde,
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

  const selectionBroadcastRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    return () => {
      if (selectionBroadcastRef.current !== null) {
        clearTimeout(selectionBroadcastRef.current);
      }
    };
  }, []);
  const handleSelectionChange = useCallback(
    (sel: ExtractedHighlightAnchor | null, md: string) => {
      if (selectionBroadcastRef.current !== null) {
        clearTimeout(selectionBroadcastRef.current);
      }
      selectionBroadcastRef.current = setTimeout(() => {
        selectionBroadcastRef.current = null;
        void sendBgMessage({
          type: CLIPPER_MESSAGES.selectionChanged,
          selection: sel,
          selectionMarkdown: md,
        }).catch((err) => {
          console.warn("[Inkade Clipper] Failed to broadcast selection state:", err);
        });
      }, 160);
    },
    [],
  );

  return (
    <>
      <ReaderOverlay
        article={reader.readerArticle}
        fontSize={settings.readerFontSize}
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
        theme={settings.readerTheme}
      />

      <HighlightOverlay
        documentId={documentId}
        highlights={highlights}
        onAskAde={handleAskAde}
        onDeleteHighlight={deleteHighlight}
        onOpenInInkade={(docId) =>
          void sendBgMessage({ type: CLIPPER_MESSAGES.uiOpenDoc, documentId: docId })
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
        <div className="ink-toast-stack" {...INKADE_UI_CHROME_PROPS} role="status">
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
