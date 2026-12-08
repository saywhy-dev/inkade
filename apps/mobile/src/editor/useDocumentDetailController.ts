import {
  asDocumentId,
  isSafeExternalUrl,
  resolveDocumentDisplayTitle,
  type DocumentHighlight,
  type DocumentId,
  type HighlightId,
  type MobileCanvasBreadcrumbItem,
  type MobileCanvasMode,
  type MobileCanvasSelectionState,
  type MobileCanvasTocHeading,
  type MobileCanvasTrigger,
  type MobileCanvasTriggerKind,
  type MobileEditorCommand,
  type MobileSelectionIntent,
  type ParsedOutlineBatchOperation,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeBacklinks,
  useInkadeDocument,
  useInkadeDocuments,
  useInkadeHighlights,
  useInkadeOutlineNodes,
  useInkadeRelatedDocuments,
  useInkadeSpaces,
  useInkadeThreadBindings,
  useLocalFirstHighlightMutations,
  useLocalFirstOutlineBatch,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstSaveDocumentContent,
  useLocalFirstTrashRestoreDocument,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BackHandler, Keyboard, Linking, Platform } from "react-native";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { saveDocumentReadingProgress } from "../storage/reading-progress.ts";
import { useAppStore } from "../store/app-store.ts";
import { type DocumentRelationsTab } from "./DocumentRelationsSheet.tsx";
import { countDocumentChecklistTasks } from "./document-inspector-helpers.ts";
import {
  extractDocumentQuickSummary,
  findMobileWorkspaceDocByTarget,
  resolveDocumentHeaderSyncStatus,
  resolveQuickViewVisibleForScroll,
  shouldHideReaderChrome,
} from "./editor-canvas-mappers.ts";
import {
  closeFormatMatrixWithImeRestore,
  dismissEditorKeyboardAndMatrix,
  execFormatMatrixCommand,
  openFormatMatrixWithImeDismiss,
} from "./editor-canvas-protocol.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

export type ActiveDocumentSheet =
  | null
  | { readonly kind: "toc" }
  | {
      readonly kind: "relations";
      readonly tab: DocumentRelationsTab;
      readonly highlightId?: string | undefined;
    }
  | { readonly kind: "typography" }
  | { readonly kind: "more" }
  | {
      readonly kind: "trigger";
      readonly triggerKind: MobileCanvasTriggerKind;
      readonly trigger: MobileCanvasTrigger | null;
    };

const READING_PROGRESS_THROTTLE_MS = 1000;
const RELATED_DOCS_FETCH_LIMIT = 8;

export function useDocumentDetailController(
  documentId: DocumentId | undefined,
  initialMode: MobileCanvasMode,
  initialNodeId?: string,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  const connectionStatus = useAppStore((s) => s.connection.status);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const isConnected = connectionStatus === "connected";

  const canvasRef = useRef<EditorCanvasWebViewHandle | null>(null);
  const zoomResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingProgressRef = useRef<{ readonly docId: string; readonly progress: number } | null>(
    null,
  );
  const lastProgressSavedAtRef = useRef<number>(0);
  const trashedPendingExitRef = useRef(false);
  const appliedInitialNodeKeyRef = useRef<string | null>(null);
  const [canvasReady, setCanvasReady] = useState(false);

  const [mode, setMode] = useState<MobileCanvasMode>(initialMode);
  const [chromeHidden, setChromeHidden] = useState(false);
  const [readerScrollY, setReaderScrollY] = useState(0);
  const [quickViewScrollVisible, setQuickViewScrollVisible] = useState(true);
  const [quickViewExpanded, setQuickViewExpanded] = useState(false);
  const [isDirty, setIsDirty] = useState(false);
  const [tocHeadings, setTocHeadings] = useState<readonly MobileCanvasTocHeading[]>([]);
  const [selectionState, setSelectionState] = useState<MobileCanvasSelectionState | null>(null);
  const [activeSheet, setActiveSheet] = useState<ActiveDocumentSheet>(null);
  const [trashToastMessage, setTrashToastMessage] = useState<string | null>(null);
  const [canvasError, setCanvasError] = useState<string | null>(null);
  const [findOpen, setFindOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [findMatches, setFindMatches] = useState<{
    readonly current: number;
    readonly total: number;
  }>({ current: 0, total: 0 });
  const [formatMatrixOpen, setFormatMatrixOpen] = useState(false);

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

  useEffect(() => {
    flushPendingReadingProgress();
    setMode(initialMode);
    setChromeHidden(false);
    setReaderScrollY(0);
    setQuickViewScrollVisible(initialMode === "read");
    setQuickViewExpanded(false);
    setIsDirty(false);
    setTocHeadings([]);
    setSelectionState(null);
    setActiveSheet(null);
    setCanvasError(null);
    setFindOpen(false);
    setFindQuery("");
    setFindMatches({ current: 0, total: 0 });
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
  }, [documentId, flushPendingReadingProgress, initialMode]);

  useEffect(
    () => () => {
      if (zoomResetTimerRef.current !== null) clearTimeout(zoomResetTimerRef.current);
      flushPendingReadingProgress();
    },
    [flushPendingReadingProgress],
  );

  const docQuery = useInkadeDocument(documentId, { enabled: isConnected && Boolean(documentId) });
  const document = docQuery.data;

  const outlineQuery = useInkadeOutlineNodes(documentId, {
    enabled: isConnected && Boolean(documentId) && document?.kind === "outline",
  });
  const highlightsQuery = useInkadeHighlights(documentId, {
    enabled: isConnected && Boolean(documentId),
  });
  const backlinksQuery = useInkadeBacklinks(documentId, {
    enabled: isConnected && isOnline && Boolean(documentId),
  });
  const relatedQuery = useInkadeRelatedDocuments(documentId, RELATED_DOCS_FETCH_LIMIT, {
    enabled: isConnected && isOnline && Boolean(documentId),
  });
  const bindingsQuery = useInkadeThreadBindings(documentId ? { documentId } : {}, {
    enabled: isConnected && isOnline && Boolean(documentId),
  });
  const workspaceDocsQuery = useInkadeDocuments({ limit: 300 }, { enabled: isConnected });
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const syncState = useSyncEngineState();

  const saveContentMutation = useLocalFirstSaveDocumentContent({
    onError: () => {
      showToast({ message: t("document.saveFailed"), tone: "error" });
    },
  });
  const outlineBatchMutation = useLocalFirstOutlineBatch({
    onError: () => {
      showToast({ message: t("document.saveFailed"), tone: "error" });
    },
  });
  const patchMetaMutation = useLocalFirstPatchDocumentMeta();
  const trashRestoreMutation = useLocalFirstTrashRestoreDocument();
  const highlightMutations = useLocalFirstHighlightMutations();

  const highlights = useMemo(() => highlightsQuery.data ?? [], [highlightsQuery.data]);
  const backlinks = useMemo(() => backlinksQuery.data ?? [], [backlinksQuery.data]);
  const relatedDocs = useMemo(
    () => (relatedQuery.data ?? []).slice(0, RELATED_DOCS_FETCH_LIMIT),
    [relatedQuery.data],
  );
  const outlineNodes = document?.kind === "outline" ? outlineQuery.data : undefined;
  const taskCounts = useMemo(
    () =>
      document
        ? countDocumentChecklistTasks({
            kind: document.kind,
            contentMarkdown: document.contentMarkdown,
            outlineNodes,
          })
        : { completed: 0, total: 0, remaining: 0, progress: 0 },
    [document, outlineNodes],
  );
  const bindings = useMemo(() => bindingsQuery.data ?? [], [bindingsQuery.data]);
  const workspaceDocs = useMemo(() => workspaceDocsQuery.data ?? [], [workspaceDocsQuery.data]);
  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);

  const displayTitle = useMemo(
    () =>
      document ? resolveDocumentDisplayTitle(document, t("common.untitled")) : t("common.untitled"),
    [document, t],
  );
  const quickSummary = useMemo(
    () => (document ? extractDocumentQuickSummary(document) : null),
    [document],
  );
  const headerSync = useMemo(
    () =>
      resolveDocumentHeaderSyncStatus({
        isDirty,
        isSaving: saveContentMutation.isPending || outlineBatchMutation.isPending,
        isOnline,
        syncPhase: syncState?.phase,
        conflictCount: syncState?.conflictCount,
        pendingCount: syncState?.pendingCount,
      }),
    [
      isDirty,
      isOnline,
      outlineBatchMutation.isPending,
      saveContentMutation.isPending,
      syncState?.conflictCount,
      syncState?.pendingCount,
      syncState?.phase,
    ],
  );

  const handleCanvasReady = useCallback((): void => {
    setCanvasReady(true);
  }, []);

  useEffect(() => {
    const cleanNodeId = initialNodeId?.trim();
    if (!canvasReady || !document || !cleanNodeId) return;
    const key = `${document.id}:${cleanNodeId}`;
    if (appliedInitialNodeKeyRef.current === key) return;
    if (document.kind === "outline" && outlineQuery.isLoading && !outlineQuery.data) return;

    appliedInitialNodeKeyRef.current = key;
    if (document.kind === "outline") {
      canvasRef.current?.execCommand("zoomIn", { nodeId: cleanNodeId });
    } else {
      canvasRef.current?.scrollToHeading(cleanNodeId);
    }
  }, [canvasReady, document, initialNodeId, outlineQuery.data, outlineQuery.isLoading]);

  const handleNavigateBack = useCallback((): void => {
    if (isDirty) canvasRef.current?.flushNow("navigate_back");
    if (router.canGoBack()) {
      router.back();
      return;
    }
    router.replace("/");
  }, [isDirty]);

  const handleCloseFind = useCallback((): void => {
    Keyboard.dismiss();
    setFindOpen(false);
    setFindQuery("");
    setFindMatches({ current: 0, total: 0 });
    canvasRef.current?.findClose();
  }, []);

  const handleOpenFind = useCallback((): void => {
    setActiveSheet(null);
    setChromeHidden(false);
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
    setFindOpen(true);
  }, []);

  const handleChangeFindQuery = useCallback((nextQuery: string): void => {
    setFindQuery(nextQuery);
    if (!nextQuery.trim()) {
      setFindMatches({ current: 0, total: 0 });
    }
    canvasRef.current?.findSetQuery(nextQuery);
  }, []);

  const handleFindStep = useCallback((direction: "next" | "prev"): void => {
    canvasRef.current?.findStep(direction);
  }, []);

  const handleFindMatches = useCallback(
    (payload: { readonly current: number; readonly total: number }): void => {
      setFindMatches(payload);
    },
    [],
  );

  const handleToggleFormatMatrix = useCallback((): void => {
    const next = !formatMatrixOpen;
    if (next) {
      openFormatMatrixWithImeDismiss(canvasRef.current, () => Keyboard.dismiss());
      setFormatMatrixOpen(true);
      return;
    }
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
  }, [formatMatrixOpen]);

  const handleCloseFormatMatrix = useCallback((): void => {
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
  }, []);

  const handleDismissEditorKeyboard = useCallback((): void => {
    dismissEditorKeyboardAndMatrix(canvasRef.current, () => Keyboard.dismiss());
    setFormatMatrixOpen(false);
  }, []);

  const handleFormatMatrixCommand = useCallback(
    (command: MobileEditorCommand, payload?: Readonly<Record<string, unknown>>): void => {
      execFormatMatrixCommand(canvasRef.current, command, payload);
    },
    [],
  );

  const handleEnterEditMode = useCallback((): void => {
    if (findOpen) {
      setFindOpen(false);
      setFindQuery("");
      setFindMatches({ current: 0, total: 0 });
      canvasRef.current?.findClose();
    }
    setChromeHidden(false);
    setQuickViewScrollVisible(false);
    closeFormatMatrixWithImeRestore(canvasRef.current);
    setFormatMatrixOpen(false);
    setMode("edit");
    canvasRef.current?.setMode("edit");
    canvasRef.current?.execCommand("focus");
  }, [findOpen]);

  const handleExitEditMode = useCallback((): void => {
    canvasRef.current?.flushNow("done_edit");
    dismissEditorKeyboardAndMatrix(canvasRef.current, () => Keyboard.dismiss());
    setActiveSheet(null);
    setFormatMatrixOpen(false);
    setMode("read");
    setChromeHidden(false);
    setReaderScrollY(0);
    setQuickViewScrollVisible(true);
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    const sub = BackHandler.addEventListener("hardwareBackPress", () => {
      if (activeSheet !== null) {
        setActiveSheet(null);
        return true;
      }
      if (findOpen) {
        handleCloseFind();
        return true;
      }
      if (formatMatrixOpen) {
        handleCloseFormatMatrix();
        return true;
      }
      if (mode === "edit") {
        handleExitEditMode();
        return true;
      }
      return false;
    });
    return () => sub.remove();
  }, [
    activeSheet,
    findOpen,
    formatMatrixOpen,
    handleCloseFind,
    handleCloseFormatMatrix,
    handleExitEditMode,
    mode,
  ]);

  const handleSaveMarkdown = useCallback(
    (payload: {
      readonly documentId: string;
      readonly markdown: string;
      readonly expectedVersion: number;
    }): void => {
      saveContentMutation.mutate({
        documentId: asDocumentId(payload.documentId),
        contentMarkdown: payload.markdown,
        baseVersion: payload.expectedVersion,
        immediate: true,
      });
    },
    [saveContentMutation],
  );

  const handleNavigateWikilink = useCallback(
    (target: string): void => {
      const matched = findMobileWorkspaceDocByTarget(workspaceDocs, target);
      if (matched) {
        void triggerSelectionHaptic(hapticsEnabled);
        router.push(`/doc/${encodeURIComponent(matched.id)}`);
        return;
      }
      showToast({ message: t("document.referencedDocNotFound", { target }), tone: "warning" });
    },
    [hapticsEnabled, showToast, t, workspaceDocs],
  );

  const handleOpenExternalUrl = useCallback((url: string): void => {
    if (!isSafeExternalUrl(url)) return;
    void Linking.openURL(url).catch(() => {
      /* External URL handler unavailable on device. */
    });
  }, []);

  const handleOpenAdeBinding = useCallback(
    (payload: { readonly bindingId: string; readonly deepLink?: string | null | undefined }): void => {
      if (payload.deepLink && isSafeExternalUrl(payload.deepLink)) {
        void Linking.openURL(payload.deepLink).catch(() => {
          /* Best-effort external ADE deep link open. */
        });
      }
    },
    [],
  );

  const handleDispatchSelection = useCallback(
    (payload: {
      readonly documentId: string;
      readonly quote: string;
      readonly intent?: MobileSelectionIntent | undefined;
    }): void => {
      const cleanQuote = payload.quote.trim();
      if (!cleanQuote) return;

      if (payload.intent === "highlight") {
        const targetDocId = asDocumentId(payload.documentId);
        highlightMutations.create.mutate(
          {
            documentId: targetDocId,
            input: { quote: cleanQuote, color: "amber", noteMarkdown: "" },
            baseDocVersion: document?.version,
          },
          {
            onSuccess: () => {
              void Promise.all(
                inkadeInvalidations.highlightChanged(queryClient, {
                  documentId: targetDocId,
                }),
              );
              void triggerOutcomeHaptic(hapticsEnabled, "success");
              showToast({ message: t("document.highlightCreated"), tone: "success" });
            },
            onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
          },
        );
        return;
      }

      void triggerSelectionHaptic(hapticsEnabled);
      router.push({
        pathname: "/capture",
        params: {
          target: "inbox",
          title: displayTitle,
          text: `> ${cleanQuote}\n\n[[${displayTitle}]]`,
        },
      });
    },
    [
      displayTitle,
      document?.version,
      hapticsEnabled,
      highlightMutations.create,
      queryClient,
      showToast,
      t,
    ],
  );

  const handleOutlineBatch = useCallback(
    (payload: {
      readonly documentId: string;
      readonly operations: readonly ParsedOutlineBatchOperation[];
    }): void => {
      if (payload.operations.length === 0) return;
      outlineBatchMutation.mutate({
        documentId: asDocumentId(payload.documentId),
        ...(document?.dailyDate ? { dailyDate: document.dailyDate } : {}),
        operations: payload.operations,
      });
    },
    [document?.dailyDate, outlineBatchMutation],
  );

  const handleCopyText = useCallback(
    (text: string): void => {
      void Clipboard.setStringAsync(text)
        .then(() => {
          void triggerSelectionHaptic(hapticsEnabled);
          showToast({ message: t("common.copied"), tone: "success" });
        })
        .catch(() => showToast({ message: t("document.actionFailed"), tone: "error" }));
    },
    [hapticsEnabled, showToast, t],
  );

  const handleOutlineMutated = useCallback(
    (mutatedDocId: string): void => {
      void Promise.all(inkadeInvalidations.outlineChanged(queryClient, asDocumentId(mutatedDocId)));
    },
    [queryClient],
  );

  const handleChangeSpace = useCallback(
    async (spaceId: SpaceId): Promise<void> => {
      if (!document) return;
      try {
        await patchMetaMutation.mutateAsync({ documentId: document.id, spaceId });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("document.movedSpace"), tone: "success" });
      } catch {
        showToast({ message: t("document.moveSpaceFailed"), tone: "error" });
      }
    },
    [document, hapticsEnabled, patchMetaMutation, showToast, t],
  );

  const handleTogglePin = useCallback(async (): Promise<void> => {
    if (!document) return;
    const nextPinned = !document.pinned;
    try {
      await patchMetaMutation.mutateAsync({ documentId: document.id, pinned: nextPinned });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: nextPinned ? t("document.pinnedToast") : t("document.unpinnedToast"),
        tone: "success",
      });
    } catch {
      showToast({ message: t("document.pinFailed"), tone: "error" });
    }
  }, [document, hapticsEnabled, patchMetaMutation, showToast, t]);

  const handleTrashDocument = useCallback(async (): Promise<void> => {
    if (!document) return;
    try {
      await trashRestoreMutation.mutateAsync({ documentId: document.id, action: "trash" });
      trashedPendingExitRef.current = true;
      setTrashToastMessage(t("document.trashedToast", { title: displayTitle }));
    } catch {
      showToast({ message: t("document.trashFailed"), tone: "error" });
    }
  }, [displayTitle, document, showToast, t, trashRestoreMutation]);

  const handleUndoTrash = useCallback(async (): Promise<void> => {
    if (!document) return;
    trashedPendingExitRef.current = false;
    setTrashToastMessage(null);
    try {
      await trashRestoreMutation.mutateAsync({ documentId: document.id, action: "restore" });
      showToast({ message: t("document.restoredToast"), tone: "success" });
    } catch {
      showToast({ message: t("common.undoFailed"), tone: "error" });
    }
  }, [document, showToast, t, trashRestoreMutation]);

  const handleDismissTrashToast = useCallback((): void => {
    setTrashToastMessage(null);
    if (trashedPendingExitRef.current) {
      trashedPendingExitRef.current = false;
      handleNavigateBack();
    }
  }, [handleNavigateBack]);

  const handleToggleResolveHighlight = useCallback(
    (highlight: DocumentHighlight): void => {
      if (!document) return;
      const nextStatus = highlight.status === "resolved" ? "open" : "resolved";
      highlightMutations.patch.mutate(
        { highlightId: highlight.id, documentId: document.id, patch: { status: nextStatus } },
        {
          onSuccess: () =>
            showToast({
              message:
                nextStatus === "resolved"
                  ? t("document.threadResolved")
                  : t("document.threadReopened"),
              tone: "success",
            }),
          onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
        },
      );
    },
    [document, highlightMutations.patch, showToast, t],
  );

  const handleDeleteHighlight = useCallback(
    (highlightId: HighlightId): void => {
      if (!document) return;
      highlightMutations.remove.mutate(
        { highlightId, documentId: document.id },
        {
          onSuccess: () => showToast({ message: t("document.highlightDeleted"), tone: "success" }),
          onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
        },
      );
    },
    [document, highlightMutations.remove, showToast, t],
  );

  const handleSelectBreadcrumb = useCallback(
    (item: MobileCanvasBreadcrumbItem): void => {
      if (item.id !== "__root__") {
        canvasRef.current?.execCommand("zoomIn", { nodeId: item.id });
        return;
      }
      const crumbs = selectionState?.zoomBreadcrumb ?? [];
      if (crumbs.length <= 2) {
        canvasRef.current?.execCommand("zoomOut");
        return;
      }
      const firstChild = crumbs[1];
      if (firstChild && firstChild.id !== "__root__") {
        canvasRef.current?.execCommand("zoomIn", { nodeId: firstChild.id });
        if (zoomResetTimerRef.current !== null) clearTimeout(zoomResetTimerRef.current);
        zoomResetTimerRef.current = setTimeout(() => {
          canvasRef.current?.execCommand("zoomOut");
        }, 60);
      } else {
        canvasRef.current?.execCommand("zoomOut");
      }
    },
    [selectionState?.zoomBreadcrumb],
  );

  const handleScrollDirection = useCallback(
    (payload: { readonly direction: "up" | "down"; readonly scrollY: number }) => {
      setReaderScrollY(payload.scrollY);
      setQuickViewScrollVisible((prev) =>
        resolveQuickViewVisibleForScroll(prev, payload.scrollY, mode),
      );
      if (!findOpen) {
        setChromeHidden(shouldHideReaderChrome(payload.direction, payload.scrollY, mode));
      }
    },
    [findOpen, mode],
  );

  const handleScrollProgress = useCallback(
    (progress: number): void => {
      if (!document?.id || !Number.isFinite(progress)) return;
      const docId = document.id;
      pendingProgressRef.current = { docId, progress };
      const elapsed = Date.now() - lastProgressSavedAtRef.current;
      if (elapsed >= READING_PROGRESS_THROTTLE_MS) {
        flushPendingReadingProgress();
        return;
      }
      if (progressTimerRef.current === null) {
        const waitMs = Math.max(50, READING_PROGRESS_THROTTLE_MS - elapsed);
        progressTimerRef.current = setTimeout(() => {
          flushPendingReadingProgress();
        }, waitMs);
      }
    },
    [document?.id, flushPendingReadingProgress],
  );

  const handleOpenLibraryView = useCallback(
    (payload: {
      readonly viewId?: string | undefined;
      readonly spaceId?: string | undefined;
      readonly query?: string | undefined;
    }): void => {
      void triggerSelectionHaptic(hapticsEnabled);
      const params: Record<string, string> = {};
      if (payload.spaceId?.trim()) params.spaceId = payload.spaceId.trim();
      if (payload.viewId?.trim()) params.view = payload.viewId.trim();
      if (payload.query?.trim()) params.query = payload.query.trim();
      router.push({
        pathname: "/(tabs)/library",
        ...(Object.keys(params).length > 0 ? { params } : {}),
      });
    },
    [hapticsEnabled],
  );

  const handleRequestAiQuickView = useCallback((): void => {
    setChromeHidden(false);
    setReaderScrollY(0);
    setQuickViewScrollVisible(true);
    setQuickViewExpanded(true);
  }, []);

  return {
    canvasRef,
    docQuery,
    document,
    outlineNodes,
    taskCounts,
    highlights,
    backlinks,
    relatedDocs,
    bindings,
    workspaceDocs,
    spaces,
    displayTitle,
    quickSummary,
    headerSync,
    mode,
    chromeHidden,
    setChromeHidden,
    readerScrollY,
    quickViewScrollVisible,
    quickViewExpanded,
    setQuickViewExpanded,
    handleRequestAiQuickView,
    isDirty,
    setIsDirty,
    tocHeadings,
    setTocHeadings,
    selectionState,
    setSelectionState,
    activeSheet,
    setActiveSheet,
    trashToastMessage,
    canvasError,
    setCanvasError,
    findOpen,
    findQuery,
    findMatches,
    formatMatrixOpen,
    handleNavigateBack,
    handleCanvasReady,
    handleEnterEditMode,
    handleExitEditMode,
    handleOpenFind,
    handleChangeFindQuery,
    handleFindStep,
    handleCloseFind,
    handleFindMatches,
    handleToggleFormatMatrix,
    handleCloseFormatMatrix,
    handleDismissEditorKeyboard,
    handleFormatMatrixCommand,
    handleOpenLibraryView,
    handleScrollProgress,
    handleSaveMarkdown,
    handleOutlineBatch,
    handleNavigateWikilink,
    handleOpenExternalUrl,
    handleOpenAdeBinding,
    handleDispatchSelection,
    handleCopyText,
    handleOutlineMutated,
    handleChangeSpace,
    handleTogglePin,
    handleTrashDocument,
    handleUndoTrash,
    handleDismissTrashToast,
    handleToggleResolveHighlight,
    handleDeleteHighlight,
    handleSelectBreadcrumb,
    handleScrollDirection,
  };
}
