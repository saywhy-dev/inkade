import { asDocumentId, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef } from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileEmptyState,
  MobileHeader,
  MobileUndoToast,
  NativeGlassCanvasHost,
} from "../../src/components/native/index.ts";
import {
  DocumentEditHeader,
  DocumentInNoteFindBar,
  DocumentMoreSheet,
  DocumentQuickViewCard,
  DocumentReadHeader,
  DocumentReaderFloatingBar,
  DocumentRelationsSheet,
  DocumentTocSheet,
  DocumentTriggerSheet,
  DocumentTypographySheet,
  EditorCanvasWebView,
  MobileEditorFormatMatrix,
  MobileEditorKeyboardToolbar,
  OutlineZoomBreadcrumbStrip,
  resolveEditBottomDockState,
  resolveKeyboardStickyView,
  useActiveKeyboardHeight,
  useDocumentDetailController,
} from "../../src/editor/index.ts";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

function firstSearchParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export default function NativeDocumentDetailScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();

  const params = useLocalSearchParams<{
    readonly docId?: string | string[];
    readonly mode?: string | string[];
    readonly nodeId?: string | string[];
  }>();
  const rawDocId = firstSearchParam(params.docId)?.trim();
  const initialMode = firstSearchParam(params.mode) === "edit" ? "edit" : "read";
  const initialNodeId = firstSearchParam(params.nodeId)?.trim() || undefined;
  const documentId: DocumentId | undefined = rawDocId ? asDocumentId(rawDocId) : undefined;

  const ctrl = useDocumentDetailController(documentId, initialMode, initialNodeId);
  const { document } = ctrl;
  const keyboardHeight = useActiveKeyboardHeight();
  const usesNativeSticky = resolveKeyboardStickyView() !== null;
  const lastMatrixCommandAtRef = useRef<number>(0);
  const prevKeyboardHeightRef = useRef<number>(keyboardHeight);

  // Close the Bear format matrix automatically if the user taps the editor canvas to bring back IME
  useEffect(() => {
    const prev = prevKeyboardHeightRef.current;
    prevKeyboardHeightRef.current = keyboardHeight;
    if (
      prev === 0 &&
      keyboardHeight > 0 &&
      ctrl.formatMatrixOpen &&
      Date.now() - lastMatrixCommandAtRef.current > 450
    ) {
      ctrl.handleCloseFormatMatrix();
    }
  }, [ctrl, keyboardHeight]);

  if (!documentId) {
    return (
      <View style={[styles.screen, { backgroundColor: theme.colors.canvas }]}>
        <MobileHeader
          variant="detail"
          title={t("common.untitled")}
          onBack={ctrl.handleNavigateBack}
        />
        <MobileEmptyState
          variant="error"
          title={t("document.notFoundOrForbidden")}
          actionLabel={t("mobile.common.back")}
          onAction={ctrl.handleNavigateBack}
        />
      </View>
    );
  }

  if (ctrl.docQuery.isLoading && !document) {
    return (
      <View style={[styles.screen, { backgroundColor: theme.colors.canvas }]}>
        <MobileHeader
          variant="detail"
          title={t("mobile.common.loading")}
          onBack={ctrl.handleNavigateBack}
        />
        <MobileEmptyState variant="loading" title={t("mobile.common.loading")} />
      </View>
    );
  }

  if (!document) {
    return (
      <View style={[styles.screen, { backgroundColor: theme.colors.canvas }]}>
        <MobileHeader
          variant="detail"
          title={t("document.loadFailedTitle")}
          onBack={ctrl.handleNavigateBack}
        />
        <MobileEmptyState
          variant="error"
          title={t("document.loadFailedTitle")}
          description={t("document.loadFailedDesc")}
          actionLabel={t("mobile.common.retry")}
          onAction={() => {
            void ctrl.docQuery.refetch();
          }}
        />
      </View>
    );
  }

  const zoomBreadcrumb = ctrl.selectionState?.zoomBreadcrumb ?? [];
  const showZoomBreadcrumb =
    ctrl.mode === "edit" &&
    (zoomBreadcrumb.length > 1 ||
      (zoomBreadcrumb.length === 1 && zoomBreadcrumb[0]?.id !== "__root__"));
  const annotationsCount = ctrl.highlights.length;
  const surfaceBg =
    theme.paperMode === "sepia" ? theme.colors.paper.background : theme.colors.canvas;
  const editDockState = resolveEditBottomDockState({
    mode: ctrl.mode,
    findOpen: ctrl.findOpen,
    formatMatrixOpen: ctrl.formatMatrixOpen,
    keyboardHeight,
    insetBottom: insets.bottom,
    usesNativeSticky,
  });
  const readHiddenBottomClearance =
    ctrl.mode === "read" && !ctrl.findOpen && ctrl.chromeHidden ? Math.max(insets.bottom, 8) : 0;

  const renderTopChrome = (): React.ReactElement => {
    if (ctrl.mode === "edit") {
      return (
        <>
          <DocumentEditHeader
            title={ctrl.displayTitle}
            canUndo={Boolean(ctrl.selectionState?.canUndo)}
            canRedo={Boolean(ctrl.selectionState?.canRedo)}
            formatMatrixOpen={ctrl.formatMatrixOpen}
            syncLabel={t(ctrl.headerSync.labelKey)}
            onDone={ctrl.handleExitEditMode}
            onUndo={() => ctrl.canvasRef.current?.execCommand("undo")}
            onRedo={() => ctrl.canvasRef.current?.execCommand("redo")}
            onOpenMore={() => ctrl.setActiveSheet({ kind: "more" })}
          />
          {showZoomBreadcrumb ? (
            <OutlineZoomBreadcrumbStrip
              items={zoomBreadcrumb}
              onSelectCrumb={(item) => ctrl.handleSelectBreadcrumb(item)}
            />
          ) : null}
        </>
      );
    }

    if (ctrl.chromeHidden && !ctrl.findOpen) {
      return (
        <Pressable
          testID="doc-chrome-reveal-zone"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.readMode)}
          onPress={() => ctrl.setChromeHidden(false)}
          style={[
            styles.revealStrip,
            {
              height: insets.top + 48,
              paddingTop: insets.top,
              backgroundColor: surfaceBg,
            },
          ]}
        >
          <View style={[styles.revealPill, { backgroundColor: theme.colors.mutedForeground }]} />
        </Pressable>
      );
    }

    return (
      <DocumentReadHeader
        title={ctrl.displayTitle}
        syncStatus={ctrl.headerSync.status}
        syncLabel={t(ctrl.headerSync.labelKey)}
        findOpen={ctrl.findOpen}
        completedTasks={ctrl.taskCounts.completed}
        totalTasks={ctrl.taskCounts.total}
        onBack={ctrl.handleNavigateBack}
        onPressTaskRing={() => ctrl.setActiveSheet({ kind: "relations", tab: "stats" })}
        onOpenFind={ctrl.handleOpenFind}
        onEnterEdit={ctrl.handleEnterEditMode}
      />
    );
  };

  let floatingCanvasOverlay: React.ReactNode = null;
  if (ctrl.findOpen) {
    floatingCanvasOverlay = (
      <View pointerEvents="box-none" style={styles.floatingBottomOverlay}>
        <DocumentInNoteFindBar
          query={ctrl.findQuery}
          currentMatch={ctrl.findMatches.current}
          totalMatches={ctrl.findMatches.total}
          onChangeQuery={ctrl.handleChangeFindQuery}
          onStepPrev={() => ctrl.handleFindStep("prev")}
          onStepNext={() => ctrl.handleFindStep("next")}
          onClose={ctrl.handleCloseFind}
        />
      </View>
    );
  } else if (ctrl.mode === "read" && !ctrl.chromeHidden) {
    floatingCanvasOverlay = (
      <View pointerEvents="box-none" style={styles.floatingBottomOverlay}>
        <DocumentReaderFloatingBar
          visible
          annotationsCount={annotationsCount}
          onOpenToc={() => ctrl.setActiveSheet({ kind: "toc" })}
          onOpenRelations={() => ctrl.setActiveSheet({ kind: "relations", tab: "annotations" })}
          onOpenTypography={() => ctrl.setActiveSheet({ kind: "typography" })}
          onOpenMore={() => ctrl.setActiveSheet({ kind: "more" })}
        />
      </View>
    );
  }

  const renderEditBottomDock = (): React.ReactElement | null => {
    if (ctrl.mode !== "edit" || ctrl.findOpen) {
      return null;
    }
    return (
      <>
        <MobileEditorKeyboardToolbar
          testID="doc-editor-keyboard-toolbar"
          docKind={document.kind}
          selection={ctrl.selectionState}
          keyboardVisible={keyboardHeight > 0}
          formatMatrixOpen={ctrl.formatMatrixOpen}
          onToggleFormatMatrix={ctrl.handleToggleFormatMatrix}
          onExecCommand={(cmd, payload) => {
            if (ctrl.formatMatrixOpen) {
              lastMatrixCommandAtRef.current = Date.now();
              ctrl.handleFormatMatrixCommand(cmd, payload);
              return;
            }
            ctrl.canvasRef.current?.execCommand(cmd, payload);
          }}
          onOpenTrigger={(triggerKind) => {
            ctrl.handleCloseFormatMatrix();
            ctrl.setActiveSheet({ kind: "trigger", triggerKind, trigger: null });
          }}
          onDismissKeyboard={ctrl.handleDismissEditorKeyboard}
        />
        <MobileEditorFormatMatrix
          visible={editDockState.showFormatMatrix}
          selection={ctrl.selectionState}
          onExecCommand={(cmd, payload) => {
            lastMatrixCommandAtRef.current = Date.now();
            ctrl.handleFormatMatrixCommand(cmd, payload);
          }}
          onOpenTrigger={(triggerKind) => {
            ctrl.handleCloseFormatMatrix();
            ctrl.setActiveSheet({ kind: "trigger", triggerKind, trigger: null });
          }}
        />
      </>
    );
  };

  return (
    <View
      testID="mobile-document-detail-screen"
      style={[styles.screen, { backgroundColor: surfaceBg }]}
    >
      {renderTopChrome()}

      <NativeGlassCanvasHost style={styles.canvasHost} overlay={floatingCanvasOverlay}>
        {ctrl.mode === "read" &&
        !ctrl.chromeHidden &&
        !ctrl.findOpen &&
        ctrl.quickViewScrollVisible &&
        ctrl.quickSummary ? (
          <DocumentQuickViewCard
            summary={ctrl.quickSummary}
            expanded={ctrl.quickViewExpanded}
            onToggle={() => ctrl.setQuickViewExpanded((prev) => !prev)}
          />
        ) : null}

        <View
          style={[
            styles.canvasWrap,
            editDockState.canvasMarginBottom > 0
              ? { marginBottom: editDockState.canvasMarginBottom }
              : undefined,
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

      {renderEditBottomDock()}

      <DocumentTocSheet
        visible={ctrl.activeSheet?.kind === "toc"}
        headings={ctrl.tocHeadings}
        onSelectHeading={(headingId) => ctrl.canvasRef.current?.scrollToHeading(headingId)}
        onClose={() => ctrl.setActiveSheet(null)}
      />

      <DocumentRelationsSheet
        visible={ctrl.activeSheet?.kind === "relations"}
        initialTab={ctrl.activeSheet?.kind === "relations" ? ctrl.activeSheet.tab : "annotations"}
        focusedHighlightId={
          ctrl.activeSheet?.kind === "relations" ? ctrl.activeSheet.highlightId : undefined
        }
        document={document}
        outlineNodes={ctrl.outlineNodes}
        spaces={ctrl.spaces}
        highlights={ctrl.highlights}
        backlinks={ctrl.backlinks}
        relatedDocs={ctrl.relatedDocs}
        workspaceDocs={ctrl.workspaceDocs}
        onNavigateDocument={(targetId) => {
          router.push(`/doc/${encodeURIComponent(targetId)}`);
        }}
        onToggleResolveHighlight={ctrl.handleToggleResolveHighlight}
        onDeleteHighlight={ctrl.handleDeleteHighlight}
        onClose={() => ctrl.setActiveSheet(null)}
      />

      <DocumentTypographySheet
        visible={ctrl.activeSheet?.kind === "typography"}
        onThemeChange={(nextTheme) => ctrl.canvasRef.current?.syncTheme(nextTheme)}
        onClose={() => ctrl.setActiveSheet(null)}
      />

      <DocumentTriggerSheet
        visible={ctrl.activeSheet?.kind === "trigger"}
        kind={ctrl.activeSheet?.kind === "trigger" ? ctrl.activeSheet.triggerKind : "slash"}
        trigger={ctrl.activeSheet?.kind === "trigger" ? ctrl.activeSheet.trigger : null}
        currentDocumentId={document.id}
        workspaceDocs={ctrl.workspaceDocs}
        onInsertText={(text, replaceFrom, replaceTo) => {
          ctrl.canvasRef.current?.insertAtTrigger(text, replaceFrom, replaceTo);
        }}
        onExecCommand={(command) => ctrl.canvasRef.current?.execCommand(command)}
        onClose={() => ctrl.setActiveSheet(null)}
      />

      <DocumentMoreSheet
        visible={ctrl.activeSheet?.kind === "more"}
        document={document}
        spaces={ctrl.spaces}
        onFindInDoc={ctrl.handleOpenFind}
        onChangeSpace={(spaceId) => {
          void ctrl.handleChangeSpace(spaceId);
        }}
        onCopyMarkdown={() => ctrl.handleCopyText(document.contentMarkdown)}
        onTogglePin={() => {
          void ctrl.handleTogglePin();
        }}
        onTrashDocument={() => {
          void ctrl.handleTrashDocument();
        }}
        onClose={() => ctrl.setActiveSheet(null)}
      />

      <MobileUndoToast
        visible={ctrl.trashToastMessage !== null}
        message={ctrl.trashToastMessage ?? ""}
        durationMs={5000}
        tone="warning"
        onUndo={ctrl.handleUndoTrash}
        onDismiss={ctrl.handleDismissTrashToast}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  canvasHost: { flex: 1, position: "relative" },
  canvasWrap: { flex: 1 },
  floatingBottomOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
  },
  revealStrip: { alignItems: "center", justifyContent: "center" },
  revealPill: { width: 40, height: 4, borderRadius: 2, opacity: 0.45 },
});
