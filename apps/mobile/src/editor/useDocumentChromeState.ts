import type {
  DocumentId,
  DocumentRecord,
  EntityCommentRecord,
  OutlineNode,
} from "@inkade/core";
import type {
  MobileCanvasBreadcrumbItem,
  MobileCanvasMode,
  MobileCanvasSelectionState,
  MobileCanvasTocHeading,
  MobileCanvasToHostMessage,
  MobileCanvasTrigger,
  MobileCanvasTriggerKind,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { useNavigation, useRouter } from "expo-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Keyboard } from "react-native";
import { useAppStore } from "../store/app-store.ts";
import type { DocumentSelectionAnchor } from "./useDocumentActions.ts";
import type { DocumentRelationsTab } from "./DocumentRelationsSheet.tsx";
import {
  resolveMetaStripVisibleForScroll,
  resolveQuickViewVisibleForScroll,
  shouldHideReaderChrome,
} from "./editor-canvas-mappers.ts";
import {
  exitDocumentWithFlush,
  resolveDocumentExitFallback,
} from "./editor-exit-navigation.ts";
import { dismissEditorKeyboardAndMatrix } from "./editor-canvas-protocol.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";
import { DOCUMENT_KINDS } from "@inkade/core";
import { MOBILE_CANVAS_MODES } from "@inkade/core/pure";

type ReadSelectionChange = Extract<
  MobileCanvasToHostMessage,
  { readonly kind: "read_selection_change" }
>;

export type ActiveDocumentSheet =
  | null
  | {
      readonly kind: "relations";
      readonly tab: DocumentRelationsTab;
      readonly commentId?: string | undefined;
    }
  | { readonly kind: "typography" }
  | { readonly kind: "selectionNote"; readonly selection: DocumentSelectionAnchor }
  | {
      readonly kind: "aiAde";
      readonly initialTab: "rewrite" | "ask";
      readonly selection: DocumentSelectionAnchor;
    }
  | { readonly kind: "more" }
  | { readonly kind: "revisions" }
  | {
      readonly kind: "trigger";
      readonly triggerKind: MobileCanvasTriggerKind;
      readonly trigger: MobileCanvasTrigger | null;
    };

interface ReaderChromeState {
  readonly chromeHidden: boolean;
  readonly readerScrollY: number;
  readonly quickViewScrollVisible: boolean;
  readonly quickViewExpanded: boolean;
  readonly metaStripVisible: boolean;
}

interface CanvasRuntimeMeta {
  readonly ready: boolean;
  readonly error: string | null;
  readonly tocHeadings: readonly MobileCanvasTocHeading[];
  readonly selectionState: MobileCanvasSelectionState | null;
}

export interface UseDocumentChromeStateParams {
  readonly documentId: DocumentId | undefined;
  readonly initialMode: MobileCanvasMode;
  readonly initialNodeId?: string | undefined;
  readonly initialCommentId?: string | undefined;
  readonly initialReviewDiff?: boolean | undefined;
  readonly document: DocumentRecord | undefined;
  readonly outlineNodes: readonly OutlineNode[] | undefined;
  readonly outlineLoading: boolean;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly commentsLoaded?: boolean | undefined;
  readonly isDirty: boolean;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
  readonly activeSheet?: ActiveDocumentSheet | undefined;
  readonly onActiveSheetChange?: React.Dispatch<React.SetStateAction<ActiveDocumentSheet>> | undefined;
  readonly onFlushUnacked?: (() => void) | undefined;
}

function useBreadcrumbAndInitialNodeNav(args: {
  readonly canvasReady: boolean;
  readonly document: DocumentRecord | undefined;
  readonly initialNodeId?: string | undefined;
  readonly outlineNodes: readonly OutlineNode[] | undefined;
  readonly outlineLoading: boolean;
  readonly tocHeadings: readonly MobileCanvasTocHeading[];
  readonly selectionState: MobileCanvasSelectionState | null;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
}) {
  const {
    canvasReady,
    document,
    initialNodeId,
    outlineNodes,
    outlineLoading,
    tocHeadings,
    selectionState,
    canvasRef,
  } = args;
  const { t } = useInkadeTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const zoomResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedInitialNodeKeyRef = useRef<string | null>(null);
  const warnedMissingNodeKeyRef = useRef<string | null>(null);

  useEffect(
    () => () => {
      if (zoomResetTimerRef.current !== null) clearTimeout(zoomResetTimerRef.current);
    },
    [],
  );

  useEffect(() => {
    const cleanNodeId = initialNodeId?.trim();
    if (!canvasReady || !document || !cleanNodeId) return;
    const key = `${document.id}:${cleanNodeId}`;
    if (appliedInitialNodeKeyRef.current === key) return;
    if (document.kind === DOCUMENT_KINDS.byKey.Outline && outlineLoading && !outlineNodes) return;

    appliedInitialNodeKeyRef.current = key;
    if (document.kind === DOCUMENT_KINDS.byKey.Outline) {
      if (outlineNodes !== undefined) {
        const exists = outlineNodes.some(
          (node) => node.id === cleanNodeId && node.deletedAt === null,
        );
        if (!exists) {
          if (warnedMissingNodeKeyRef.current !== key) {
            warnedMissingNodeKeyRef.current = key;
            showToast({ message: t("mobile.doc.anchorNotFoundToast"), tone: "warning" });
          }
          return;
        }
      }
      canvasRef.current?.execCommand("zoomIn", { nodeId: cleanNodeId });
    } else {
      canvasRef.current?.scrollToHeading(cleanNodeId);
    }
  }, [canvasReady, canvasRef, document, initialNodeId, outlineLoading, outlineNodes, showToast, t]);

  useEffect(() => {
    const cleanNodeId = initialNodeId?.trim();
    if (
      !canvasReady ||
      !document ||
      !cleanNodeId ||
      document.kind === DOCUMENT_KINDS.byKey.Outline ||
      tocHeadings.length === 0
    ) {
      return;
    }
    const key = `${document.id}:${cleanNodeId}`;
    if (warnedMissingNodeKeyRef.current === key) return;
    if (!tocHeadings.some((heading) => heading.id === cleanNodeId)) {
      warnedMissingNodeKeyRef.current = key;
      showToast({ message: t("mobile.doc.anchorNotFoundToast"), tone: "warning" });
    }
  }, [canvasReady, document, initialNodeId, showToast, t, tocHeadings]);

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
    [canvasRef, selectionState?.zoomBreadcrumb],
  );

  return useMemo(() => ({ handleSelectBreadcrumb }), [handleSelectBreadcrumb]);
}

function resolveChromeHiddenAfterScroll(args: {
  readonly prevChromeHidden: boolean;
  readonly findOpen: boolean;
  readonly readerToolbarPinned: boolean;
  readonly direction: "up" | "down";
  readonly scrollY: number;
  readonly mode: MobileCanvasMode;
}): boolean {
  if (args.readerToolbarPinned) return false;
  if (args.findOpen) return args.prevChromeHidden;
  return shouldHideReaderChrome(args.direction, args.scrollY, args.mode);
}

function useDocumentModeTransitions(args: {
  readonly mode: MobileCanvasMode;
  readonly isDirty: boolean;
  readonly documentSpaceId?: string | undefined;
  readonly readerToolbarPinned: boolean;
  readonly canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>;
  readonly setMode: React.Dispatch<React.SetStateAction<MobileCanvasMode>>;
  readonly setActiveSheet: React.Dispatch<React.SetStateAction<ActiveDocumentSheet>>;
  readonly setChrome: React.Dispatch<React.SetStateAction<ReaderChromeState>>;
  readonly clearReadSelection: () => void;
  readonly onFlushUnacked?: (() => void) | undefined;
}) {
  const router = useRouter();
  const navigation = useNavigation();
  const {
    mode,
    isDirty,
    documentSpaceId,
    readerToolbarPinned,
    canvasRef,
    setMode,
    setActiveSheet,
    setChrome,
    clearReadSelection,
    onFlushUnacked,
  } = args;
  const exitInFlightRef = useRef(false);
  const exitFallback = resolveDocumentExitFallback(documentSpaceId);

  const handleNavigateBack = useCallback((): void => {
    // Guard re-entrant taps while the exit waits for the canvas `flush_ack`. Awaiting it (250 ms
    // ceiling) before `navigation.goBack()` unmounts the WebView keeps the last autosave window alive.
    // Use the screen-scoped `useNavigation()` handle rather than imperative `router.canGoBack()`,
    // whose module-global navigationRef can detach across Android Activity configuration recreations.
    if (exitInFlightRef.current) return;
    exitInFlightRef.current = true;
    void exitDocumentWithFlush({
      canvas: canvasRef.current,
      isDirty,
      onFlushed: (acked) => {
        if (isDirty && !acked) onFlushUnacked?.();
      },
      navigation: {
        canGoBack: () => navigation.canGoBack(),
        back: () => navigation.goBack(),
        replace: (path) => router.replace(path),
      },
      fallback: exitFallback,
    }).finally(() => {
      exitInFlightRef.current = false;
    });
  }, [navigation, router, canvasRef, exitFallback, isDirty, onFlushUnacked]);

  const enterEditMode = useCallback((): void => {
    clearReadSelection();
    setChrome((prev) => ({
      ...prev,
      chromeHidden: false,
      quickViewScrollVisible: false,
      metaStripVisible: false,
    }));
    setMode("edit");
    canvasRef.current?.setMode("edit", { preserveScroll: true });
    canvasRef.current?.execCommand("focus");
  }, [canvasRef, clearReadSelection, setChrome, setMode]);

  const exitEditMode = useCallback((): void => {
    void (async () => {
      // Let the canvas flush the in-flight keystrokes before leaving edit mode.
      const acked = canvasRef.current ? await canvasRef.current.flushNow("done_edit") : !isDirty;
      if (isDirty && !acked) {
        onFlushUnacked?.();
      }
      dismissEditorKeyboardAndMatrix(canvasRef.current, () => Keyboard.dismiss());
      setActiveSheet(null);
      clearReadSelection();
      setMode("read");
      canvasRef.current?.setMode("read", { preserveScroll: true });
      setChrome((prev) => ({
        ...prev,
        chromeHidden: false,
        quickViewScrollVisible: prev.readerScrollY <= 24,
        metaStripVisible: prev.readerScrollY <= 24,
      }));
    })();
  }, [canvasRef, clearReadSelection, isDirty, onFlushUnacked, setActiveSheet, setChrome, setMode]);

  const handleScrollDirection = useCallback(
    (payload: { readonly direction: "up" | "down"; readonly scrollY: number }, findOpen: boolean) => {
      setChrome((prev) => ({
        ...prev,
        readerScrollY: payload.scrollY,
        quickViewScrollVisible: resolveQuickViewVisibleForScroll(
          prev.quickViewScrollVisible,
          payload.scrollY,
          mode,
        ),
        metaStripVisible: resolveMetaStripVisibleForScroll(
          prev.metaStripVisible,
          payload.scrollY,
          mode,
        ),
        chromeHidden: resolveChromeHiddenAfterScroll({
          prevChromeHidden: prev.chromeHidden,
          findOpen,
          readerToolbarPinned,
          direction: payload.direction,
          scrollY: payload.scrollY,
          mode,
        }),
      }));
    },
    [mode, readerToolbarPinned, setChrome],
  );

  return useMemo(
    () => ({ handleNavigateBack, enterEditMode, exitEditMode, handleScrollDirection }),
    [enterEditMode, exitEditMode, handleNavigateBack, handleScrollDirection],
  );
}

/**
 * Manages Read/Edit mode transitions, floating chrome auto-hide hysteresis, AI Quick View
 * disclosure state, active bottom sheet routing, canvas metadata, and outline zoom breadcrumbs.
 */
export function useDocumentChromeState({
  documentId,
  initialMode,
  initialNodeId,
  initialCommentId,
  initialReviewDiff,
  document,
  outlineNodes,
  outlineLoading,
  comments = [],
  commentsLoaded = false,
  isDirty,
  canvasRef,
  activeSheet: controlledActiveSheet,
  onActiveSheetChange,
  onFlushUnacked,
}: UseDocumentChromeStateParams) {
  const { t } = useInkadeTranslation();
  const showToast = useAppStore((s) => s.showToast);
  const readerToolbarPinned = useAppStore((s) => s.readerToolbarPinned);
  const [mode, setMode] = useState<MobileCanvasMode>(initialMode);
  const [uncontrolledActiveSheet, setUncontrolledActiveSheet] = useState<ActiveDocumentSheet>(null);
  const activeSheet = controlledActiveSheet !== undefined ? controlledActiveSheet : uncontrolledActiveSheet;
  const setActiveSheet = onActiveSheetChange ?? setUncontrolledActiveSheet;
  const appliedInitialCommentKeyRef = useRef<string | null>(null);
  const warnedMissingCommentKeyRef = useRef<string | null>(null);
  const appliedInitialReviewDiffKeyRef = useRef<string | null>(null);
  const [chrome, setChrome] = useState<ReaderChromeState>({
    chromeHidden: false,
    readerScrollY: 0,
    quickViewScrollVisible: initialMode === MOBILE_CANVAS_MODES.byKey.Read,
    quickViewExpanded: false,
    metaStripVisible: initialMode === MOBILE_CANVAS_MODES.byKey.Read,
  });
  const [meta, setMeta] = useState<CanvasRuntimeMeta>({
    ready: false,
    error: null,
    tocHeadings: [],
    selectionState: null,
  });
  const [readSelection, setReadSelection] = useState<ReadSelectionChange | null>(null);

  const clearReadSelection = useCallback((): void => setReadSelection(null), []);
  const handleClearSelection = useCallback((): void => {
    setReadSelection(null);
    canvasRef.current?.clearSelection();
  }, [canvasRef]);
  const handleReadSelectionChange = useCallback((change: ReadSelectionChange): void => {
    setReadSelection(change.active ? change : null);
  }, []);

  useEffect(() => {
    setMode(initialMode);
    setActiveSheet(null);
    setChrome({
      chromeHidden: false,
      readerScrollY: 0,
      quickViewScrollVisible: initialMode === MOBILE_CANVAS_MODES.byKey.Read,
      quickViewExpanded: false,
      metaStripVisible: initialMode === MOBILE_CANVAS_MODES.byKey.Read,
    });
    setMeta((prev) => ({ ...prev, error: null, tocHeadings: [], selectionState: null }));
    setReadSelection(null);
  }, [documentId, initialMode, setActiveSheet]);

  useEffect(() => {
    const cleanCommentId = initialCommentId?.trim();
    if (!cleanCommentId) {
      appliedInitialCommentKeyRef.current = null;
      return;
    }
    if (!document) return;
    const key = `${document.id}:${cleanCommentId}`;
    if (appliedInitialCommentKeyRef.current === key) return;
    appliedInitialCommentKeyRef.current = key;
    setActiveSheet({ kind: "relations", tab: "annotations", commentId: cleanCommentId });
  }, [document, initialCommentId, setActiveSheet]);

  useEffect(() => {
    const cleanCommentId = initialCommentId?.trim();
    if (!cleanCommentId || !document || !commentsLoaded) return;
    const key = `${document.id}:${cleanCommentId}`;
    if (warnedMissingCommentKeyRef.current === key) return;
    const exists = comments.some((comment) => comment.id === cleanCommentId && comment.deletedAt === null);
    if (!exists) {
      warnedMissingCommentKeyRef.current = key;
      showToast({ message: t("mobile.doc.anchorNotFoundToast"), tone: "warning" });
    }
  }, [comments, commentsLoaded, document, initialCommentId, showToast, t]);

  useEffect(() => {
    if (!initialReviewDiff || initialCommentId?.trim()) {
      appliedInitialReviewDiffKeyRef.current = null;
      return;
    }
    if (!document) return;
    if (appliedInitialReviewDiffKeyRef.current === document.id) return;
    appliedInitialReviewDiffKeyRef.current = document.id;
    setActiveSheet({ kind: "revisions" });
  }, [document, initialCommentId, initialReviewDiff, setActiveSheet]);

  const { handleSelectBreadcrumb } = useBreadcrumbAndInitialNodeNav({
    canvasReady: meta.ready,
    document,
    initialNodeId,
    outlineNodes,
    outlineLoading,
    tocHeadings: meta.tocHeadings,
    selectionState: meta.selectionState,
    canvasRef,
  });

  const transitions = useDocumentModeTransitions({
    mode,
    isDirty,
    documentSpaceId: document?.spaceId,
    readerToolbarPinned,
    canvasRef,
    setMode,
    setActiveSheet,
    setChrome,
    clearReadSelection,
    onFlushUnacked,
  });

  const setChromeHidden = useCallback(
    (hidden: boolean): void => {
      setChrome((prev) => ({
        ...prev,
        chromeHidden: readerToolbarPinned ? false : hidden,
        metaStripVisible: hidden && !readerToolbarPinned ? prev.metaStripVisible : true,
      }));
    },
    [readerToolbarPinned],
  );
  const setQuickViewExpanded = useCallback((next: React.SetStateAction<boolean>): void => {
    setChrome((prev) => ({
      ...prev,
      quickViewExpanded: typeof next === "function" ? next(prev.quickViewExpanded) : next,
    }));
  }, []);
  const setTocHeadings = useCallback((headings: readonly MobileCanvasTocHeading[]): void => {
    setMeta((prev) => ({ ...prev, tocHeadings: headings }));
  }, []);
  const setSelectionState = useCallback((selection: MobileCanvasSelectionState | null): void => {
    setMeta((prev) => ({ ...prev, selectionState: selection }));
  }, []);
  const setCanvasError = useCallback((error: string | null): void => {
    setMeta((prev) => ({ ...prev, error }));
  }, []);
  const handleCanvasReady = useCallback((): void => {
    setMeta((prev) => ({ ...prev, ready: true }));
  }, []);
  const resetCanvasReady = useCallback((): void => {
    setMeta((prev) => (prev.ready ? { ...prev, ready: false } : prev));
  }, []);

  return useMemo(
    () => ({
      mode,
      activeSheet,
      setActiveSheet,
      canvasReady: meta.ready,
      resetCanvasReady,
      chromeHidden: readerToolbarPinned ? false : chrome.chromeHidden,
      setChromeHidden,
      readerScrollY: chrome.readerScrollY,
      quickViewScrollVisible: chrome.quickViewScrollVisible,
      quickViewExpanded: chrome.quickViewExpanded,
      setQuickViewExpanded,
      metaStripVisible: chrome.metaStripVisible,
      tocHeadings: meta.tocHeadings,
      setTocHeadings,
      selectionState: meta.selectionState,
      setSelectionState,
      readSelection,
      handleReadSelectionChange,
      handleClearSelection,
      canvasError: meta.error,
      setCanvasError,
      handleCanvasReady,
      handleSelectBreadcrumb,
      ...transitions,
    }),
    [
      activeSheet,
      chrome.chromeHidden,
      chrome.metaStripVisible,
      chrome.quickViewExpanded,
      chrome.quickViewScrollVisible,
      chrome.readerScrollY,
      handleCanvasReady,
      handleClearSelection,
      handleReadSelectionChange,
      handleSelectBreadcrumb,
      meta.error,
      meta.ready,
      meta.selectionState,
      meta.tocHeadings,
      mode,
      readSelection,
      readerToolbarPinned,
      resetCanvasReady,
      setCanvasError,
      setChromeHidden,
      setQuickViewExpanded,
      setSelectionState,
      setActiveSheet,
      setTocHeadings,
      transitions,
    ],
  );
}
