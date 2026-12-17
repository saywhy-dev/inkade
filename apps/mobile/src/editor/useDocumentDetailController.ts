import type {
  DocumentId,
  MobileCanvasMode,
  MobileCanvasToHostMessage,
} from "@inkade/core";
import { useOptionalSyncEngine } from "@inkade/sdk/react";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { prefetchMobileDocumentFromReplica } from "../lib/mobile-doc-prefetch.ts";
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
  const queryClient = useQueryClient();
  const syncCtx = useOptionalSyncEngine();
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const isConnected = connectionStatus === "connected";

  const [inStackTarget, setInStackTarget] = useState<{
    readonly rootDocId: DocumentId | undefined;
    readonly docId: DocumentId;
    readonly mode: MobileCanvasMode;
    readonly nodeId?: string | undefined;
    readonly commentId?: string | undefined;
  } | null>(null);
  const inStackTrailRef = useRef<
    Array<{ readonly documentId: DocumentId; readonly mode: MobileCanvasMode }>
  >([]);
  const lastRootDocIdRef = useRef<DocumentId | undefined>(documentId);

  useEffect(() => {
    if (lastRootDocIdRef.current !== documentId) {
      const matchesInStackTarget =
        inStackTarget !== null && inStackTarget.docId === documentId;
      lastRootDocIdRef.current = documentId;
      if (!matchesInStackTarget) {
        inStackTrailRef.current = [];
        setInStackTarget(null);
      }
    }
  }, [documentId, inStackTarget]);

  const activeOverride =
    inStackTarget && (inStackTarget.rootDocId === documentId || inStackTarget.docId === documentId)
      ? inStackTarget
      : null;
  const activeDocumentId = activeOverride ? activeOverride.docId : documentId;
  const activeInitialMode = activeOverride ? activeOverride.mode : initialMode;
  const activeInitialNodeId = activeOverride ? activeOverride.nodeId : initialNodeId;
  const activeInitialCommentId = activeOverride ? activeOverride.commentId : initialCommentId;

  const canvasRef = useRef<EditorCanvasWebViewHandle | null>(null);
  const latestDraftMarkdownRef = useRef<string | null>(null);
  const rebaseAppliedRef = useRef<((event: ActiveEditorRebaseEvent) => void) | null>(null);

  const [activeSheet, setActiveSheet] = useState<ActiveDocumentSheet>(null);
  const relationsQueriesEnabled = activeSheet?.kind === "relations";
  const workspaceDocsPoolEnabled =
    (activeSheet?.kind === "relations" && activeSheet.tab === "backlinks") ||
    (activeSheet?.kind === "trigger" && activeSheet.triggerKind !== "slash");
  const hasDeepLinkAnchor = Boolean(
    activeInitialNodeId?.trim() || activeInitialCommentId?.trim(),
  );

  const onRebaseApplied = useCallback((event: ActiveEditorRebaseEvent): void => {
    rebaseAppliedRef.current?.(event);
  }, []);

  const queries = useDocumentQueriesAndSync({
    documentId: activeDocumentId,
    isConnected,
    isOnline,
    relationsQueriesEnabled,
    workspaceDocsPoolEnabled,
    canvasRef,
    latestDraftMarkdownRef,
    onRebaseApplied,
  });

  const save = useDocumentSaveLifecycle({
    documentId: activeDocumentId,
    document: queries.document,
    canvasRef,
    latestDraftMarkdownRef,
    isOnline,
    syncState: queries.syncState,
    rebaseAppliedRef,
  });

  const chrome = useDocumentChromeState({
    documentId: activeDocumentId,
    initialMode: activeInitialMode,
    initialNodeId: activeInitialNodeId,
    initialCommentId: activeInitialCommentId,
    initialReviewDiff: activeOverride ? false : initialReviewDiff,
    document: queries.document,
    outlineNodes: queries.outlineNodes,
    outlineLoading: queries.outlineQuery.isLoading,
    isDirty: save.isDirty,
    canvasRef,
    activeSheet,
    onActiveSheetChange: setActiveSheet,
  });

  const clearSheet = useCallback((): void => setActiveSheet(null), []);
  const revealChrome = useCallback((): void => chrome.setChromeHidden(false), [chrome]);

  const findAndMatrix = useDocumentFindAndMatrix({
    documentId: activeDocumentId,
    initialMode: activeInitialMode,
    canvasRef,
    mode: chrome.mode,
    hasActiveSheet: activeSheet !== null,
    onClearSheet: clearSheet,
    onRevealChrome: revealChrome,
    onExitEditMode: chrome.exitEditMode,
  });

  const flushDraftBeforeDocumentSwitch = useCallback(async (): Promise<void> => {
    if (save.isDirty) {
      await canvasRef.current?.flushNow("doc_switch");
      save.persistCrashDraftNow();
    }
  }, [save]);

  const handleNavigateDocumentInStack = useCallback(
    async (targetId: DocumentId): Promise<void> => {
      const currentId = queries.document?.id ?? activeDocumentId;
      if (!currentId || targetId === currentId) return;
      await flushDraftBeforeDocumentSwitch();
      await prefetchMobileDocumentFromReplica({
        queryClient,
        documentId: targetId,
        replicaStore: syncCtx?.replicaStore,
      });
      if (inStackTrailRef.current.length >= 50) {
        inStackTrailRef.current.shift();
      }
      inStackTrailRef.current.push({ documentId: currentId, mode: chrome.mode });
      setActiveSheet(null);
      setInStackTarget({
        rootDocId: documentId,
        docId: targetId,
        mode: "read",
      });
      router.setParams({ docId: targetId, mode: "read", nodeId: "", commentId: "" });
    },
    [
      activeDocumentId,
      chrome.mode,
      documentId,
      flushDraftBeforeDocumentSwitch,
      queries.document?.id,
      queryClient,
      syncCtx?.replicaStore,
    ],
  );

  const handleNavigateBackInStack = useCallback((): void => {
    if (inStackTrailRef.current.length === 0) {
      chrome.handleNavigateBack();
      return;
    }
    void (async () => {
      await flushDraftBeforeDocumentSwitch();
      const prev = inStackTrailRef.current.pop();
      if (!prev) {
        chrome.handleNavigateBack();
        return;
      }
      await prefetchMobileDocumentFromReplica({
        queryClient,
        documentId: prev.documentId,
        replicaStore: syncCtx?.replicaStore,
      });
      setActiveSheet(null);
      if (inStackTrailRef.current.length === 0 && prev.documentId === documentId) {
        setInStackTarget(null);
      } else {
        setInStackTarget({
          rootDocId: documentId,
          docId: prev.documentId,
          mode: prev.mode,
        });
      }
      router.setParams({ docId: prev.documentId, mode: prev.mode, nodeId: "", commentId: "" });
    })();
  }, [
    chrome,
    documentId,
    flushDraftBeforeDocumentSwitch,
    queryClient,
    syncCtx?.replicaStore,
  ]);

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
    onNavigateBack: handleNavigateBackInStack,
    onNavigateToDocument: handleNavigateDocumentInStack,
  });

  const pdfStudy = useDocumentPdfStudy({
    documentId: activeDocumentId,
    isConnected,
    canvasRef,
  });

  return {
    canvasRef,
    initialMode: activeInitialMode,
    hasDeepLinkAnchor,
    ...queries,
    ...save,
    ...chrome,
    ...findAndMatrix,
    ...actions,
    handleNavigateBack: handleNavigateBackInStack,
    handleNavigateDocumentInStack,
    flushDraftBeforeDocumentSwitch,
    pdfStudy,
    handleEnterEditMode,
    handleExitEditMode,
    handleRequestEditMode,
    handleScrollDirection,
  };
}
