import type { DocumentId } from "@inkade/core";
import type { MobileCanvasMode } from "@inkade/core/pure";
import type React from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { BackHandler, Keyboard, Platform } from "react-native";
import type { EditorCanvasWebViewHandle } from "./editor-canvas-handle.ts";
import { useFormatMatrixControls } from "./useFormatMatrixControls.ts";
import { useReadingProgressTracker } from "./useReadingProgressTracker.ts";
import { MOBILE_CANVAS_MODES } from "@inkade/core/pure";

interface FindState {
  readonly open: boolean;
  readonly query: string;
  readonly matches: { readonly current: number; readonly total: number };
}

const INITIAL_FIND_STATE: FindState = {
  open: false,
  query: "",
  matches: { current: 0, total: 0 },
};

export interface UseDocumentFindAndMatrixParams {
  readonly documentId: DocumentId | undefined;
  readonly initialMode: MobileCanvasMode;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
  readonly mode: MobileCanvasMode;
  readonly hasActiveSheet: boolean;
  readonly hasInStackTrail?: boolean | undefined;
  readonly onClearSheet: () => void;
  readonly onRevealChrome: () => void;
  readonly onExitEditMode: () => void;
  readonly onPopInStackTrail?: (() => void) | undefined;
  readonly onExitDocument?: (() => void) | undefined;
}

function useAndroidDocumentBackHandler(args: {
  readonly hasActiveSheet: boolean;
  readonly findOpen: boolean;
  readonly formatMatrixOpen: boolean;
  readonly mode: MobileCanvasMode;
  readonly hasInStackTrail: boolean;
  readonly onClearSheet: () => void;
  readonly onCloseFind: () => void;
  readonly onCloseFormatMatrix: () => void;
  readonly onExitEditMode: () => void;
  readonly onPopInStackTrail?: (() => void) | undefined;
  readonly onExitDocument?: (() => void) | undefined;
}): void {
  const {
    hasActiveSheet,
    findOpen,
    formatMatrixOpen,
    mode,
    hasInStackTrail,
    onClearSheet,
    onCloseFind,
    onCloseFormatMatrix,
    onExitEditMode,
    onPopInStackTrail,
    onExitDocument,
  } = args;

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (hasActiveSheet) {
        onClearSheet();
        return true;
      }
      if (findOpen) {
        onCloseFind();
        return true;
      }
      if (formatMatrixOpen) {
        onCloseFormatMatrix();
        return true;
      }
      if (mode === MOBILE_CANVAS_MODES.byKey.Edit) {
        onExitEditMode();
        return true;
      }
      if (hasInStackTrail && onPopInStackTrail) {
        onPopInStackTrail();
        return true;
      }
      if (onExitDocument) {
        onExitDocument();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    findOpen,
    formatMatrixOpen,
    hasActiveSheet,
    hasInStackTrail,
    mode,
    onClearSheet,
    onCloseFind,
    onCloseFormatMatrix,
    onExitDocument,
    onExitEditMode,
    onPopInStackTrail,
  ]);
}

/**
 * Manages in-note Find state, Bear 2 Format Matrix keyboard/IME orchestration,
 * throttled reading-progress persistence, and Android hardware BackButton hierarchy.
 */
export function useDocumentFindAndMatrix({
  documentId,
  initialMode,
  canvasRef,
  mode,
  hasActiveSheet,
  hasInStackTrail = false,
  onClearSheet,
  onRevealChrome,
  onExitEditMode,
  onPopInStackTrail,
  onExitDocument,
}: UseDocumentFindAndMatrixParams) {
  const [find, setFind] = useState<FindState>(INITIAL_FIND_STATE);
  const { flushPendingReadingProgress, handleScrollProgress, readingProgress } =
    useReadingProgressTracker(documentId);
  const {
    formatMatrixOpen,
    handleToggleFormatMatrix,
    handleCloseFormatMatrix,
    handleDismissEditorKeyboard,
    handleFormatMatrixCommand,
  } = useFormatMatrixControls(canvasRef);

  useEffect(() => {
    flushPendingReadingProgress();
    setFind(INITIAL_FIND_STATE);
    handleCloseFormatMatrix();
  }, [canvasRef, documentId, flushPendingReadingProgress, handleCloseFormatMatrix, initialMode]);

  const handleCloseFind = useCallback((): void => {
    Keyboard.dismiss();
    setFind(INITIAL_FIND_STATE);
    canvasRef.current?.findClose();
  }, [canvasRef]);

  const handleOpenFind = useCallback((): void => {
    onClearSheet();
    onRevealChrome();
    handleCloseFormatMatrix();
    setFind((prev) => ({ ...prev, open: true }));
  }, [handleCloseFormatMatrix, onClearSheet, onRevealChrome]);

  const handleChangeFindQuery = useCallback(
    (nextQuery: string): void => {
      setFind((prev) => ({
        ...prev,
        query: nextQuery,
        matches: nextQuery.trim() ? prev.matches : { current: 0, total: 0 },
      }));
      canvasRef.current?.findSetQuery(nextQuery);
    },
    [canvasRef],
  );

  const handleFindStep = useCallback(
    (direction: "next" | "prev"): void => canvasRef.current?.findStep(direction),
    [canvasRef],
  );

  const handleFindMatches = useCallback(
    (matches: { readonly current: number; readonly total: number }): void => {
      setFind((prev) => ({ ...prev, matches }));
    },
    [],
  );

  useAndroidDocumentBackHandler({
    hasActiveSheet,
    findOpen: find.open,
    formatMatrixOpen,
    mode,
    hasInStackTrail,
    onClearSheet,
    onCloseFind: handleCloseFind,
    onCloseFormatMatrix: handleCloseFormatMatrix,
    onExitEditMode,
    onPopInStackTrail,
    onExitDocument,
  });

  return useMemo(
    () => ({
      findOpen: find.open,
      findQuery: find.query,
      findMatches: find.matches,
      formatMatrixOpen,
      handleOpenFind,
      handleCloseFind,
      handleChangeFindQuery,
      handleFindStep,
      handleFindMatches,
      handleToggleFormatMatrix,
      handleCloseFormatMatrix,
      handleDismissEditorKeyboard,
      handleFormatMatrixCommand,
      handleScrollProgress,
      readingProgress,
    }),
    [
      find.matches,
      find.open,
      find.query,
      formatMatrixOpen,
      handleChangeFindQuery,
      handleCloseFind,
      handleCloseFormatMatrix,
      handleDismissEditorKeyboard,
      handleFindMatches,
      handleFindStep,
      handleFormatMatrixCommand,
      handleOpenFind,
      handleScrollProgress,
      handleToggleFormatMatrix,
      readingProgress,
    ],
  );
}
