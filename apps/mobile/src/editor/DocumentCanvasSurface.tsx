import type { DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useRouter } from "expo-router";
import React, { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import {
  MobileEmptyState,
  NativeGlassCanvasHost,
} from "../components/native/index.ts";
import { buildMobileSpaceRoutePath } from "../shell/deep-link-mapper.ts";
import { DocumentCrashDraftBanner } from "./DocumentCrashDraftBanner.tsx";
import {
  DocumentFloatingCanvasOverlay,
  type DocumentDetailController,
} from "./DocumentDetailChromeOverlay.tsx";
import { DocumentFirstFrameVeil } from "./DocumentFirstFrameVeil.tsx";
import { DocumentMetadataStrip, DocumentQuickViewCard } from "./DocumentReaderChrome.tsx";
import { useEditorCanvasSessionFence } from "./EditorCanvasSessionFence.tsx";
import { EditorCanvasWebView, type CanvasInitState } from "./EditorCanvasWebView.tsx";
import { MOBILE_CANVAS_MODES } from "@inkade/core/pure";

type DocumentCanvasWebViewComponent = typeof EditorCanvasWebView;

let canvasWebViewForTesting: DocumentCanvasWebViewComponent | null = null;

/**
 * Test seam: replaces only the WebView transport boundary for the duration of a test file without
 * global `mock.module` state leaking into sibling test files.
 */
export function setDocumentCanvasWebViewForTesting(
  component: DocumentCanvasWebViewComponent | null,
): void {
  canvasWebViewForTesting = component;
}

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
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const showQuickView =
    ctrl.mode === MOBILE_CANVAS_MODES.byKey.Read &&
    !ctrl.chromeHidden &&
    !ctrl.findOpen &&
    ctrl.quickViewScrollVisible &&
    Boolean(ctrl.quickSummary);
  const showMetaStrip = ctrl.mode === MOBILE_CANVAS_MODES.byKey.Read && !ctrl.chromeHidden && ctrl.metaStripVisible;
  const metaSpace = ctrl.spaces.find((space) => space.id === document.spaceId) ?? null;
  const CanvasWebView = canvasWebViewForTesting ?? EditorCanvasWebView;
  const sessionFence = useEditorCanvasSessionFence();
  const [canvasInitState, setCanvasInitState] = useState<CanvasInitState>("loading");

  useEffect(() => {
    setCanvasInitState("loading");
  }, [document.id, sessionFence.fenceEpoch]);

  const handleCanvasReset = useCallback((): void => {
    setCanvasInitState("loading");
    ctrl.resetCanvasReady();
  }, [ctrl]);

  const showNativeFirstFrame =
    !ctrl.canvasReady &&
    !ctrl.canvasError &&
    canvasInitState === "loading" &&
    sessionFence.isReusableInStack;

  return (
    <NativeGlassCanvasHost
      style={styles.canvasHost}
      overlay={<DocumentFloatingCanvasOverlay ctrl={ctrl} />}
    >
      {showMetaStrip ? (
        <DocumentMetadataStrip
          title={ctrl.displayTitle}
          space={metaSpace}
          kind={document.kind}
          tagCount={document.tags.length}
          onPress={() => ctrl.setActiveSheet({ kind: "relations", tab: "stats" })}
          onPressSpace={(spaceId) => router.push(buildMobileSpaceRoutePath(spaceId))}
        />
      ) : null}

      {ctrl.recoverableDraft ? (
        <DocumentCrashDraftBanner
          draft={ctrl.recoverableDraft}
          currentMarkdown={document.contentMarkdown}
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
        testID="doc-canvas-wrap"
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
              setCanvasInitState("loading");
              ctrl.setCanvasError(null);
              void ctrl.docQuery.refetch();
            }}
          />
        ) : (
          <>
            {showNativeFirstFrame ? (
              <DocumentFirstFrameVeil
                document={document}
                displayTitle={ctrl.displayTitle}
                mode={ctrl.mode}
                outlineNodes={ctrl.outlineNodes}
                outlineLoading={ctrl.outlineQuery.isLoading}
                hasDeepLinkAnchor={ctrl.hasDeepLinkAnchor}
                onOpenWikilink={ctrl.handleNavigateWikilink}
                onOpenLink={ctrl.handleOpenExternalUrl}
              />
            ) : null}
            <CanvasWebView
              ref={ctrl.canvasRef}
              testID="doc-editor-canvas-webview"
              document={document}
              outlineNodes={ctrl.outlineNodes}
              comments={ctrl.comments}
              bindings={ctrl.bindings}
              mode={ctrl.mode}
              isDirty={ctrl.isDirty}
              displayTitle={ctrl.displayTitle}
              outlineLoading={ctrl.outlineQuery.isLoading}
              hasDeepLinkAnchor={ctrl.hasDeepLinkAnchor}
              suppressLoadingOverlay
              onBeforeDocumentSwitch={ctrl.flushDraftBeforeDocumentSwitch}
              onCanvasReset={handleCanvasReset}
              onInitStateChange={setCanvasInitState}
              onReady={ctrl.handleCanvasReady}
            onSaveMarkdown={ctrl.handleSaveMarkdown}
            onOutlineBatch={(payload) => {
              void ctrl.handleOutlineBatch(payload);
            }}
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
            onRewriteApplied={ctrl.handleRewriteApplied}
            onNavigateWikilink={ctrl.handleNavigateWikilink}
            onOpenAdeBinding={ctrl.handleOpenAdeBinding}
            onOpenMarginaliaSheet={({ commentId }) => {
              ctrl.setActiveSheet({ kind: "relations", tab: "annotations", commentId });
            }}
            onDispatchSelection={ctrl.handleDispatchSelection}
            onReadSelectionChange={ctrl.handleReadSelectionChange}
            onRequestEditMode={ctrl.handleRequestEditMode}
            onCopyText={ctrl.handleCopyText}
            onOpenExternalUrl={ctrl.handleOpenExternalUrl}
            onFindMatches={ctrl.handleFindMatches}
            onOpenLibraryView={ctrl.handleOpenLibraryView}
            onLoadError={ctrl.setCanvasError}
          />
          </>
        )}
      </View>
    </NativeGlassCanvasHost>
  );
}

const styles = StyleSheet.create({
  canvasHost: { flex: 1, position: "relative" },
  canvasWrap: { flex: 1, position: "relative" },
});
