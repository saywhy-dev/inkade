import type {
  DocumentId,
  MobileCanvasMode,
  MobileCanvasToHostMessage,
} from "@inkade/core";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useCallback, useRef } from "react";
import { useAppStore } from "../store/app-store.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";
import { useDocumentActions } from "./useDocumentActions.ts";
import {
  useDocumentChromeState,
  type ActiveDocumentSheet,
} from "./useDocumentChromeState.ts";
import { useDocumentFindAndMatrix } from "./useDocumentFindAndMatrix.ts";
import { useDocumentQueriesAndSync } from "./useDocumentQueriesAndSync.ts";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { useDocumentSaveLifecycle } from "./useDocumentSaveLifecycle.ts";

export type { ActiveDocumentSheet };

/**
 * Facade controller composing document queries/sync/rebase, save & SQLite crash-draft
 * lifecycle, reader/edit chrome state, find/format-matrix controls, and document actions.
 */
export function useDocumentDetailController(
  documentId: DocumentId | undefined,
  initialMode: MobileCanvasMode,
  initialNodeId?: string,
  initialCommentId?: string,
  initialReviewDiff?: boolean,
) {
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const isConnected = connectionStatus === "connected";

  const canvasRef = useRef<EditorCanvasWebViewHandle | null>(null);
  const latestDraftMarkdownRef = useRef<string | null>(null);
  const rebaseAppliedRef = useRef<((event: ActiveEditorRebaseEvent) => void) | null>(null);

  const onRebaseApplied = useCallback((event: ActiveEditorRebaseEvent): void => {
    rebaseAppliedRef.current?.(event);
  }, []);

  const queries = useDocumentQueriesAndSync({
    documentId,
    isConnected,
    isOnline,
    canvasRef,
    latestDraftMarkdownRef,
    onRebaseApplied,
  });

  const save = useDocumentSaveLifecycle({
    documentId,
    document: queries.document,
    canvasRef,
    latestDraftMarkdownRef,
    isOnline,
    syncState: queries.syncState,
    rebaseAppliedRef,
  });

  const chrome = useDocumentChromeState({
    documentId,
    initialMode,
    initialNodeId,
    initialCommentId,
    initialReviewDiff,
    document: queries.document,
    outlineNodes: queries.outlineNodes,
    outlineLoading: queries.outlineQuery.isLoading,
    isDirty: save.isDirty,
    canvasRef,
  });

  const clearSheet = useCallback((): void => chrome.setActiveSheet(null), [chrome]);
  const revealChrome = useCallback((): void => chrome.setChromeHidden(false), [chrome]);

  const findAndMatrix = useDocumentFindAndMatrix({
    documentId,
    initialMode,
    canvasRef,
    mode: chrome.mode,
    hasActiveSheet: chrome.activeSheet !== null,
    onClearSheet: clearSheet,
    onRevealChrome: revealChrome,
    onExitEditMode: chrome.exitEditMode,
  });

  const handleEnterEditMode = useCallback((): void => {
    if (findAndMatrix.findOpen) findAndMatrix.handleCloseFind();
    findAndMatrix.handleCloseFormatMatrix();
    chrome.enterEditMode();
  }, [chrome, findAndMatrix]);

  const handleRequestEditMode = useCallback(
    (_request: Extract<MobileCanvasToHostMessage, { readonly kind: "request_edit_mode" }>): void => {
      if (chrome.mode !== "read") return;
      const kind = queries.document?.kind;
      if (kind !== "article" && kind !== "outline") return;
      handleEnterEditMode();
    },
    [chrome.mode, handleEnterEditMode, queries.document],
  );

  const handleExitEditMode = useCallback((): void => {
    findAndMatrix.handleCloseFormatMatrix();
    chrome.exitEditMode();
  }, [chrome, findAndMatrix]);

  const handleScrollDirection = useCallback(
    (payload: { readonly direction: "up" | "down"; readonly scrollY: number }): void => {
      chrome.handleScrollDirection(payload, findAndMatrix.findOpen);
    },
    [chrome, findAndMatrix.findOpen],
  );

  const actions = useDocumentActions({
    document: queries.document,
    displayTitle: queries.displayTitle,
    workspaceDocs: queries.workspaceDocs,
    canvasRef,
    onOpenAiAde: (initialTab, selection) =>
      chrome.setActiveSheet({ kind: "aiAde", initialTab, selection }),
    onNavigateBack: chrome.handleNavigateBack,
  });

  const pdfStudy = useDocumentPdfStudy({
    documentId,
    isConnected,
    canvasRef,
  });

  return {
    canvasRef,
    ...queries,
    ...save,
    ...chrome,
    ...findAndMatrix,
    ...actions,
    pdfStudy,
    handleEnterEditMode,
    handleExitEditMode,
    handleRequestEditMode,
    handleScrollDirection,
  };
}
