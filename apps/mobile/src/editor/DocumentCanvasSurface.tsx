import type { DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileEmptyState,
  NativeGlassCanvasHost,
} from "../components/native/index.ts";
import { DocumentCrashDraftBanner } from "./DocumentCrashDraftBanner.tsx";
import {
  DocumentFloatingCanvasOverlay,
  type DocumentDetailController,
} from "./DocumentDetailChromeOverlay.tsx";
import { DocumentQuickViewCard } from "./DocumentReaderChrome.tsx";
import { EditorCanvasWebView } from "./EditorCanvasWebView.tsx";

export interface DocumentCanvasSurfaceProps {
  readonly ctrl: DocumentDetailController;
  readonly document: DocumentRecord;
  readonly canvasMarginBottom: number;
  readonly readHiddenBottomClearance: number;
}

/**
 * Hosts the native glass overlay container, optional crash-draft recovery strip,
 * collapsible Read Mode AI Quick View card, and live `EditorCanvasWebView`.
 */
export function DocumentCanvasSurface({
  ctrl,
  document,
  canvasMarginBottom,
  readHiddenBottomClearance,
}: DocumentCanvasSurfaceProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const showQuickView =
    ctrl.mode === "read" &&
    !ctrl.chromeHidden &&
    !ctrl.findOpen &&
    ctrl.quickViewScrollVisible &&
    Boolean(ctrl.quickSummary);

  return (
    <NativeGlassCanvasHost
      style={styles.canvasHost}
      overlay={<DocumentFloatingCanvasOverlay ctrl={ctrl} />}
    >
      {ctrl.recoverableDraft ? (
        <DocumentCrashDraftBanner
          draft={ctrl.recoverableDraft}
          onRestore={ctrl.handleRestoreCrashDraft}
          onDiscard={ctrl.handleDiscardCrashDraft}
        />
      ) : null}

      {showQuickView && ctrl.quickSummary ? (
        <DocumentQuickViewCard
          summary={ctrl.quickSummary}
          expanded={ctrl.quickViewExpanded}
          onToggle={() => ctrl.setQuickViewExpanded((prev) => !prev)}
        />
      ) : null}

      <View
        style={[
          styles.canvasWrap,
          canvasMarginBottom > 0 ? { marginBottom: canvasMarginBottom } : undefined,
          readHiddenBottomClearance > 0
            ? { paddingBottom: readHiddenBottomClearance }
            : undefined,
        ]}
      >
        {ctrl.canvasError ? (
          <MobileEmptyState
            variant="error"
            title={t("document.loadFailedTitle")}
            description={ctrl.canvasError}
            actionLabel={t("mobile.common.retry")}
            onAction={() => {
              ctrl.setCanvasError(null);
              void ctrl.docQuery.refetch();
            }}
          />
        ) : (
          <EditorCanvasWebView
            ref={ctrl.canvasRef}
            testID="doc-editor-canvas-webview"
            document={document}
            outlineNodes={ctrl.outlineNodes}
            highlights={ctrl.highlights}
            bindings={ctrl.bindings}
            mode={ctrl.mode}
            isDirty={ctrl.isDirty}
            onReady={ctrl.handleCanvasReady}
            onSaveMarkdown={ctrl.handleSaveMarkdown}
            onOutlineBatch={ctrl.handleOutlineBatch}
            onSelectionState={ctrl.setSelectionState}
            onTriggerOpen={(trigger) => {
              ctrl.setActiveSheet({ kind: "trigger", triggerKind: trigger.kind, trigger });
            }}
            onTriggerClose={() => {
              ctrl.setActiveSheet((prev) => (prev?.kind === "trigger" ? null : prev));
            }}
            onTocUpdated={({ headings }) => ctrl.setTocHeadings(headings)}
            onScrollDirection={ctrl.handleScrollDirection}
            onScrollProgress={ctrl.handleScrollProgress}
            onDirtyState={({ dirty }) => ctrl.setIsDirty(dirty)}
            onNavigateWikilink={ctrl.handleNavigateWikilink}
            onOpenAdeBinding={ctrl.handleOpenAdeBinding}
            onOpenMarginaliaSheet={({ highlightId }) => {
              ctrl.setActiveSheet({ kind: "relations", tab: "annotations", highlightId });
            }}
            onDispatchSelection={ctrl.handleDispatchSelection}
            onCopyText={ctrl.handleCopyText}
            onOpenExternalUrl={ctrl.handleOpenExternalUrl}
            onOutlineMutated={ctrl.handleOutlineMutated}
            onRequestAiQuickView={ctrl.handleRequestAiQuickView}
            onFindMatches={ctrl.handleFindMatches}
            onOpenLibraryView={ctrl.handleOpenLibraryView}
            onLoadError={ctrl.setCanvasError}
          />
        )}
      </View>
    </NativeGlassCanvasHost>
  );
}

const styles = StyleSheet.create({
  canvasHost: { flex: 1, position: "relative" },
  canvasWrap: { flex: 1 },
});
