import type { DocumentId, MobileCanvasMode, MobileEditorCommand } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BackHandler, Keyboard, Platform } from "react-native";
import { saveDocumentReadingProgress } from "../storage/reading-progress.ts";
import {
  closeFormatMatrixWithImeRestore,
  dismissEditorKeyboardAndMatrix,
  execFormatMatrixCommand,
  openFormatMatrixWithImeDismiss,
} from "./editor-canvas-protocol.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

const READING_PROGRESS_THROTTLE_MS = 1000;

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
  readonly onClearSheet: () => void;
  readonly onRevealChrome: () => void;
  readonly onExitEditMode: () => void;
}

function useReadingProgressTracker(documentId: DocumentId | undefined) {
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingProgressRef = useRef<{ readonly docId: string; readonly progress: number } | null>(
    null,
  );
  const lastProgressSavedAtRef = useRef<number>(0);

  const flushPendingReadingProgress = useCallback((): void => {
    if (progressTimerRef.current !== null) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const pending = pendingProgressRef.current;
    if (!pending) return;
    pendingProgressRef.current = null;
    lastProgressSavedAtRef.current = Date.now();
    saveDocumentReadingProgress(pending.docId, pending.progress);
  }, []);

  useEffect(() => () => flushPendingReadingProgress(), [flushPendingReadingProgress]);

  const handleScrollProgress = useCallback(
    (progress: number): void => {
      if (!documentId || !Number.isFinite(progress)) return;
      pendingProgressRef.current = { docId: documentId, progress };
      const elapsed = Date.now() - lastProgressSavedAtRef.current;
      if (elapsed >= READING_PROGRESS_THROTTLE_MS) {
        flushPendingReadingProgress();
        return;
      }
      if (progressTimerRef.current === null) {
        const waitMs = Math.max(50, READING_PROGRESS_THROTTLE_MS - elapsed);
        progressTimerRef.current = setTimeout(() => flushPendingReadingProgress(), waitMs);
      }
    },
    [documentId, flushPendingReadingProgress],
  );

  return { flushPendingReadingProgress, handleScrollProgress };
}

function useAndroidDocumentBackHandler(args: {
  readonly hasActiveSheet: boolean;
  readonly findOpen: boolean;
  readonly formatMatrixOpen: boolean;
  readonly mode: MobileCanvasMode;
  readonly onClearSheet: () => void;
  readonly onCloseFind: () => void;
  readonly onCloseFormatMatrix: () => void;
  readonly onExitEditMode: () => void;
}): void {
  const {
    hasActiveSheet,
    findOpen,
    formatMatrixOpen,
    mode,
    onClearSheet,
    onCloseFind,
    onCloseFormatMatrix,
    onExitEditMode,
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
      if (mode === "edit") {
        onExitEditMode();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    findOpen,
    formatMatrixOpen,
    hasActiveSheet,
    mode,
    onClearSheet,
    onCloseFind,
    onCloseFormatMatrix,
    onExitEditMode,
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
  onClearSheet,
  onRevealChrome,
  onExitEditMode,
}: UseDocumentFindAndMatrixParams) {
  const [find, setFind] = useState<FindState>(INITIAL_FIND_STATE);
  const [formatMatrixOpen, setFormatMatrixOpen] = useState(false);
  const { flushPendingReadingProgress, handleScrollProgress } =
    useReadingProgressTracker(documentId);

  useEffect(() => {
    flushPendingReadingProgress();
    setFind(INITIAL_FIND_STATE);
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
  }, [canvasRef, documentId, flushPendingReadingProgress, initialMode]);

  const handleCloseFind = useCallback((): void => {
    Keyboard.dismiss();
    setFind(INITIAL_FIND_STATE);
    canvasRef.current?.findClose();
  }, [canvasRef]);

  const handleOpenFind = useCallback((): void => {
    onClearSheet();
    onRevealChrome();
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
    setFind((prev) => ({ ...prev, open: true }));
  }, [canvasRef, onClearSheet, onRevealChrome]);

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

  const handleToggleFormatMatrix = useCallback((): void => {
    setFormatMatrixOpen((prev) => {
      if (!prev) {
        openFormatMatrixWithImeDismiss(canvasRef.current, () => Keyboard.dismiss());
        return true;
      }
      closeFormatMatrixWithImeRestore(canvasRef.current);
      return false;
    });
  }, [canvasRef]);

  const handleCloseFormatMatrix = useCallback((): void => {
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
  }, [canvasRef]);

  const handleDismissEditorKeyboard = useCallback((): void => {
    dismissEditorKeyboardAndMatrix(canvasRef.current, () => Keyboard.dismiss());
    setFormatMatrixOpen(false);
  }, [canvasRef]);

  const handleFormatMatrixCommand = useCallback(
    (command: MobileEditorCommand, payload?: Readonly<Record<string, unknown>>): void => {
      execFormatMatrixCommand(canvasRef.current, command, payload);
    },
    [canvasRef],
  );

  useAndroidDocumentBackHandler({
    hasActiveSheet,
    findOpen: find.open,
    formatMatrixOpen,
    mode,
    onClearSheet,
    onCloseFind: handleCloseFind,
    onCloseFormatMatrix: handleCloseFormatMatrix,
    onExitEditMode,
  });

  return {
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
  };
}
