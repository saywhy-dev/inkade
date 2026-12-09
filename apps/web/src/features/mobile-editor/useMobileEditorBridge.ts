import type {
  AdeThreadBinding,
  BatchOutlineNodesResult,
  DocumentHighlight,
  DocumentRecord,
  HighlightId,
  MobileCanvasThemePayload,
  MobileCanvasTocHeading,
  MobileCanvasTrigger,
  MobileHostToCanvasMessage,
  MobileSelectionIntent,
  OutlineBatchOperation,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { ArticleEditorHandle, ArticleSelectionRange } from "@inkade/editor/article";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createMobileFindController } from "./mobile-editor-find.ts";
import { createDirtySaveGuard, createScrollDirectionTracker } from "./mobile-editor-guards.ts";
import {
  dispatchMobileHostMessage,
  type HostMessageDispatchContext,
} from "./mobile-editor-host-dispatch.ts";
import {
  toMobileCanvasBindings,
  toMobileCanvasDocumentRecord,
  toMobileCanvasHighlights,
} from "./mobile-editor-mappers.ts";
import {
  createInitialCanvasDocumentState,
  extractTocHeadings,
  type MobileCanvasDocumentState,
} from "./mobile-editor-protocol.ts";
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

export interface MobileEditorBridgeController {
  readonly state: MobileCanvasDocumentState;
  readonly theme: MobileCanvasThemePayload;
  readonly effectiveTheme: "light" | "dark";
  readonly docRecord: DocumentRecord;
  readonly highlights: readonly DocumentHighlight[];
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
  readonly handleArticleSave: (markdown: string, expectedVersion: number) => void;
  readonly handleOutlineBatchMutate: (
    operations: readonly OutlineBatchOperation[],
  ) => Promise<BatchOutlineNodesResult | void>;
  readonly handleFocusRootChange: (nextRootId: OutlineNodeId | null) => void;
  readonly handleNavigateWikilink: (target: string) => void;
  readonly handleOpenBinding: (binding: AdeThreadBinding) => void;
  readonly handleOpenMarginaliaSheet: (highlightId?: HighlightId) => void;
  readonly handleDispatchSelection: (quote: string, intent?: MobileSelectionIntent) => void;
  readonly handleCopyText: (text: string) => void;
  readonly handleOpenExternalUrl: (url: string) => void;
}

function useMobileEditorBridgeRefs() {
  const canvasRootRef = useRef<HTMLDivElement | null>(null);
  const articleEditorRef = useRef<ArticleEditorHandle | null>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle | null>(null);
  const dirtySaveGuardRef = useRef(createDirtySaveGuard());
  const scrollTrackerRef = useRef(createScrollDirectionTracker());
  const findControllerRef = useRef(createMobileFindController());
  const activeTriggerRef = useRef<MobileCanvasTrigger | null>(null);
  const imeSuppressedRef = useRef<boolean>(false);
  const lastArticleSelectionRef = useRef<ArticleSelectionRange | null>(null);
  const lastSelectionJsonRef = useRef<string>("");
  const lastTriggerJsonRef = useRef<string>("");
  const lastTocJsonRef = useRef<string>("");
  const lastDirtyEmittedRef = useRef<boolean>(false);
  const lastProgressEmittedRef = useRef<number>(-1);
  const latestMarkdownRef = useRef<string>("");
  const localOutlineNodesRef = useRef<readonly OutlineNode[]>([]);
  const setThemeRef = useRef<React.Dispatch<React.SetStateAction<MobileCanvasThemePayload>>>(() => {});

  const resetTransientBridgeCursors = useCallback((): void => {
    lastSelectionJsonRef.current = "";
    lastTriggerJsonRef.current = "";
    lastTocJsonRef.current = "";
    lastProgressEmittedRef.current = -1;
    activeTriggerRef.current = null;
    lastArticleSelectionRef.current = null;
    scrollTrackerRef.current.reset(0);
    if (typeof window !== "undefined") {
      window.scrollTo?.(0, 0);
    }
  }, []);

  return useMemo(
    () => ({
      canvasRootRef,
      articleEditorRef,
      outlineEditorRef,
      dirtySaveGuardRef,
      scrollTrackerRef,
      findControllerRef,
      activeTriggerRef,
      imeSuppressedRef,
      lastArticleSelectionRef,
      lastSelectionJsonRef,
      lastTriggerJsonRef,
      lastTocJsonRef,
      lastDirtyEmittedRef,
      lastProgressEmittedRef,
      latestMarkdownRef,
      localOutlineNodesRef,
      setThemeRef,
      resetTransientBridgeCursors,
    }),
    [
      activeTriggerRef,
      articleEditorRef,
      canvasRootRef,
      dirtySaveGuardRef,
      findControllerRef,
      imeSuppressedRef,
      lastArticleSelectionRef,
      lastDirtyEmittedRef,
      lastProgressEmittedRef,
      lastSelectionJsonRef,
      lastTocJsonRef,
      lastTriggerJsonRef,
      latestMarkdownRef,
      localOutlineNodesRef,
      outlineEditorRef,
      resetTransientBridgeCursors,
      scrollTrackerRef,
      setThemeRef,
    ],
  );
}

function useCanvasDocumentDerived(state: MobileCanvasDocumentState, liveMarkdown: string) {
  const docRecord = useMemo(() => toMobileCanvasDocumentRecord(state), [state]);
  const highlights = useMemo(
    () => toMobileCanvasHighlights(docRecord.id, state.highlights),
    [docRecord.id, state.highlights],
  );
  const bindings = useMemo(
    () => toMobileCanvasBindings(docRecord.id, state.bindings),
    [docRecord.id, state.bindings],
  );
  const tocHeadings = useMemo(
    () =>
      state.hasReceivedDocument && state.documentKind !== "outline"
        ? extractTocHeadings(liveMarkdown || state.markdown, state.title)
        : [],
    [liveMarkdown, state.documentKind, state.hasReceivedDocument, state.markdown, state.title],
  );
  return { docRecord, highlights, bindings, tocHeadings };
}

type MobileEditorBridgeRefs = ReturnType<typeof useMobileEditorBridgeRefs>;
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
}): HostMessageDispatchContext {
  const { snapshot, refs, saveActions, selectionActions } = params;
  return {
    state: snapshot.state,
    focusRootId: snapshot.focusRootId,
    undoAriaLabel: snapshot.t("outline.undo"),
    redoAriaLabel: snapshot.t("outline.redo"),
    canvasRoot: refs.canvasRootRef.current,
    articleHandle: refs.articleEditorRef.current,
    outlineHandle: refs.outlineEditorRef.current,
    dirtySaveGuard: refs.dirtySaveGuardRef.current,
    scrollTracker: refs.scrollTrackerRef.current,
    findController: refs.findControllerRef.current,
    activeTrigger: refs.activeTriggerRef.current,
    localOutlineNodes: refs.localOutlineNodesRef.current,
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
  };
}

function buildMobileBridgeController(params: {
  readonly state: MobileCanvasDocumentState;
  readonly theme: MobileCanvasThemePayload;
  readonly effectiveTheme: "light" | "dark";
  readonly derived: ReturnType<typeof useCanvasDocumentDerived>;
  readonly outlineNodes: readonly OutlineNode[];
  readonly focusRootId: OutlineNodeId | null;
  readonly isDirty: boolean;
  /** Set when the last save never reached the native host; the canvas keeps the buffer dirty. */
  readonly saveDeliveryFailure: MobileSaveDeliveryFailure | null;
  readonly imeSuppressed: boolean;
  readonly refs: MobileEditorBridgeRefs;
  readonly saveActions: MobileEditorSaveActions;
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
    ...params.hostCallbacks,
  };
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

  // The host dispatcher is rebuilt every commit so a message always observes the newest state,
  // yet the exported reference stays frozen: Bridge v2 listeners are registered once per mount.
  const dispatchRef = useRef<(msg: MobileHostToCanvasMessage) => void>(() => {});
  useLayoutEffect(() => {
    dispatchRef.current = (msg: MobileHostToCanvasMessage): void => {
      dispatchMobileHostMessage(
        msg,
        buildHostDispatchContext({
          snapshot: latestRef.current,
          refs,
          saveActions,
          selectionActions,
          setLocalOutlineNodes,
          setFocusRootId,
          setIsDirty,
          setLiveMarkdown,
          setState,
          setImeSuppressed,
        }),
      );
    };
  });

  const handleIncomingHostMessage = useCallback(
    (msg: MobileHostToCanvasMessage): void => {
      dispatchRef.current(msg);
    },
    [],
  );

  const { theme, setTheme, effectiveTheme } = useMobileEditorHostSync({
    initialDocId, state, latestStateRef: latestRef, canvasRootRef: refs.canvasRootRef,
    articleEditorRef: refs.articleEditorRef, findControllerRef: refs.findControllerRef,
    handleIncomingHostMessage,
  });

  useLayoutEffect(() => {
    refs.setThemeRef.current = setTheme;
  }, [refs.setThemeRef, setTheme]);

  useMobileEditorListeners({
    documentId: state.documentId, documentKind: state.documentKind, mode: state.mode,
    hasReceivedDocument: state.hasReceivedDocument, imeSuppressed, highlights: derived.highlights,
    tocHeadings: derived.tocHeadings, canvasRootRef: refs.canvasRootRef,
    articleEditorRef: refs.articleEditorRef, scrollTrackerRef: refs.scrollTrackerRef,
    lastTocJsonRef: refs.lastTocJsonRef, lastProgressEmittedRef: refs.lastProgressEmittedRef,
    onFlushBeforeBackground: saveActions.flushImmediately,
    onSelectionActivity: selectionActions.scheduleSelectionAndTriggerEmit,
    onClearActiveTrigger: selectionActions.handleClearTriggerOnModeExit,
  });

  return buildMobileBridgeController({
    state, theme, effectiveTheme, derived, outlineNodes: localOutlineNodes,
    focusRootId, isDirty, saveDeliveryFailure, imeSuppressed, refs, saveActions, hostCallbacks,
  });
}
