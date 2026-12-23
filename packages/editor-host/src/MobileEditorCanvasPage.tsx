import {
  DOCUMENT_KINDS,
  isSafeExternalUrl,
  MOBILE_CANVAS_MODES,
  READER_MEASURES,
  READER_PAPER_MODES,
} from "@inkade/core/pure";
import type { DocumentKind } from "@inkade/core";
import { ArticleEditor } from "@inkade/editor/article";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { getLoadedMathPlugins, hasMathMarkdownSyntax, subscribeKatexLoad } from "@inkade/editor/katex-lazy";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  cn,
  createInkadeSkin,
  DEFAULT_INKADE_SKIN_ID,
  InkadeSkinBoundary,
} from "@inkade/ui/primitives";
import type React from "react";
import { Component, useCallback, useEffect, useMemo, useState } from "react";
import { ensureKatexCssLoaded } from "@inkade/editor/katex-css";
import { hydrateMobileCanvasMath } from "./mobile-editor-math-hydration.ts";
import { observeMobileOverflowFade } from "./mobile-editor-overflow-fade.ts";
import { filterQuoteComments } from "./mobile-editor-mappers.ts";
import { observeSmartTapToEdit } from "./mobile-editor-tap-to-edit.ts";
import {
  isPreloadDocId,
  reportMobileCanvasRuntimeError,
  resolveMobileCanvasCleanBody,
} from "./bridge-contract.ts";
import {
  useMobileEditorBridge,
  type MobileEditorBridgeController,
} from "./useMobileEditorBridge.ts";

const CANVAS_INKADE_SKIN = createInkadeSkin({ id: DEFAULT_INKADE_SKIN_ID });

export interface MobileEditorCanvasPageProps {
  readonly docId: string;
}

function MobileArticleReadStage({
  bridge,
}: {
  readonly bridge: MobileEditorBridgeController;
}): React.ReactElement {
  const { theme, effectiveTheme, docRecord, comments, bindings } = bridge;
  const quoteComments = useMemo(() => filterQuoteComments(comments), [comments]);
  const readerTypographyPrefs = useMemo(
    () => ({
      fontFamily: theme.readerFont,
      fontSize: theme.fontSize,
      measure: "full" as const,
      paper: theme.paperMode,
    }),
    [theme.fontSize, theme.paperMode, theme.readerFont],
  );

  return (
    <div className="min-w-0 max-w-full" data-slot="mobile-article-read-stage">
      <ArticleReader
        agentActions={{
          onAskAgent: (anchor) => bridge.handleDispatchSelection(anchor.quote, "ask_agent"),
          onOpenBinding: bridge.handleOpenBinding,
        }}
        bindings={bindings}
        commentActions={{
          onCreate: (input) => bridge.handleDispatchSelection(input.quote, "highlight"),
          onSelect: (commentId) => bridge.handleOpenMarginaliaSheet(commentId),
        }}
        comments={quoteComments}
        document={docRecord}
        enableKeyboardNav={false}
        hideMarginaliaSurface
        hideTitleHeader
        hideTypographyControl
        navigationActions={{
          onCopyQuoteLink: (anchor) => bridge.handleCopyText(anchor.quote),
          onOpenWikilink: (target) => bridge.handleNavigateWikilink(target),
        }}
        showMarginaliaRail={false}
        showToc={false}
        suppressInnerSepiaBox
        theme={effectiveTheme}
        typographyPrefs={readerTypographyPrefs}
      />
    </div>
  );
}

function MobileEditorCanvasBody({
  bridge,
}: {
  readonly bridge: MobileEditorBridgeController;
}): React.ReactElement | null {
  const {
    state,
    theme,
    effectiveTheme,
    docRecord,
    comments,
    bindings,
    outlineNodes,
    focusRootId,
    isDirty,
  } = bridge;
  const quoteComments = useMemo(() => filterQuoteComments(comments), [comments]);

  if (!state.hasReceivedDocument || isPreloadDocId(state.documentId)) {
    return null;
  }

  if (state.documentKind === DOCUMENT_KINDS.byKey.Outline) {
    return (
      <div className="min-w-0 max-w-full" data-slot="mobile-outline-stage">
        <ProseMirrorOutlineEditor
          bindings={bindings}
          documentId={docRecord.id}
          editorSessionKey={docRecord.id}
          hideHistoryActions
          hideRootBreadcrumbTitle
          initialFocusRootId={focusRootId}
          nodes={outlineNodes}
          onBatchMutate={bridge.handleOutlineBatchMutate}
          onCopyBlockLink={(_nodeId, uri) => bridge.handleCopyText(uri)}
          onFocusRootChange={bridge.handleFocusRootChange}
          onHistoryStateChange={bridge.handleOutlineHistoryChange}
          onOpenBinding={bridge.handleOpenBinding}
          onOpenDocument={bridge.handleNavigateWikilink}
          readOnly={state.mode === MOBILE_CANVAS_MODES.byKey.Read}
          ref={bridge.outlineEditorRef}
          rootTitle={docRecord.title}
        />
      </div>
    );
  }

  if (state.mode === MOBILE_CANVAS_MODES.byKey.Edit) {
    return (
      <div className="min-w-0 max-w-full" data-slot="mobile-article-edit-stage">
        <ArticleEditor
          bindings={bindings}
          borderless
          comments={quoteComments}
          defaultShowToolbar={false}
          document={docRecord}
          editorSessionKey={docRecord.id}
          fontSize={theme.fontSize}
          hideTopChrome
          isDirty={isDirty}
          onAskAgent={(anchor) => bridge.handleDispatchSelection(anchor.quote, "ask_agent")}
          onChangeMarkdown={bridge.handleArticleChangeMarkdown}
          onDirtyChange={bridge.handleArticleDirtyChange}
          onHighlightSelection={(input) => bridge.handleDispatchSelection(input.quote, "highlight")}
          onOpenBinding={bridge.handleOpenBinding}
          onOpenWikilink={(target) => bridge.handleNavigateWikilink(target)}
          onSave={bridge.handleArticleSave}
          onSelectComment={(commentId) => bridge.handleOpenMarginaliaSheet(commentId)}
          paperMode={theme.paperMode}
          readerFont={theme.readerFont}
          readerMeasure={READER_MEASURES.byKey.Full}
          ref={bridge.articleEditorRef}
          serverSyncToken={docRecord.version}
          showToolbar={false}
          stripDuplicateTitle
          suppressInnerSepiaBox
          theme={effectiveTheme}
        />
      </div>
    );
  }

  return <MobileArticleReadStage bridge={bridge} />;
}

function useColdLoadMathHydration(
  markdown: string,
  title: string,
  documentKind: DocumentKind,
  hasReceivedDocument: boolean,
): boolean {
  const cleanBody = useMemo(
    () => resolveMobileCanvasCleanBody(documentKind, markdown, title),
    [documentKind, markdown, title],
  );
  const needsMath = hasReceivedDocument && hasMathMarkdownSyntax(cleanBody);
  const [hydratedFor, setHydratedFor] = useState<string | null>(null);

  useEffect(() => {
    if (!needsMath) return;
    if (getLoadedMathPlugins() !== null) {
      setHydratedFor(cleanBody);
      return;
    }
    let cancelled = false;
    const pending = hydrateMobileCanvasMath(cleanBody);
    if (!pending) {
      setHydratedFor(cleanBody);
      return;
    }
    void pending.then(
      () => {
        if (!cancelled) setHydratedFor(cleanBody);
      },
      () => {
        // intentional-fallback: transient math chunk failures stay retryable on the next render.
        if (!cancelled) setHydratedFor(cleanBody);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [cleanBody, needsMath]);

  return !needsMath || getLoadedMathPlugins() !== null || hydratedFor === cleanBody;
}

function MobileEditorCanvasCrashFallback({
  onReload,
}: {
  readonly onReload: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="inkade-mobile-canvas flex min-h-svh w-full max-w-full flex-col items-center justify-center gap-3 bg-background px-6 text-center text-foreground"
      data-slot="mobile-editor-error-boundary"
      role="alert"
    >
      <h1 className="text-base font-semibold">{t("mobile.editor.errorBoundaryTitle")}</h1>
      <p className="max-w-sm text-sm text-muted-foreground">{t("mobile.editor.errorBoundaryDesc")}</p>
      <button
        className="rounded-md border border-border bg-primary px-3 py-1.5 text-sm font-medium text-primary-foreground"
        onClick={onReload}
        type="button"
      >
        {t("mobile.editor.reloadEditor")}
      </button>
    </div>
  );
}

interface MobileEditorCanvasErrorBoundaryProps {
  readonly children: React.ReactNode;
  readonly docId: string;
  readonly onReload?: (() => void) | undefined;
}

interface MobileEditorCanvasErrorBoundaryState {
  readonly error: Error | null;
}

/**
 * Isolates canvas render/runtime crashes inside the mobile editor WebView, renders a localized
 * recovery surface, and reports the error event to the native host over the session-token bridge.
 */
export class MobileEditorCanvasErrorBoundary extends Component<
  MobileEditorCanvasErrorBoundaryProps,
  MobileEditorCanvasErrorBoundaryState
> {
  override state: MobileEditorCanvasErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): MobileEditorCanvasErrorBoundaryState {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    reportMobileCanvasRuntimeError({
      documentId: this.props.docId,
      error,
      componentStack: info.componentStack ?? undefined,
    });
  }

  private readonly handleReload = (): void => {
    this.props.onReload?.();
    this.setState({ error: null });
  };

  override render(): React.ReactNode {
    if (this.state.error !== null) {
      return <MobileEditorCanvasCrashFallback onReload={this.handleReload} />;
    }
    return this.props.children;
  }
}

function MobileEditorCanvasContent({
  docId,
}: MobileEditorCanvasPageProps): React.ReactElement {
  // KaTeX CSS and fonts are fetched only when a math rendering path actually runs.
  useEffect(
    () =>
      subscribeKatexLoad(() => {
        void ensureKatexCssLoaded();
      }),
    [],
  );
  const { t } = useInkadeTranslation();
  const bridge = useMobileEditorBridge(docId);
  const { state, theme, canvasRootRef, handleRequestEditMode } = bridge;
  const mathReady = useColdLoadMathHydration(
    state.markdown,
    state.title,
    state.documentKind,
    state.hasReceivedDocument,
  );

  useEffect(() => {
    if (!state.hasReceivedDocument || state.mode !== MOBILE_CANVAS_MODES.byKey.Read) return;
    const container = canvasRootRef.current;
    if (!container) return;
    return observeSmartTapToEdit({
      container,
      getContext: () => ({
        documentId: state.documentId,
        documentKind: state.documentKind,
        mode: state.mode,
        hasReceivedDocument: state.hasReceivedDocument,
      }),
      onRequestEditMode: () => {
        handleRequestEditMode();
      },
    });
  }, [
    canvasRootRef,
    handleRequestEditMode,
    state.documentId,
    state.documentKind,
    state.hasReceivedDocument,
    state.mode,
  ]);

  useEffect(() => {
    if (!state.hasReceivedDocument) return;
    const container = canvasRootRef.current;
    if (!container) return;
    return observeMobileOverflowFade(container);
  }, [
    canvasRootRef,
    state.documentId,
    state.documentKind,
    state.hasReceivedDocument,
    state.mode,
  ]);

  const handleClickCapture = useCallback(
    (event: React.MouseEvent<HTMLDivElement>): void => {
      const target = event.target;
      if (!(target instanceof Element)) return;
      const anchor = target.closest<HTMLAnchorElement>("a[href]");
      if (!anchor) return;
      const href = anchor.getAttribute("href")?.trim();
      if (!href || !/^https?:\/\//i.test(href) || !isSafeExternalUrl(href)) return;
      event.preventDefault();
      event.stopPropagation();
      bridge.handleOpenExternalUrl(href);
    },
    [bridge],
  );

  const isPrewarming = !state.hasReceivedDocument || isPreloadDocId(state.documentId);
  const isSepia = theme.paperMode === READER_PAPER_MODES.byKey.Sepia;

  return (
    <InkadeSkinBoundary skin={CANVAS_INKADE_SKIN}>
      <div
        className={cn(
          "inkade-mobile-canvas min-h-svh w-full max-w-full bg-background text-foreground",
          isSepia && "inkade-paper-sepia",
        )}
        data-ime-suppressed={bridge.imeSuppressed ? "true" : undefined}
        data-mobile-canvas-prewarm={isPrewarming ? "true" : "false"}
        data-mobile-canvas-ready="true"
        data-mobile-document-id={state.documentId}
        data-mobile-kind={state.documentKind}
        data-mobile-mode={state.mode}
        data-slot="mobile-editor-canvas"
        onClickCapture={handleClickCapture}
        ref={canvasRootRef}
      >
        {bridge.saveDeliveryFailure && !isPrewarming ? (
          <p
            className="sticky top-0 z-10 border-b border-destructive/40 bg-destructive/10 px-3 py-1.5 text-xs text-destructive"
            data-slot="mobile-save-delivery-warning"
            role="status"
          >
            {t("document.saveFailed")}
          </p>
        ) : null}
        {mathReady ? <MobileEditorCanvasBody bridge={bridge} /> : null}
      </div>
    </InkadeSkinBoundary>
  );
}

export function MobileEditorCanvasPage({
  docId,
}: MobileEditorCanvasPageProps): React.ReactElement {
  return (
    <MobileEditorCanvasErrorBoundary docId={docId}>
      <MobileEditorCanvasContent docId={docId} />
    </MobileEditorCanvasErrorBoundary>
  );
}
