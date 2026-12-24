import type { DocumentId, DocumentRecord } from "@inkade/core";
import type { MobileCanvasMode, MobileCanvasToHostMessage } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { useOptionalSyncEngine } from "@inkade/client-runtime";
import type { ActiveEditorRebaseEvent } from "@inkade/sync-engine";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigation, useRouter, usePreventRemove } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { prefetchMobileDocumentFromReplica } from "../lib/mobile-doc-prefetch.ts";
import { useAppStore } from "../store/app-store.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";
import {
  exitDocumentWithFlush,
  resolveDocumentExitFallback,
} from "./editor-exit-navigation.ts";
import { useDocumentActions } from "./useDocumentActions.ts";
import {
  useDocumentChromeState,
  type ActiveDocumentSheet,
} from "./useDocumentChromeState.ts";
import { useDocumentFindAndMatrix } from "./useDocumentFindAndMatrix.ts";
import { useDocumentQueriesAndSync } from "./useDocumentQueriesAndSync.ts";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { useDocumentSaveLifecycle } from "./useDocumentSaveLifecycle.ts";
import { DOCUMENT_KINDS } from "@inkade/core";
import {
  MOBILE_CANVAS_MODES,
  MOBILE_CANVAS_TRIGGER_KINDS,
  MOBILE_PDF_STUDY_VIEWS,
} from "@inkade/core/pure";

export type { ActiveDocumentSheet };

interface InStackTrailItem {
  readonly documentId: DocumentId;
  readonly mode: MobileCanvasMode;
  readonly nodeId?: string | undefined;
  readonly commentId?: string | undefined;
  readonly page?: number | undefined;
}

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
  initialPage?: number,
) {
  const router = useRouter();
  const navigation = useNavigation();
  const queryClient = useQueryClient();
  const { t } = useInkadeTranslation();
  const syncCtx = useOptionalSyncEngine();
  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const showToast = useAppStore((s) => s.showToast);
  const isConnected = connectionStatus === "connected";

  const [inStackTarget, setInStackTarget] = useState<{
    readonly rootDocId: DocumentId | undefined;
    readonly docId: DocumentId;
    readonly mode: MobileCanvasMode;
    readonly nodeId?: string | undefined;
    readonly commentId?: string | undefined;
    readonly page?: number | undefined;
  } | null>(null);
  const inStackTrailRef = useRef<InStackTrailItem[]>([]);
  const [inStackTrailDepth, setInStackTrailDepth] = useState(0);
  const [exitPreventionDismissed, setExitPreventionDismissed] = useState(false);
  const nativeExitInFlightRef = useRef(false);
  const lastRootDocIdRef = useRef<DocumentId | undefined>(documentId);
  const disableRemovalPreventionRef = useRef<() => void>(() => undefined);
  const onPopInStackTrailRef = useRef<() => void>(() => undefined);
  const onExitDocumentRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    if (lastRootDocIdRef.current !== documentId) {
      const matchesInStackTarget =
        inStackTarget !== null && inStackTarget.docId === documentId;
      lastRootDocIdRef.current = documentId;
      if (!matchesInStackTarget) {
        inStackTrailRef.current = [];
        setInStackTrailDepth(0);
        setInStackTarget(null);
        setExitPreventionDismissed(false);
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
  const activeInitialPage = activeOverride ? activeOverride.page : initialPage;

  const canvasRef = useRef<EditorCanvasWebViewHandle | null>(null);
  const latestDraftMarkdownRef = useRef<string | null>(null);
  const rebaseAppliedRef = useRef<((event: ActiveEditorRebaseEvent) => void) | null>(null);

  const [activeSheet, setActiveSheet] = useState<ActiveDocumentSheet>(null);
  const relationsQueriesEnabled = activeSheet?.kind === "relations";
  const workspaceDocsPoolEnabled =
    (activeSheet?.kind === "relations" && activeSheet.tab === "backlinks") ||
    (activeSheet?.kind === "trigger" && activeSheet.triggerKind !== MOBILE_CANVAS_TRIGGER_KINDS.byKey.Slash);
  const hasDeepLinkAnchor = Boolean(
    activeInitialNodeId?.trim() ||
      activeInitialCommentId?.trim() ||
      activeInitialPage !== undefined,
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

  const handleFlushUnacked = useCallback((): void => {
    save.persistCrashDraftNow();
    showToast({ message: t("mobile.doc.flushUnconfirmedToast"), tone: "warning" });
  }, [save, showToast, t]);

  const chrome = useDocumentChromeState({
    documentId: activeDocumentId,
    initialMode: activeInitialMode,
    initialNodeId: activeInitialNodeId,
    initialCommentId: activeInitialCommentId,
    initialReviewDiff: activeOverride ? false : initialReviewDiff,
    document: queries.document,
    outlineNodes: queries.outlineNodes,
    outlineLoading: queries.outlineQuery.isLoading,
    comments: queries.comments,
    commentsLoaded: queries.commentsLoaded,
    isDirty: save.isDirty,
    canvasRef,
    activeSheet,
    onActiveSheetChange: setActiveSheet,
    onFlushUnacked: handleFlushUnacked,
  });

  const clearSheet = useCallback((): void => setActiveSheet(null), []);
  const revealChrome = useCallback((): void => chrome.setChromeHidden(false), [chrome]);

  const handlePopFromHardwareBack = useCallback((): void => {
    onPopInStackTrailRef.current();
  }, []);
  const handleExitFromHardwareBack = useCallback((): void => {
    onExitDocumentRef.current();
  }, []);

  const findAndMatrix = useDocumentFindAndMatrix({
    documentId: activeDocumentId,
    initialMode: activeInitialMode,
    canvasRef,
    mode: chrome.mode,
    hasActiveSheet: activeSheet !== null,
    hasInStackTrail: inStackTrailDepth > 0,
    onClearSheet: clearSheet,
    onRevealChrome: revealChrome,
    onExitEditMode: chrome.exitEditMode,
    onPopInStackTrail: handlePopFromHardwareBack,
    onExitDocument: handleExitFromHardwareBack,
  });

  const activeNodeIdRef = useRef<string | undefined>(activeInitialNodeId);
  const zoomTrail = chrome.selectionState?.zoomBreadcrumb;
  const latestZoomNode =
    zoomTrail && zoomTrail.length > 0 ? zoomTrail[zoomTrail.length - 1] : undefined;
  const nextActiveNodeId =
    latestZoomNode && latestZoomNode.id !== "__root__" ? latestZoomNode.id : activeInitialNodeId;

  const activeCommentIdRef = useRef<string | undefined>(activeInitialCommentId);
  const nextActiveCommentId =
    activeSheet?.kind === "relations"
      ? (activeSheet.commentId ?? activeInitialCommentId)
      : activeInitialCommentId;

  const activePdfPageRef = useRef<number | undefined>(activeInitialPage);

  useLayoutEffect(() => {
    activeNodeIdRef.current = nextActiveNodeId;
    activeCommentIdRef.current = nextActiveCommentId;
  }, [nextActiveCommentId, nextActiveNodeId]);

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
      inStackTrailRef.current.push({
        documentId: currentId,
        mode: chrome.mode,
        nodeId: activeNodeIdRef.current,
        commentId: activeCommentIdRef.current,
        page: activePdfPageRef.current,
      });
      setInStackTrailDepth(inStackTrailRef.current.length);
      setExitPreventionDismissed(false);
      setActiveSheet(null);
      setInStackTarget({
        rootDocId: documentId,
        docId: targetId,
        mode: MOBILE_CANVAS_MODES.byKey.Read,
      });
      router.setParams({ docId: targetId, mode: "read", nodeId: "", commentId: "", page: "" });
    },
    [
      router,
      activeDocumentId,
      chrome.mode,
      documentId,
      flushDraftBeforeDocumentSwitch,
      queries.document?.id,
      queryClient,
      syncCtx?.replicaStore,
    ],
  );

  const performEmptyTrailExit = useCallback((): void => {
    disableRemovalPreventionRef.current();
    setExitPreventionDismissed(true);
    chrome.handleNavigateBack();
  }, [chrome]);

  const handleNavigateBackInStack = useCallback((): void => {
    if (inStackTrailRef.current.length === 0) {
      performEmptyTrailExit();
      return;
    }
    void (async () => {
      await flushDraftBeforeDocumentSwitch();
      const prev = inStackTrailRef.current.pop();
      setInStackTrailDepth(inStackTrailRef.current.length);
      if (!prev) {
        performEmptyTrailExit();
        return;
      }
      await prefetchMobileDocumentFromReplica({
        queryClient,
        documentId: prev.documentId,
        replicaStore: syncCtx?.replicaStore,
      });
      setActiveSheet(null);
      const matchesRootBaseline =
        inStackTrailRef.current.length === 0 &&
        prev.documentId === documentId &&
        prev.mode === initialMode &&
        prev.nodeId === initialNodeId &&
        prev.commentId === initialCommentId &&
        prev.page === initialPage;
      if (matchesRootBaseline) {
        setInStackTarget(null);
      } else {
        setInStackTarget({
          rootDocId: documentId,
          docId: prev.documentId,
          mode: prev.mode,
          nodeId: prev.nodeId,
          commentId: prev.commentId,
          page: prev.page,
        });
      }
      router.setParams({
        docId: prev.documentId,
        mode: prev.mode,
        nodeId: prev.nodeId ?? "",
        commentId: prev.commentId ?? "",
        page: prev.page !== undefined ? String(prev.page) : "",
      });
    })();
  }, [
    router,
    documentId,
    flushDraftBeforeDocumentSwitch,
    initialCommentId,
    initialMode,
    initialNodeId,
    initialPage,
    performEmptyTrailExit,
    queryClient,
    syncCtx?.replicaStore,
  ]);

  const shouldPreventExit = (inStackTrailDepth > 0 || save.isDirty) && !exitPreventionDismissed;
  const disableRemovalPrevention = usePreventRemove(shouldPreventExit, ({ repeat }) => {
    if (inStackTrailRef.current.length > 0) {
      handleNavigateBackInStack();
      return;
    }
    if (nativeExitInFlightRef.current) return;
    nativeExitInFlightRef.current = true;
    void exitDocumentWithFlush({
      canvas: canvasRef.current,
      isDirty: save.isDirty,
      fallback: resolveDocumentExitFallback(queries.document?.spaceId),
      onFlushed: (acked) => {
        if (save.isDirty && !acked) {
          handleFlushUnacked();
        } else if (save.isDirty) {
          save.persistCrashDraftNow();
        }
      },
      navigation: {
        canGoBack: () => navigation.canGoBack(),
        back: () => {
          disableRemovalPreventionRef.current();
          setExitPreventionDismissed(true);
          repeat();
        },
        replace: (target) => {
          disableRemovalPreventionRef.current();
          setExitPreventionDismissed(true);
          router.replace(target);
        },
      },
    }).finally(() => {
      nativeExitInFlightRef.current = false;
    });
  });

  useLayoutEffect(() => {
    onPopInStackTrailRef.current = handleNavigateBackInStack;
    onExitDocumentRef.current = performEmptyTrailExit;
    disableRemovalPreventionRef.current = disableRemovalPrevention;
  });

  const handleEnterEditMode = useCallback((): void => {
    if (findAndMatrix.findOpen) findAndMatrix.handleCloseFind();
    findAndMatrix.handleCloseFormatMatrix();
    chrome.enterEditMode();
  }, [chrome, findAndMatrix]);

  const handleRequestEditMode = useCallback(
    (_request: Extract<MobileCanvasToHostMessage, { readonly kind: "request_edit_mode" }>): void => {
      if (chrome.mode !== MOBILE_CANVAS_MODES.byKey.Read) return;
      const kind = queries.document?.kind;
      if (kind !== DOCUMENT_KINDS.byKey.Article && kind !== DOCUMENT_KINDS.byKey.Outline) return;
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

  const [retainedCanvasDoc, setRetainedCanvasDoc] = useState<DocumentRecord | undefined>(
    queries.document,
  );
  if (queries.document && queries.document !== retainedCanvasDoc) {
    setRetainedCanvasDoc(queries.document);
  } else if (!queries.docQuery.isLoading && !queries.document && retainedCanvasDoc !== undefined) {
    setRetainedCanvasDoc(undefined);
  }
  const canvasDocument =
    queries.document ?? (queries.docQuery.isLoading ? retainedCanvasDoc : undefined);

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
    initialPage: activeInitialPage,
  });

  const nextActivePdfPage =
    pdfStudy.hasAsset && pdfStudy.activeView === MOBILE_PDF_STUDY_VIEWS.byKey.Pdf ? pdfStudy.currentPage : activeInitialPage;
  useLayoutEffect(() => {
    activePdfPageRef.current = nextActivePdfPage;
  }, [nextActivePdfPage]);

  return {
    canvasRef,
    canvasDocument,
    initialMode: activeInitialMode,
    hasDeepLinkAnchor,
    inStackTrailDepth,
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
