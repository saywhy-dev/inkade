import { asDocumentId, type DocumentId } from "@inkade/core";
import { MOBILE_CANVAS_MODES, MOBILE_PAPER_MODES, MOBILE_PDF_STUDY_VIEWS } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalSearchParams } from "expo-router";
import React, { useEffect, useRef } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  DocumentCanvasSurface,
  DocumentCollapsedTopReveal,
  DocumentEditBottomDock,
  DocumentLoadFallback,
  DocumentPdfStudyView,
  DocumentSheetsHost,
  DocumentTopChrome,
  resolveEditBottomDockState,
  resolveKeyboardStickyView,
  useActiveKeyboardHeight,
  useDocumentDetailController,
} from "../../src/editor/index.ts";
import { resolveEffectiveCanvasKeyboardInsetPx } from "../../src/editor/document-keyboard-inset.ts";
import { useRequireMobileConnection } from "../../src/shell/useRequireMobileConnection.tsx";
import { useMobileTheme } from "../../src/theme/ThemeProvider.tsx";

function firstSearchParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

function parsePositivePageParam(raw: string | string[] | undefined): number | undefined {
  const trimmed = firstSearchParam(raw)?.trim();
  if (!trimmed || !/^\d+$/.test(trimmed)) return undefined;
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isSafeInteger(parsed) && parsed >= 1 ? parsed : undefined;
}

export default function NativeDocumentDetailScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connectionGate = useRequireMobileConnection();

  const params = useLocalSearchParams<{
    readonly docId?: string | string[];
    readonly mode?: string | string[];
    readonly nodeId?: string | string[];
    readonly commentId?: string | string[];
    readonly reviewDiff?: string | string[];
    readonly page?: string | string[];
  }>();
  const rawDocId = firstSearchParam(params.docId)?.trim();
  const initialMode = firstSearchParam(params.mode) === "edit" ? "edit" : "read";
  const initialNodeId = firstSearchParam(params.nodeId)?.trim() || undefined;
  const initialCommentId = firstSearchParam(params.commentId)?.trim() || undefined;
  const initialReviewDiff = firstSearchParam(params.reviewDiff) === "true";
  const initialPage = parsePositivePageParam(params.page);
  const documentId: DocumentId | undefined = rawDocId ? asDocumentId(rawDocId) : undefined;

  const ctrl = useDocumentDetailController(
    documentId,
    initialMode,
    initialNodeId,
    initialCommentId,
    initialReviewDiff,
    initialPage,
  );
  const surfaceDocument = ctrl.document ?? ctrl.canvasDocument;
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

  // Keep the canvas bottom occlusion (keyboard + toolbar / matrix deck) in sync with the native
  // dock, resetting to 0 in read mode. `canvasDocumentId` re-fires once the WebView is mounted
  // for deep-linked edit mode, where the first render has no canvas ref yet.
  const canvasDocumentId = ctrl.document?.id ?? null;
  const effectiveCanvasKeyboardInsetPx = resolveEffectiveCanvasKeyboardInsetPx({
    mode: ctrl.mode,
    keyboardHeight,
    formatMatrixOpen: ctrl.formatMatrixOpen,
    insetBottom: insets.bottom,
  });
  useEffect(() => {
    ctrl.canvasRef.current?.setKeyboardInset(effectiveCanvasKeyboardInsetPx);
  }, [canvasDocumentId, ctrl.canvasRef, effectiveCanvasKeyboardInsetPx]);

  if (connectionGate) return connectionGate;

  if (!documentId) {
    return (
      <DocumentLoadFallback
        variant="error"
        title={t("document.notFoundOrForbidden")}
        actionLabel={t("mobile.common.back")}
        onBack={ctrl.handleNavigateBack}
        onAction={ctrl.handleNavigateBack}
      />
    );
  }

  if (ctrl.docQuery.isLoading && !surfaceDocument) {
    return (
      <DocumentLoadFallback
        variant="loading"
        title={t("mobile.common.loading")}
        onBack={ctrl.handleNavigateBack}
      />
    );
  }

  if (!surfaceDocument) {
    if (ctrl.isAccessDeniedError) {
      return (
        <DocumentLoadFallback
          variant="error"
          title={t("document.notFoundOrForbidden")}
          actionLabel={t("mobile.common.back")}
          onBack={ctrl.handleNavigateBack}
          onAction={ctrl.handleNavigateBack}
        />
      );
    }
    return (
      <DocumentLoadFallback
        variant="error"
        title={t("document.loadFailedTitle")}
        description={t("document.loadFailedDesc")}
        actionLabel={t("mobile.common.retry")}
        onBack={ctrl.handleNavigateBack}
        onAction={() => {
          void ctrl.docQuery.refetch();
        }}
      />
    );
  }

  const surfaceBg =
    theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia
      ? theme.colors.paper.background
      : theme.colors.canvas;
  const editDockState = resolveEditBottomDockState({
    mode: ctrl.mode,
    findOpen: ctrl.findOpen,
    formatMatrixOpen: ctrl.formatMatrixOpen,
    keyboardHeight,
    insetBottom: insets.bottom,
    usesNativeSticky,
  });
  const readHiddenBottomClearance =
    ctrl.mode === MOBILE_CANVAS_MODES.byKey.Read && !ctrl.findOpen && ctrl.chromeHidden ? Math.max(insets.bottom, 8) : 0;
  const isCollapsedReadChrome = ctrl.mode === MOBILE_CANVAS_MODES.byKey.Read && ctrl.chromeHidden && !ctrl.findOpen;
  const showPdfStudy = ctrl.pdfStudy.hasAsset && ctrl.pdfStudy.activeView === MOBILE_PDF_STUDY_VIEWS.byKey.Pdf;

  return (
    <View
      testID="mobile-document-detail-screen"
      style={[styles.screen, { backgroundColor: surfaceBg }]}
    >
      <DocumentTopChrome ctrl={ctrl} isCollapsedReadChrome={isCollapsedReadChrome} />
      {showPdfStudy ? (
        <DocumentPdfStudyView study={ctrl.pdfStudy} />
      ) : (
        <>
          <DocumentCanvasSurface
            ctrl={ctrl}
            document={surfaceDocument}
            canvasMarginBottom={editDockState.canvasMarginBottom}
            readHiddenBottomClearance={readHiddenBottomClearance}
          />
          <DocumentCollapsedTopReveal
            visible={isCollapsedReadChrome}
            statusBarHeight={Math.max(insets.top, 24)}
            surfaceBg={surfaceBg}
            onReveal={() => ctrl.setChromeHidden(false)}
          />
          <DocumentEditBottomDock
            ctrl={ctrl}
            document={surfaceDocument}
            keyboardHeight={keyboardHeight}
            editDockState={editDockState}
            lastMatrixCommandAtRef={lastMatrixCommandAtRef}
          />
        </>
      )}
      <DocumentSheetsHost
        ctrl={ctrl}
        document={surfaceDocument}
        focusedCommentId={initialCommentId}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
});
