import type {
  EffectiveTheme,
  MobileCanvasMode,
  MobileCanvasThemePayload,
  MobileCanvasTocHeading,
  MobileHostToCanvasMessage,
  MobileScrollAnchor,
  MobileSelectionIntent,
} from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  BatchOutlineNodesResult,
  DocumentRecord,
  EntityCommentId,
  EntityCommentRecord,
  OutlineBatchOperation,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  dispatchMobileHostMessage,
  type HostMessageDispatchContext,
} from "./mobile-editor-host-dispatch.ts";
import {
  toMobileCanvasBindings,
  toMobileCanvasComments,
  toMobileCanvasDocumentRecord,
} from "./mobile-editor-mappers.ts";
import {
  createInitialCanvasDocumentState,
  extractTocHeadings,
  type MobileCanvasDocumentState,
} from "./bridge-contract.ts";
import { applyKeyboardInset } from "./mobile-editor-keyboard-inset.ts";
import { clearDomSelection } from "./mobile-editor-read-selection.ts";
import { restoreScrollAnchor } from "./mobile-editor-scroll-anchor.ts";
import {
  useMobileEditorBridgeRefs,
  type MobileEditorBridgeRefs,
} from "./useMobileEditorBridgeRefs.ts";
import { useMobileEditorHostSync } from "./useMobileEditorHostSync.ts";
import { useMobileEditorListeners } from "./useMobileEditorListeners.ts";
import {
  useMobileEditorSaveActions,
  type MobileSaveDeliveryFailure,
} from "./useMobileEditorSaveActions.ts";
import {
  useMobileEditorHostCallbacks,
  useMobileEditorSelectionActions,
  type MobileEditorLatestSnapshot,
} from "./useMobileEditorSelectionActions.ts";
import { DOCUMENT_KINDS } from "@inkade/core/pure";

export interface MobileEditorBridgeController {
  readonly state: MobileCanvasDocumentState;
  readonly theme: MobileCanvasThemePayload;
  readonly effectiveTheme: EffectiveTheme;
  readonly docRecord: DocumentRecord;
  readonly comments: readonly EntityCommentRecord[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly outlineNodes: readonly OutlineNode[];
  readonly tocHeadings: readonly MobileCanvasTocHeading[];
  readonly focusRootId: OutlineNodeId | null;
  readonly isDirty: boolean;
  /** Set when the last save never reached the native host; the canvas keeps the buffer dirty. */
  readonly saveDeliveryFailure: MobileSaveDeliveryFailure | null;
  readonly imeSuppressed: boolean;
  readonly canvasRootRef: React.RefObject<HTMLDivElement | null>;
  readonly articleEditorRef: React.RefObject<ArticleEditorHandle | null>;
  readonly outlineEditorRef: React.RefObject<ProseMirrorOutlineEditorHandle | null>;
  readonly handleArticleChangeMarkdown: (nextMarkdown: string) => void;
  readonly handleArticleDirtyChange: () => void;
  readonly handleArticleSave: (markdown: string, expectedVersion: number) => boolean;
  readonly handleOutlineBatchMutate: (
    operations: readonly OutlineBatchOperation[],
    options?: { readonly expectedVersion?: number | undefined },
  ) => Promise<BatchOutlineNodesResult | void>;
  /** Re-publishes WebView history availability so the native chrome's single undo/redo pair is exact. */
  readonly handleOutlineHistoryChange: () => void;
  readonly handleFocusRootChange: (nextRootId: OutlineNodeId | null) => void;
  readonly handleNavigateWikilink: (target: string) => void;
  readonly handleOpenBinding: (binding: AdeThreadBinding) => void;
  readonly handleOpenMarginaliaSheet: (commentId?: EntityCommentId) => void;
  readonly handleDispatchSelection: (quote: string, intent?: MobileSelectionIntent) => void;
  readonly handleRequestEditMode: () => void;
  readonly handleCopyText: (text: string) => void;
  readonly handleOpenExternalUrl: (url: string) => void;
}


function useCanvasDocumentDerived(state: MobileCanvasDocumentState, liveMarkdown: string) {
  const docRecord = useMemo(() => toMobileCanvasDocumentRecord(state), [state]);
  const comments = useMemo(
    () => toMobileCanvasComments(docRecord.id, state.comments),
    [docRecord.id, state.comments],
  );
  const bindings = useMemo(
    () => toMobileCanvasBindings(docRecord.id, state.bindings),
    [docRecord.id, state.bindings],
  );
  const tocHeadings = useMemo(
    () =>
      state.hasReceivedDocument && state.documentKind !== DOCUMENT_KINDS.byKey.Outline
        ? extractTocHeadings(liveMarkdown || state.markdown, state.title)
        : [],
    [liveMarkdown, state.documentKind, state.hasReceivedDocument, state.markdown, state.title],
  );
  return { docRecord, comments, bindings, tocHeadings };
}

type MobileEditorSaveActions = ReturnType<typeof useMobileEditorSaveActions>;
type MobileEditorSelectionActions = ReturnType<typeof useMobileEditorSelectionActions>;

function buildHostDispatchContext(params: {
  readonly snapshot: MobileEditorLatestSnapshot;
  readonly refs: MobileEditorBridgeRefs;
  readonly saveActions: MobileEditorSaveActions;
  readonly selectionActions: MobileEditorSelectionActions;
  readonly setLocalOutlineNodes: React.Dispatch<React.SetStateAction<readonly OutlineNode[]>>;
  readonly setFocusRootId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setLiveMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setState: React.Dispatch<React.SetStateAction<MobileCanvasDocumentState>>;
  readonly setImeSuppressed: (suppressed: boolean) => void;
  readonly setKeyboardInset: (insetPx: number) => number;
  readonly clearCanvasSelection: () => void;
}): HostMessageDispatchContext {
  const { snapshot, refs, saveActions, selectionActions } = params;
  return {
    state: snapshot.state,
    focusRootId: snapshot.focusRootId,
    canvasRoot: refs.canvasRootRef.current,
    articleHandle: refs.articleEditorRef.current,
    outlineHandle: refs.outlineEditorRef.current,
    dirtySaveGuard: refs.dirtySaveGuardRef.current,
    scrollTracker: refs.scrollTrackerRef.current,
    findController: refs.findControllerRef.current,
    activeTrigger: refs.activeTriggerRef.current,
    localOutlineNodes: refs.localOutlineNodesRef.current,
    latestMarkdown: refs.latestMarkdownRef.current,
    setLocalOutlineNodes: (nodes) => {
      refs.localOutlineNodesRef.current = nodes;
      params.setLocalOutlineNodes(nodes);
    },
    setLatestMarkdown: (md) => {
      refs.latestMarkdownRef.current = md;
    },
    setLastDirtyEmitted: (dirty) => {
      refs.lastDirtyEmittedRef.current = dirty;
    },
    setTheme: (next) => refs.setThemeRef.current(next),
    setFocusRootId: params.setFocusRootId,
    setIsDirty: params.setIsDirty,
    setLiveMarkdown: params.setLiveMarkdown,
    setState: params.setState,
    flushImmediately: saveActions.flushImmediately,
    handleArticleSave: saveActions.handleArticleSave,
    handleOutlineBatchMutate: saveActions.handleOutlineBatchMutate,
    scheduleScrollAnchorRestore: (targetMode: MobileCanvasMode, anchor: MobileScrollAnchor) => {
      refs.pendingScrollAnchorRef.current = { targetMode, anchor };
    },
    resetTransientBridgeCursors: refs.resetTransientBridgeCursors,
    clearActiveTrigger: selectionActions.clearActiveTrigger,
    handleFocusRootChange: saveActions.handleFocusRootChange,
    scheduleSelectionAndTriggerEmit: selectionActions.scheduleSelectionAndTriggerEmit,
    imeSuppressed: refs.imeSuppressedRef.current,
    setImeSuppressed: params.setImeSuppressed,
    getLastArticleSelection: () => refs.lastArticleSelectionRef.current,
    setLastArticleSelection: (selection) => {
      refs.lastArticleSelectionRef.current = selection;
    },
    setKeyboardInset: params.setKeyboardInset,
    clearCanvasSelection: params.clearCanvasSelection,
  };
}

function buildMobileBridgeController(params: {
  readonly state: MobileCanvasDocumentState;
  readonly theme: MobileCanvasThemePayload;
  readonly effectiveTheme: EffectiveTheme;
  readonly derived: ReturnType<typeof useCanvasDocumentDerived>;
  readonly outlineNodes: readonly OutlineNode[];
  readonly focusRootId: OutlineNodeId | null;
  readonly isDirty: boolean;
  /** Set when the last save never reached the native host; the canvas keeps the buffer dirty. */
  readonly saveDeliveryFailure: MobileSaveDeliveryFailure | null;
  readonly imeSuppressed: boolean;
  readonly refs: MobileEditorBridgeRefs;
  readonly saveActions: MobileEditorSaveActions;
  readonly selectionActions: MobileEditorSelectionActions;
  readonly hostCallbacks: ReturnType<typeof useMobileEditorHostCallbacks>;
}): MobileEditorBridgeController {
  return {
    state: params.state,
    theme: params.theme,
    effectiveTheme: params.effectiveTheme,
    ...params.derived,
    outlineNodes: params.outlineNodes,
    focusRootId: params.focusRootId,
    isDirty: params.isDirty,
    saveDeliveryFailure: params.saveDeliveryFailure,
    imeSuppressed: params.imeSuppressed,
    canvasRootRef: params.refs.canvasRootRef,
    articleEditorRef: params.refs.articleEditorRef,
    outlineEditorRef: params.refs.outlineEditorRef,
    handleArticleChangeMarkdown: params.saveActions.handleArticleChangeMarkdown,
    handleArticleDirtyChange: params.saveActions.handleArticleDirtyChange,
    handleArticleSave: params.saveActions.handleArticleSave,
    handleOutlineBatchMutate: params.saveActions.handleOutlineBatchMutate,
    handleFocusRootChange: params.saveActions.handleFocusRootChange,
    handleOutlineHistoryChange: params.selectionActions.scheduleSelectionAndTriggerEmit,
    ...params.hostCallbacks,
  };
}

/**
 * The host dispatcher is rebuilt every commit so a message always observes the newest state,
 * yet the exported reference stays frozen: Bridge v2 listeners are registered once per mount.
 */
function useMobileHostMessageDispatch(params: {
  readonly latestRef: React.RefObject<MobileEditorLatestSnapshot>;
  readonly refs: MobileEditorBridgeRefs;
  readonly saveActions: MobileEditorSaveActions;
  readonly selectionActions: MobileEditorSelectionActions;
  readonly setLocalOutlineNodes: React.Dispatch<React.SetStateAction<readonly OutlineNode[]>>;
  readonly setFocusRootId: React.Dispatch<React.SetStateAction<OutlineNodeId | null>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setLiveMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setState: React.Dispatch<React.SetStateAction<MobileCanvasDocumentState>>;
  readonly setImeSuppressed: (suppressed: boolean) => void;
  readonly setKeyboardInset: (insetPx: number) => number;
  readonly clearCanvasSelection: () => void;
}): (msg: MobileHostToCanvasMessage) => void {
  const dispatchRef = useRef<(msg: MobileHostToCanvasMessage) => void>(() => {});
  useLayoutEffect(() => {
    dispatchRef.current = (msg: MobileHostToCanvasMessage): void => {
      dispatchMobileHostMessage(
        msg,
        buildHostDispatchContext({
          snapshot: params.latestRef.current,
          refs: params.refs,
          saveActions: params.saveActions,
          selectionActions: params.selectionActions,
          setLocalOutlineNodes: params.setLocalOutlineNodes,
          setFocusRootId: params.setFocusRootId,
          setIsDirty: params.setIsDirty,
          setLiveMarkdown: params.setLiveMarkdown,
          setState: params.setState,
          setImeSuppressed: params.setImeSuppressed,
          setKeyboardInset: params.setKeyboardInset,
          clearCanvasSelection: params.clearCanvasSelection,
        }),
      );
    };
  });

  return useCallback((msg: MobileHostToCanvasMessage): void => {
    dispatchRef.current(msg);
  }, []);
}

export function useMobileEditorBridge(initialDocId: string): MobileEditorBridgeController {
  const { t } = useInkadeTranslation();
  const [state, setState] = useState<MobileCanvasDocumentState>(() =>
    createInitialCanvasDocumentState(initialDocId),
  );
  const [focusRootId, setFocusRootId] = useState<OutlineNodeId | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [saveDeliveryFailure, setSaveDeliveryFailure] = useState<MobileSaveDeliveryFailure | null>(null);
  const [imeSuppressed, setImeSuppressedState] = useState(false);
  const [liveMarkdown, setLiveMarkdown] = useState("");
  const [localOutlineNodes, setLocalOutlineNodes] = useState<readonly OutlineNode[]>([]);

  const refs = useMobileEditorBridgeRefs();
  const derived = useCanvasDocumentDerived(state, liveMarkdown);
  const latestRef = useRef<MobileEditorLatestSnapshot>({ state, focusRootId, isDirty, t });

  useLayoutEffect(() => {
    latestRef.current = { state, focusRootId, isDirty, t };
    refs.localOutlineNodesRef.current = localOutlineNodes;
  });

  const selectionActions = useMobileEditorSelectionActions({
    latestRef,
    canvasRootRef: refs.canvasRootRef,
    articleEditorRef: refs.articleEditorRef,
    outlineEditorRef: refs.outlineEditorRef,
    activeTriggerRef: refs.activeTriggerRef,
    lastSelectionJsonRef: refs.lastSelectionJsonRef,
    lastTriggerJsonRef: refs.lastTriggerJsonRef,
    lastDirtyEmittedRef: refs.lastDirtyEmittedRef,
    localOutlineNodesRef: refs.localOutlineNodesRef,
    setIsDirty,
  });

  const reportSaveDelivery = useCallback(
    (report: { readonly documentId: string; readonly failure: MobileSaveDeliveryFailure | null }): void => {
      setSaveDeliveryFailure(report.failure);
    },
    [],
  );

  const saveActions = useMobileEditorSaveActions({
    latestRef,
    articleEditorRef: refs.articleEditorRef,
    dirtySaveGuardRef: refs.dirtySaveGuardRef,
    latestMarkdownRef: refs.latestMarkdownRef,
    localOutlineNodesRef: refs.localOutlineNodesRef,
    setLiveMarkdown,
    setLocalOutlineNodes,
    setFocusRootId,
    emitDirtyState: selectionActions.emitDirtyState,
    scheduleSelectionAndTriggerEmit: selectionActions.scheduleSelectionAndTriggerEmit,
    reportSaveDelivery,
  });

  const hostCallbacks = useMobileEditorHostCallbacks(latestRef);
  const setImeSuppressed = useCallback(
    (suppressed: boolean): void => {
      refs.imeSuppressedRef.current = suppressed;
      setImeSuppressedState(suppressed);
    },
    [refs.imeSuppressedRef],
  );

  const setKeyboardInset = useCallback(
    (insetPx: number): number => {
      const clamped = applyKeyboardInset(insetPx);
      refs.keyboardInsetPxRef.current = clamped;
      return clamped;
    },
    [refs.keyboardInsetPxRef],
  );

  const clearCanvasSelection = useCallback((): void => {
    clearDomSelection();
    refs.lastArticleSelectionRef.current = null;
    selectionActions.clearActiveTrigger();
  }, [refs.lastArticleSelectionRef, selectionActions]);

  const handleIncomingHostMessage = useMobileHostMessageDispatch({
    latestRef,
    refs,
    saveActions,
    selectionActions,
    setLocalOutlineNodes,
    setFocusRootId,
    setIsDirty,
    setLiveMarkdown,
    setState,
    setImeSuppressed,
    setKeyboardInset,
    clearCanvasSelection,
  });

  const { theme, setTheme, effectiveTheme } = useMobileEditorHostSync({
    initialDocId, state, latestStateRef: latestRef, canvasRootRef: refs.canvasRootRef,
    articleEditorRef: refs.articleEditorRef, findControllerRef: refs.findControllerRef,
    handleIncomingHostMessage,
  });

  useLayoutEffect(() => {
    refs.setThemeRef.current = setTheme;
  }, [refs.setThemeRef, setTheme]);

  const prevDocIdRef = useRef(state.documentId);
  useLayoutEffect(() => {
    const previousDocId = prevDocIdRef.current;
    prevDocIdRef.current = state.documentId;
    if (
      state.hasReceivedDocument &&
      previousDocId !== state.documentId &&
      previousDocId !== "__preload__" &&
      previousDocId !== "preload"
    ) {
      refs.resetTransientBridgeCursors();
    }
  }, [refs, state.documentId, state.hasReceivedDocument]);

  useLayoutEffect(() => {
    const pending = refs.pendingScrollAnchorRef.current;
    if (!pending || !state.hasReceivedDocument || pending.targetMode !== state.mode) return;
    refs.pendingScrollAnchorRef.current = null;
    const restoredY = restoreScrollAnchor(refs.canvasRootRef.current, pending.anchor);
    refs.scrollTrackerRef.current.reset(restoredY);
    if (typeof requestAnimationFrame !== "function") return;
    let cancelled = false;
    const frameId = requestAnimationFrame(() => {
      if (cancelled) return;
      const settleY = restoreScrollAnchor(refs.canvasRootRef.current, pending.anchor);
      refs.scrollTrackerRef.current.reset(settleY);
    });
    return () => {
      cancelled = true;
      if (typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(frameId);
      }
    };
  }, [refs.canvasRootRef, refs.pendingScrollAnchorRef, refs.scrollTrackerRef, state.documentId, state.hasReceivedDocument, state.mode]);

  useMobileEditorListeners({
    documentId: state.documentId, documentKind: state.documentKind, mode: state.mode,
    hasReceivedDocument: state.hasReceivedDocument, imeSuppressed, comments: derived.comments,
    tocHeadings: derived.tocHeadings, canvasRootRef: refs.canvasRootRef,
    articleEditorRef: refs.articleEditorRef, scrollTrackerRef: refs.scrollTrackerRef,
    lastTocJsonRef: refs.lastTocJsonRef, lastProgressEmittedRef: refs.lastProgressEmittedRef,
    keyboardInsetPxRef: refs.keyboardInsetPxRef,
    onFlushBeforeBackground: saveActions.flushImmediately,
    onSelectionActivity: selectionActions.scheduleSelectionAndTriggerEmit,
    onClearActiveTrigger: selectionActions.handleClearTriggerOnModeExit,
  });

  return buildMobileBridgeController({
    state, theme, effectiveTheme, derived, outlineNodes: localOutlineNodes,
    focusRootId, isDirty, saveDeliveryFailure, imeSuppressed, refs, saveActions,
    selectionActions, hostCallbacks,
  });
}
