import { isSafeExternalUrl } from "@inkade/core";
import { ArticleEditor } from "@inkade/editor/article";
import { ProseMirrorOutlineEditor } from "@inkade/editor/outline";
import { ArticleReader } from "@inkade/editor/reader";
import { useInkadeTranslation } from "@inkade/i18n";
import { cn, createInkadeSkin, InkadeSkinBoundary } from "@inkade/ui/primitives";
import type React from "react";
import { useCallback, useMemo } from "react";
import { useKatexStylesheet } from "../../lib/katex-css.ts";
import { filterQuoteComments } from "./mobile-editor-mappers.ts";
import {
  isPreloadDocId,
  resolveMobileCanvasSkinId,
} from "./mobile-editor-protocol.ts";
import {
  useMobileEditorBridge,
  type MobileEditorBridgeController,
} from "./useMobileEditorBridge.ts";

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

  if (state.documentKind === "outline") {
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
          readOnly={state.mode === "read"}
          ref={bridge.outlineEditorRef}
          rootTitle={docRecord.title}
        />
      </div>
    );
  }

  if (state.mode === "edit") {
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
          readerMeasure="full"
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

export function MobileEditorCanvasPage({
  docId,
}: MobileEditorCanvasPageProps): React.ReactElement {
  useKatexStylesheet();
  const { t } = useInkadeTranslation();
  const bridge = useMobileEditorBridge(docId);
  const { state, theme } = bridge;

  const skinId = resolveMobileCanvasSkinId(theme);
  const canvasSkin = useMemo(() => createInkadeSkin({ id: skinId }), [skinId]);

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
  const isSepia = theme.paperMode === "sepia";

  return (
    <InkadeSkinBoundary skin={canvasSkin}>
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
        ref={bridge.canvasRootRef}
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
        <MobileEditorCanvasBody bridge={bridge} />
      </div>
    </InkadeSkinBoundary>
  );
}
