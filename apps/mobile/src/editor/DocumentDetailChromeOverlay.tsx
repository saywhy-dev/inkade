import type { DocumentRecord } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { Pressable, StyleSheet, View } from "react-native";
import { Defs, LinearGradient, Rect, Stop, Svg } from "react-native-svg";
import {
  MOBILE_NATIVE_I18N_KEYS,
  MobileEmptyState,
  MobileHeader,
} from "../components/native/index.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  DocumentEditHeader,
  OutlineZoomBreadcrumbStrip,
} from "./DocumentEditChrome.tsx";
import { DocumentInNoteFindBar } from "./DocumentInNoteFindBar.tsx";
import { DocumentPdfStudyToggle } from "./DocumentPdfStudyView.tsx";
import {
  DocumentReadHeader,
  DocumentReaderFloatingBar,
} from "./DocumentReaderChrome.tsx";
import { DocumentSelectionActionBar } from "./DocumentSelectionActionBar.tsx";
import { MobileEditorFormatMatrix } from "./MobileEditorFormatMatrix.tsx";
import { MobileEditorKeyboardToolbar } from "./MobileEditorKeyboardToolbar.tsx";
import type { EditBottomDockState } from "./editor-canvas-protocol.ts";
import { resolveDocumentSelectionAnchor } from "./useDocumentActions.ts";
import type { useDocumentDetailController } from "./useDocumentDetailController.ts";
import { MOBILE_CANVAS_MODES } from "@inkade/core/pure";

export type DocumentDetailController = ReturnType<typeof useDocumentDetailController>;

export function DocumentLoadFallback({
  variant,
  title,
  description,
  actionLabel,
  onBack,
  onAction,
}: {
  readonly variant: "loading" | "error";
  readonly title: string;
  readonly description?: string | undefined;
  readonly actionLabel?: string | undefined;
  readonly onBack: () => void;
  readonly onAction?: (() => void) | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View style={[styles.screen, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader variant="detail" title={title} onBack={onBack} />
      <MobileEmptyState
        variant={variant}
        title={title}
        description={description}
        actionLabel={actionLabel}
        onAction={onAction}
      />
    </View>
  );
}

export function DocumentTopChrome({
  ctrl,
  isCollapsedReadChrome,
}: {
  readonly ctrl: DocumentDetailController;
  readonly isCollapsedReadChrome: boolean;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const zoomBreadcrumb = ctrl.selectionState?.zoomBreadcrumb ?? [];
  const showZoomBreadcrumb =
    ctrl.mode === MOBILE_CANVAS_MODES.byKey.Edit &&
    (zoomBreadcrumb.length > 1 ||
      (zoomBreadcrumb.length === 1 && zoomBreadcrumb[0]?.id !== "__root__"));

  if (ctrl.mode === MOBILE_CANVAS_MODES.byKey.Edit) {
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

  if (isCollapsedReadChrome) return null;

  return (
    <>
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
        onOpenMore={() => ctrl.setActiveSheet({ kind: "more" })}
      />
      {ctrl.pdfStudy.hasAsset ? (
        <DocumentPdfStudyToggle
          activeView={ctrl.pdfStudy.activeView}
          onChangeView={ctrl.pdfStudy.setActiveView}
        />
      ) : null}
    </>
  );
}

export function DocumentFloatingCanvasOverlay({
  ctrl,
}: {
  readonly ctrl: DocumentDetailController;
}): React.ReactElement | null {
  if (ctrl.findOpen) {
    return (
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
  }

  if (ctrl.mode === MOBILE_CANVAS_MODES.byKey.Read) {
    const selection = resolveDocumentSelectionAnchor(ctrl.readSelection);
    if (selection) {
      return (
        <View pointerEvents="box-none" style={styles.floatingBottomOverlay}>
          <DocumentSelectionActionBar
            quote={selection.quote}
            onHighlightAndNote={() =>
              ctrl.setActiveSheet({ kind: "selectionNote", selection })
            }
            onExcerpt={() => {
              void ctrl.handleExcerptSelectionToDaily(selection, ctrl.handleClearSelection);
            }}
            onAiRewrite={
              ctrl.showAiShortcuts
                ? () =>
                    ctrl.setActiveSheet({ kind: "aiAde", initialTab: "rewrite", selection })
                : undefined
            }
            onCopyQuote={() => {
              void ctrl.handleCopySelectionQuote(selection, ctrl.handleClearSelection);
            }}
            onCreateTask={() => {
              void ctrl.handleCreateTaskFromSelection(selection, ctrl.handleClearSelection);
            }}
          />
        </View>
      );
    }
    if (ctrl.chromeHidden) return null;
    return (
      <View pointerEvents="box-none" style={styles.floatingBottomOverlay}>
        <DocumentReaderFloatingBar
          visible
          annotationsCount={ctrl.comments.length}
          progress={ctrl.readingProgress}
          onOpenToc={() => ctrl.setActiveSheet({ kind: "relations", tab: "toc" })}
          onOpenRelations={() => ctrl.setActiveSheet({ kind: "relations", tab: "annotations" })}
          onOpenTypography={() => ctrl.setActiveSheet({ kind: "typography" })}
          onOpenMore={() => ctrl.setActiveSheet({ kind: "more" })}
        />
      </View>
    );
  }

  return null;
}

export function DocumentCollapsedTopReveal({
  visible,
  statusBarHeight,
  surfaceBg,
  onReveal,
}: {
  readonly visible: boolean;
  readonly statusBarHeight: number;
  readonly surfaceBg: string;
  readonly onReveal: () => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!visible) return null;

  const topDissolveHeight = statusBarHeight + 18;
  const topDissolveStatusStop = `${Math.round((statusBarHeight / topDissolveHeight) * 100)}%`;
  const topDissolveMidStop = `${Math.round(((statusBarHeight + 9) / topDissolveHeight) * 100)}%`;

  return (
    <View pointerEvents="box-none" style={styles.collapsedTopOverlay}>
      <View
        pointerEvents="none"
        style={[styles.collapsedTopFade, { height: topDissolveHeight }]}
      >
        <Svg width="100%" height="100%">
          <Defs>
            <LinearGradient id="inkade-doc-top-dissolve" x1="0" y1="0" x2="0" y2="1">
              <Stop offset="0%" stopColor={surfaceBg} stopOpacity="1" />
              <Stop offset={topDissolveStatusStop} stopColor={surfaceBg} stopOpacity="0.96" />
              <Stop offset={topDissolveMidStop} stopColor={surfaceBg} stopOpacity="0.48" />
              <Stop offset="100%" stopColor={surfaceBg} stopOpacity="0" />
            </LinearGradient>
          </Defs>
          <Rect x="0" y="0" width="100%" height="100%" fill="url(#inkade-doc-top-dissolve)" />
        </Svg>
      </View>

      <Pressable
        testID="doc-chrome-reveal-zone"
        accessibilityRole="button"
        accessibilityLabel={t(MOBILE_NATIVE_I18N_KEYS.doc.readMode)}
        onPress={onReveal}
        style={[styles.revealZone, { marginTop: statusBarHeight, minHeight: 44 }]}
      />
    </View>
  );
}

export function DocumentEditBottomDock({
  ctrl,
  document,
  keyboardHeight,
  editDockState,
  lastMatrixCommandAtRef,
}: {
  readonly ctrl: DocumentDetailController;
  readonly document: DocumentRecord;
  readonly keyboardHeight: number;
  readonly editDockState: EditBottomDockState;
  readonly lastMatrixCommandAtRef: React.MutableRefObject<number>;
}): React.ReactElement | null {
  if (ctrl.mode !== MOBILE_CANVAS_MODES.byKey.Edit || ctrl.findOpen) return null;

  // The dock overlays a full-height canvas: bottom occlusion in edit mode belongs exclusively to
  // `set_keyboard_inset` (see `resolveEditBottomDockState`), so the WebView must keep the whole
  // viewport height and the toolbar floats above the text instead of shrinking it.
  return (
    <View
      testID="doc-edit-bottom-dock"
      pointerEvents="box-none"
      style={styles.editBottomDockOverlay}
    >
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
        docKind={document.kind}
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
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  editBottomDockOverlay: { position: "absolute", left: 0, right: 0, bottom: 0 },
  floatingBottomOverlay: { position: "absolute", left: 0, right: 0, bottom: 0, zIndex: 40 },
  collapsedTopOverlay: { position: "absolute", top: 0, left: 0, right: 0, zIndex: 45 },
  collapsedTopFade: { position: "absolute", top: 0, left: 0, right: 0 },
  revealZone: { width: "100%", backgroundColor: "transparent" },
});
