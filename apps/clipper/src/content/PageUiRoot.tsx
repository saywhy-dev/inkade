import {
  extractRegionFromElement,
  type ExtractedArticle,
  type ExtractedHighlightAnchor,
} from "@inkade/clipper-core/dom";
import {
  asDocumentId,
  ignoreExpectedError,
  safeDecodeUriComponent,
  type CommentColor,
  type DocumentId,
  type EntityCommentId,
  type EntityCommentRecord,
} from "@inkade/core/clipper-lite";
import { useInkadeTranslation } from "@inkade/i18n/clipper";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { buildClipPayload } from "../shared/clip-submission.ts";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { saveClipperSettings } from "../shared/storage/settings.ts";
import type {
  ClipperAccentPreset,
  ClipperReaderFontFamily,
  ClipperReaderLineHeight,
  ClipperReaderTheme,
  ClipperReaderWidth,
  ClipperSurfaceTheme,
} from "../shared/storage/types.ts";
import { computeHighlightOverlayState } from "./highlight-renderer.ts";
import { HighlightOverlay } from "./HighlightOverlay.tsx";
import { INKADE_UI_CHROME_PROPS } from "./overlay-geometry.ts";
import { formatLocalizedClipperError } from "../shared/error-format.ts";
import { runPageAction, sendBgMessage } from "./page-actions.ts";
import { ReaderOverlay } from "./ReaderOverlay.tsx";
import { RegionPicker } from "./RegionPicker.tsx";
import { SelectionToolbar } from "./SelectionToolbar.tsx";
import { usePageHighlights } from "./use-page-highlights.ts";
import { InkToast } from "./ui/InkToast.tsx";
import { usePageToasts, type PushToast } from "./use-page-toasts.tsx";
import { isHostnameBlocked, usePageUiSettings } from "./use-page-ui-settings.ts";
import { useReaderState } from "./use-reader-state.ts";

export interface PageUiControllerHandles {
  pushToast: PushToast;
  setHighlightsState: (docId: DocumentId | undefined, items: readonly EntityCommentRecord[]) => void;
  scrollToHighlight: (highlightId: EntityCommentId) => boolean;
  startRegionPicker: () => void;
  toggleReader: () => void;
}

function parseDocumentIdFromOpenUrl(openUrl: string | undefined): DocumentId | undefined {
  if (!openUrl) return undefined;
  try {
    const pathname = new URL(openUrl).pathname;
    const match = /\/docs\/([^/]+)$/.exec(pathname);
    if (!match?.[1]) return undefined;
    const decoded = safeDecodeUriComponent(match[1]);
    return decoded ? asDocumentId(decoded) : undefined;
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return undefined;
  }
}

export function PageUiRoot({
  shadowRoot,
  initialFloatingToolbar,
  initialHighlightColor,
  initialReaderTheme,
  initialReaderFontSize,
  initialReaderFontFamily,
  initialReaderLineHeight,
  initialReaderWidth,
  initialSurfaceTheme,
  initialAccentPreset,
  initialDisabledToolbarDomains,
  initialAiActionsEnabled = false,
  onBindHandles,
}: {
  readonly shadowRoot: ShadowRoot;
  readonly initialFloatingToolbar: boolean;
  readonly initialHighlightColor: CommentColor;
  readonly initialReaderTheme: ClipperReaderTheme;
  readonly initialReaderFontSize: number;
  readonly initialReaderFontFamily: ClipperReaderFontFamily;
  readonly initialReaderLineHeight: ClipperReaderLineHeight;
  readonly initialReaderWidth: ClipperReaderWidth;
  readonly initialSurfaceTheme: ClipperSurfaceTheme;
  readonly initialAccentPreset: ClipperAccentPreset;
  readonly initialDisabledToolbarDomains: readonly string[];
  readonly initialAiActionsEnabled?: boolean | undefined;
  readonly onBindHandles: (handles: PageUiControllerHandles) => void;
}) {
  const { t } = useInkadeTranslation();
  const { toasts, pushToast, dismissToast } = usePageToasts();
  const settings = usePageUiSettings({
    initialFloatingToolbar,
    initialHighlightColor,
    initialReaderTheme,
    initialReaderFontSize,
    initialReaderFontFamily,
    initialReaderLineHeight,
    initialReaderWidth,
    initialSurfaceTheme,
    initialAccentPreset,
    initialDisabledToolbarDomains,
    initialAiActionsEnabled,
  });
  const [regionPickerActive, setRegionPickerActive] = useState(false);
  const [readerScrollEl, setReaderScrollEl] = useState<HTMLElement | null>(null);
  const [readerTopClipPx, setReaderTopClipPx] = useState(0);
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
    readerScrollEl,
  });

  // Synchronize ShadowHost theme, surface & accent tokens with Clipper preferences
  useEffect(() => {
    const host = shadowRoot.host as HTMLElement | null;
    if (!host) return;
    const darkQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-color-scheme: dark)")
        : null;
    const apply = () => {
      const isDark =
        settings.surfaceTheme === "system"
          ? Boolean(darkQuery?.matches)
          : settings.surfaceTheme === "dark" || settings.surfaceTheme === "dark-dimmed";
      let resolvedSurface = settings.surfaceTheme;
      if (settings.surfaceTheme === "system") {
        resolvedSurface = isDark ? "dark" : "light";
      }
      host.setAttribute("data-ink-theme", isDark ? "dark" : "light");
      host.setAttribute("data-ink-surface", resolvedSurface);
      host.setAttribute("data-ink-accent", settings.accentPreset);
    };
    apply();
    darkQuery?.addEventListener("change", apply);
    return () => darkQuery?.removeEventListener("change", apply);
  }, [settings.accentPreset, settings.surfaceTheme, shadowRoot]);

  const hostBlocked = useMemo(
    () =>
      typeof window !== "undefined"
        ? isHostnameBlocked(window.location.hostname, settings.disabledToolbarDomains)
        : false,
    [settings.disabledToolbarDomains],
  );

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
    (
      article: ExtractedArticle,
      options?: { readonly dedupeByUrl?: boolean | undefined },
    ): Promise<boolean> =>
      runPageAction({
        message: buildClipPayload({
          kind: "article",
          article,
          ...(options?.dedupeByUrl === undefined ? {} : { dedupeByUrl: options.dedupeByUrl }),
        }),
        errorKey: "clipper.clipFailed",
        t,
        pushToast,
        onSuccess: (res) => {
          if (options?.dedupeByUrl === false) return;
          const savedDocId = parseDocumentIdFromOpenUrl(res.openUrl);
          if (savedDocId) {
            setHighlightsState(savedDocId, highlights);
          }
        },
      }),
    [highlights, pushToast, setHighlightsState, t],
  );

  const handleDisableSite = useCallback(() => {
    if (typeof window === "undefined") return;
    const host = window.location.hostname.trim().toLowerCase();
    if (!host) return;
    const prevDomains = settings.disabledToolbarDomains;
    if (prevDomains.includes(host)) return;
    const nextDomains = [...prevDomains, host];
    settings.setDisabledToolbarDomains(nextDomains);
    void saveClipperSettings({ disabledToolbarDomains: nextDomains }).catch((err) => {
      console.warn("[Inkade Clipper] Failed to persist disabled site:", err);
      settings.setDisabledToolbarDomains(prevDomains);
    });
    pushToast({
      kind: "info",
      text: t("clipper.toolbarDisabledSiteNotice", { host }),
      actionLabel: t("common.undo"),
      onAction: () => {
        settings.setDisabledToolbarDomains(prevDomains);
        void saveClipperSettings({ disabledToolbarDomains: prevDomains }).catch((err) => {
          console.warn("[Inkade Clipper] Failed to restore disabled site list:", err);
        });
      },
    });
  }, [pushToast, settings, t]);

  const readerDriftedHighlightIds = useMemo(() => {
    if (!reader.readerOpen || !reader.readerArticleEl || highlights.length === 0) return [];
    const state = computeHighlightOverlayState(document, highlights, reader.readerArticleEl);
    return state.driftedHighlights.map((h) => h.id);
  }, [highlights, reader.readerArticleEl, reader.readerOpen]);

  const handleClipSelection = useCallback(
    async (anchor: ExtractedHighlightAnchor, selectionMarkdown: string): Promise<boolean> => {
      return runPageAction({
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
        readonly url?: string | undefined;
        readonly title?: string | undefined;
        readonly quote: string;
        readonly prefixContext?: string | undefined;
        readonly suffixContext?: string | undefined;
      },
      prompt?: string,
    ): Promise<boolean> => {
      return runPageAction({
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

  const handleOpenInInkade = useCallback(
    (docId: DocumentId) => {
      void sendBgMessage({ type: CLIPPER_MESSAGES.uiOpenDoc, documentId: docId }).catch(
        (error: unknown) => {
          pushToast({
            kind: "error",
            text: t("clipper.openInInkadeFailed", {
              error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), t }),
            }),
          });
        },
      );
    },
    [pushToast, t],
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
        documentId={documentId}
        driftedHighlightIds={readerDriftedHighlightIds}
        error={reader.readerError}
        fontFamily={settings.readerFontFamily}
        fontSize={settings.readerFontSize}
        highlights={highlights}
        lineHeight={settings.readerLineHeight}
        loading={reader.readerLoading}
        onArticleElementChange={reader.setReaderArticleEl}
        onClip={async (article) => {
          await clipArticle(article);
        }}
        onClose={reader.closeReader}
        onCopiedMarkdown={() => pushToast({ kind: "success", text: t("clipper.sidePanelCopied") })}
        onOpenInInkade={handleOpenInInkade}
        onPrefsChange={(prefs) => {
          const prevPrefs = {
            readerTheme: settings.readerTheme,
            readerFontSize: settings.readerFontSize,
            readerFontFamily: settings.readerFontFamily,
            readerLineHeight: settings.readerLineHeight,
            readerWidth: settings.readerWidth,
          };
          settings.setReaderTheme(prefs.readerTheme);
          settings.setReaderFontSize(prefs.readerFontSize);
          settings.setReaderFontFamily(prefs.readerFontFamily);
          settings.setReaderLineHeight(prefs.readerLineHeight);
          settings.setReaderWidth(prefs.readerWidth);
          void saveClipperSettings(prefs).catch((err) => {
            console.warn("[Inkade Clipper] Failed to persist reader prefs:", err);
            settings.setReaderTheme(prevPrefs.readerTheme);
            settings.setReaderFontSize(prevPrefs.readerFontSize);
            settings.setReaderFontFamily(prevPrefs.readerFontFamily);
            settings.setReaderLineHeight(prevPrefs.readerLineHeight);
            settings.setReaderWidth(prevPrefs.readerWidth);
            pushToast({
              kind: "error",
              text: t("clipper.readerPrefsSaveFailed"),
            });
          });
        }}
        onRetryExtract={reader.retryExtract}
        onScrollContainerChange={setReaderScrollEl}
        onScrollToHighlight={(hlId) => {
          scrollToHighlight(hlId);
        }}
        onTopClipChange={setReaderTopClipPx}
        open={reader.readerOpen}
        theme={settings.readerTheme}
        width={settings.readerWidth}
      />

      <HighlightOverlay
        documentId={documentId}
        highlights={highlights}
        onAskAde={async (anchor, prompt) => {
          await handleAskAde(anchor, prompt);
        }}
        onCopied={() => pushToast({ kind: "success", text: t("clipper.sidePanelCopied") })}
        onDeleteHighlight={deleteHighlight}
        onLocateHighlight={scrollToHighlight}
        onOpenInInkade={handleOpenInInkade}
        onUpdateHighlight={updateHighlight}
        pulseHighlightId={pulseId}
        rootNode={reader.readerOpen && reader.readerArticleEl ? reader.readerArticleEl : undefined}
        scrollContainer={reader.readerOpen ? readerScrollEl : undefined}
        showAiAction={settings.aiActionsEnabled}
        topClipPx={reader.readerOpen ? readerTopClipPx : 0}
      />

      <SelectionToolbar
        defaultHighlightColor={settings.defaultHighlightColor}
        enabled={
          settings.floatingToolbarEnabled &&
          !hostBlocked &&
          !regionPickerActive &&
          !reader.readerLoading
        }
        onAskAde={handleAskAde}
        onClipSelection={handleClipSelection}
        onCopied={() => pushToast({ kind: "success", text: t("clipper.sidePanelCopied") })}
        onCreateHighlight={createHighlight}
        onDisableSite={handleDisableSite}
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
        showAiAction={settings.aiActionsEnabled}
      />

      <RegionPicker
        active={regionPickerActive}
        onCancel={() => setRegionPickerActive(false)}
        onSelectElement={async (element) => {
          // A region is only a fragment of the page: never let it dedupe onto (and thereby
          // replace) an existing full-page clip of the same URL.
          const ok = await clipArticle(extractRegionFromElement(element, window.location.href), {
            dedupeByUrl: false,
          });
          if (ok) setRegionPickerActive(false);
          return ok;
        }}
      />

      {toasts.length > 0 ? (
        <div className="ink-toast-stack" {...INKADE_UI_CHROME_PROPS}>
          {toasts.map((item) => (
            <InkToast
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
