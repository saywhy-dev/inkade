import { asDocumentId, type DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { MenuDotsIcon } from "@solar-icons/react-native/linear/menu-dots";
import { router, useLocalSearchParams } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileEmptyState,
  MobileHeader,
  MobileUndoToast,
} from "../../src/components/native/index.ts";
import {
  DocumentEditHeader,
  DocumentMoreSheet,
  DocumentQuickViewCard,
  DocumentReaderFloatingBar,
  DocumentRelationsSheet,
  DocumentTocSheet,
  DocumentTriggerSheet,
  DocumentTypographySheet,
  EditorCanvasWebView,
  MobileEditorKeyboardToolbar,
  OutlineZoomBreadcrumbStrip,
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

  if (!documentId) {
    return (
      <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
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
      <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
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
      <View style={[styles.screen, { backgroundColor: theme.colors.background }]}>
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
  const relationsCount =
    ctrl.highlights.length + ctrl.backlinks.length + ctrl.relatedDocs.length;
  const surfaceBg = theme.colors.paper.background || theme.colors.background;
  const showReadSyncPill = ctrl.headerSync.status !== "synced";
  const editKeyboardMarginBottom =
    ctrl.mode === "edit" && usesNativeSticky && keyboardHeight > 0
      ? Math.max(0, keyboardHeight - insets.bottom)
      : 0;
  const readHiddenBottomClearance =
    ctrl.mode === "read" && ctrl.chromeHidden ? Math.max(insets.bottom, 8) : 0;

  const renderTopChrome = (): React.ReactElement => {
    if (ctrl.mode === "edit") {
      return (
        <>
          <DocumentEditHeader
            title={ctrl.displayTitle}
            canUndo={Boolean(ctrl.selectionState?.canUndo)}
            canRedo={Boolean(ctrl.selectionState?.canRedo)}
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

    if (ctrl.chromeHidden) {
      return (
        <Pressable
          testID="doc-chrome-reveal-zone"
          accessibilityRole="button"
          accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.readMode)}
          onPress={() => ctrl.setChromeHidden(false)}
          style={[
            styles.revealStrip,
            { paddingTop: Math.max(insets.top, 8), backgroundColor: surfaceBg },
          ]}
        >
          <View style={[styles.revealPill, { backgroundColor: theme.colors.border }]} />
        </Pressable>
      );
    }

    return (
      <MobileHeader
        variant="detail"
        title={ctrl.displayTitle}
        {...(showReadSyncPill
          ? { syncStatus: ctrl.headerSync.status, syncLabel: t(ctrl.headerSync.labelKey) }
          : {})}
        onBack={ctrl.handleNavigateBack}
        actions={[
          {
            key: "more",
            icon: <MenuDotsIcon size={20} color={theme.colors.foreground} />,
            accessibilityLabel: t(MOBILE_NATIVE_I18N_KEYS.common.moreActions),
            onPress: () => ctrl.setActiveSheet({ kind: "more" }),
            testID: "doc-header-more-btn",
          },
        ]}
      />
    );
  };

  return (
    <View
      testID="mobile-document-detail-screen"
      style={[styles.screen, { backgroundColor: surfaceBg }]}
    >
      {renderTopChrome()}

      {ctrl.mode === "read" && !ctrl.chromeHidden && ctrl.quickSummary ? (
        <DocumentQuickViewCard
          summary={ctrl.quickSummary}
          expanded={ctrl.quickViewExpanded}
          onToggle={() => ctrl.setQuickViewExpanded((prev) => !prev)}
        />
      ) : null}

      <View
        style={[
          styles.canvasWrap,
          editKeyboardMarginBottom > 0 ? { marginBottom: editKeyboardMarginBottom } : undefined,
          readHiddenBottomClearance > 0 ? { paddingBottom: readHiddenBottomClearance } : undefined,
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
            onRequestAiQuickView={() => {
              ctrl.setChromeHidden(false);
              ctrl.setQuickViewExpanded(true);
            }}
            onLoadError={ctrl.setCanvasError}
          />
        )}
      </View>

      {ctrl.mode === "read" ? (
        <DocumentReaderFloatingBar
          visible={!ctrl.chromeHidden}
          relationsCount={relationsCount}
          onOpenToc={() => ctrl.setActiveSheet({ kind: "toc" })}
          onOpenRelations={() => ctrl.setActiveSheet({ kind: "relations", tab: "annotations" })}
          onOpenTypography={() => ctrl.setActiveSheet({ kind: "typography" })}
          onEnterEdit={ctrl.handleEnterEditMode}
          onOpenMore={() => ctrl.setActiveSheet({ kind: "more" })}
        />
      ) : (
        <MobileEditorKeyboardToolbar
          testID="doc-editor-keyboard-toolbar"
          docKind={document.kind}
          selection={ctrl.selectionState}
          keyboardVisible={keyboardHeight > 0}
          onExecCommand={(cmd) => ctrl.canvasRef.current?.execCommand(cmd)}
          onOpenTrigger={(triggerKind) => {
            ctrl.setActiveSheet({ kind: "trigger", triggerKind, trigger: null });
          }}
          onDismissKeyboard={() => ctrl.canvasRef.current?.execCommand("blur")}
        />
      )}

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
  canvasWrap: { flex: 1 },
  revealStrip: { alignItems: "center", justifyContent: "center", paddingBottom: 6 },
  revealPill: { width: 40, height: 4, borderRadius: 2, opacity: 0.45 },
});
