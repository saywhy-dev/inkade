import { asOutlineNodeId } from "@inkade/core/pure";
import type { DocumentId } from "@inkade/core";
import { t as translate, useInkadeLocale } from "@inkade/i18n";
import { baseKeymap } from "@tiptap/pm/commands";
import { history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { searchReplacePluginKey, createSearchReplacePlugin } from "../../core/prosemirror-search.ts";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { outlineSchema } from "../outline-schema.ts";
import { createOutlineKeymapPlugin } from "./outline-commands.ts";
import { handleOutlineCopy } from "./outline-copy.ts";
import { handleOutlineClick, handleOutlinePaste, handleOutlineTriggerKeyDown } from "./outline-dom-events.ts";
import { createOutlineLivePreviewPlugin } from "./outline-live-preview.ts";
import { resolveOutlineNodeMetaViewModel } from "./outline-meta-view-model.ts";
import { moveOutlineItemOnDrop } from "./outline-tree-commands.ts";
import { OutlineItemNodeView } from "./OutlineItemNodeView.ts";
import { PM_TX_META } from "./pm-helpers.ts";
import type {
  ActiveTrigger,
  NodeActionMenuState,
  NodeViewActionBridge,
  OutlineDeferTarget,
  OutlineHistoryState,
  OutlineLatestState,
  OutlineTriggerItem,
  OutlineViewMode,
  PendingDeleteGuard,
  ProseMirrorOutlineEditorProps,
} from "./types.ts";

export interface CommittedOutlineSession {
  readonly documentId: DocumentId;
  readonly readOnly: boolean;
  readonly onBatchMutate: ProseMirrorOutlineEditorProps["onBatchMutate"];
}

export interface UseOutlineEditorViewOptions {
  readonly effectiveEditorKey: string;
  readonly documentId: DocumentId;
  readonly readOnly: boolean;
  readonly viewMode: OutlineViewMode;
  readonly rolloverDocDatesById?: ProseMirrorOutlineEditorProps["rolloverDocDatesById"];
  readonly onBatchMutate: ProseMirrorOutlineEditorProps["onBatchMutate"];
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly metaSlotsMapRef: React.RefObject<Map<string, HTMLElement>>;
  readonly lastSyncedNodesRef: React.RefObject<ProseMirrorOutlineEditorProps["nodes"]>;
  readonly isApplyingExternalRef: React.RefObject<boolean>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly activeTriggerRef: React.RefObject<ActiveTrigger | null>;
  readonly triggerSelectionRef: React.RefObject<{
    readonly items: readonly OutlineTriggerItem[];
    readonly index: number;
    readonly apply: (itemIndex: number) => void;
  }>;
  readonly setActiveTrigger: React.Dispatch<React.SetStateAction<ActiveTrigger | null>>;
  readonly setTriggerIndex: React.Dispatch<React.SetStateAction<number>>;
  readonly updateTriggerFromView: (view: EditorView) => void;
  readonly setNodeMenu: React.Dispatch<React.SetStateAction<NodeActionMenuState | null>>;
  readonly setDeleteGuard: React.Dispatch<React.SetStateAction<PendingDeleteGuard | null>>;
  readonly resetSyncScope: (initialScopeRootId: OutlineLatestState["focusRootId"]) => void;
  readonly scheduleFlush: (immediate?: boolean) => void;
  readonly flushPendingSnapshot: (view: EditorView | null, handlers: CommittedOutlineSession | null) => void;
  readonly syncMetaSlotsState: () => void;
  readonly syncHighlightScroll: () => void;
  readonly executeToggleTodo: (itemPos: number, nodeId?: string | null) => void;
  readonly executeToggleTodoCheckbox: (itemPos: number, nodeId?: string | null) => void;
  readonly executeDeferNode: (itemPos: number, target: OutlineDeferTarget, knownNodeId?: string | null) => Promise<void>;
  readonly executeToggleCollapse: (itemPos: number, nodeId?: string | null) => void;
  readonly executeAddOrFocusNote: (itemPos: number, nodeId?: string | null) => void;
  readonly executeProtectedDelete: (itemPos: number, nodeId: string | null, sourceBindingId: string | null, force?: boolean) => void;
  readonly onHistoryStateChange?: ((state: OutlineHistoryState) => void) | undefined;
}

export function useOutlineEditorView(options: UseOutlineEditorViewOptions) {
  const {
    effectiveEditorKey, documentId, readOnly, viewMode, rolloverDocDatesById,
    onBatchMutate,
    editorHostRef, viewRef, metaSlotsMapRef,
    lastSyncedNodesRef, isApplyingExternalRef, latestRef, activeTriggerRef, triggerSelectionRef,
    setActiveTrigger, setTriggerIndex, updateTriggerFromView, setNodeMenu, setDeleteGuard,
    resetSyncScope, scheduleFlush, flushPendingSnapshot, syncMetaSlotsState, syncHighlightScroll,
    executeToggleTodo, executeToggleTodoCheckbox, executeDeferNode,
    executeToggleCollapse, executeAddOrFocusNote, executeProtectedDelete,
    onHistoryStateChange,
  } = options;
  const { locale } = useInkadeLocale();
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [searchView, setSearchView] = useState<EditorView | null>(null);
  const [searchTxSeq, setSearchTxSeq] = useState(0);
  const historyStateRef = useRef<OutlineHistoryState>({ canUndo: false, canRedo: false });

  const committedSessionKeyRef = useRef<string>(effectiveEditorKey);
  const committedSessionRef = useRef<CommittedOutlineSession | null>(null);
  const activeNodeViewsRef = useRef<Set<OutlineItemNodeView>>(new Set());
  const prevReadOnlyRef = useRef<boolean>(readOnly);
  const prevViewModeRef = useRef<OutlineViewMode>(viewMode);
  const rolloverDocDatesRef = useRef(rolloverDocDatesById);
  const callbacksRef = useRef({
    setActiveTrigger,
    setTriggerIndex,
    updateTriggerFromView,
    setNodeMenu,
    setDeleteGuard,
    resetSyncScope,
    scheduleFlush,
    flushPendingSnapshot,
    syncMetaSlotsState,
    syncHighlightScroll,
    executeToggleTodo,
    executeToggleTodoCheckbox,
    executeDeferNode,
    executeToggleCollapse,
    executeAddOrFocusNote,
    executeProtectedDelete,
    onHistoryStateChange,
  });
  useLayoutEffect(() => {
    rolloverDocDatesRef.current = rolloverDocDatesById;
    callbacksRef.current = {
      setActiveTrigger,
      setTriggerIndex,
      updateTriggerFromView,
      setNodeMenu,
      setDeleteGuard,
      resetSyncScope,
      scheduleFlush,
      flushPendingSnapshot,
      syncMetaSlotsState,
      syncHighlightScroll,
      executeToggleTodo,
      executeToggleTodoCheckbox,
      executeDeferNode,
      executeToggleCollapse,
      executeAddOrFocusNote,
      executeProtectedDelete,
      onHistoryStateChange,
    };
  });

  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    const mountFocusRoot = latestRef.current.focusRootId;
    callbacksRef.current.resetSyncScope(mountFocusRoot);
    const initialDoc = outlineToProseMirrorDoc(
      latestRef.current.nodes,
      latestRef.current.focusRootId,
      outlineSchema,
    );
    lastSyncedNodesRef.current = latestRef.current.nodes;

    const decoPlugin = createOutlineLivePreviewPlugin({
      metaSlots: metaSlotsMapRef.current,
      needsMetaSlot: (attrs) =>
        resolveOutlineNodeMetaViewModel(
          attrs,
          latestRef.current.activeById,
          latestRef.current.bindingsByNode,
          rolloverDocDatesRef.current,
        ).needsSlot,
      getHighlightedNodeId: () => latestRef.current.highlightedNodeId,
      getEmptyLineHint: () => (latestRef.current.readOnly ? null : latestRef.current.emptyLineHint),
      trackFocus: true,
      getIsReadOnly: () => latestRef.current.readOnly,
    });

    const nodeViewBridge: NodeViewActionBridge = {
      readOnly: () => latestRef.current.readOnly,
      getViewMode: () => latestRef.current.viewMode ?? "outline",
      onZoomIn: (nodeId) => {
        if (nodeId.trim()) latestRef.current.setFocusRootId(asOutlineNodeId(nodeId));
      },
      onToggleTodo: (itemPos) => callbacksRef.current.executeToggleTodoCheckbox(itemPos),
      onToggleCollapse: (itemPos) => callbacksRef.current.executeToggleCollapse(itemPos),
      onAddNote: (itemPos) => callbacksRef.current.executeAddOrFocusNote(itemPos),
      onOpenNodeMenu: (itemPos, nodeId, sourceBindingId, rect) => {
        callbacksRef.current.setNodeMenu({
          itemPos,
          nodeId,
          sourceBindingId,
          rect: { left: rect.left, top: rect.top, bottom: rect.bottom },
        });
      },
      onDropMove: (draggedId, targetId, position) => {
        moveOutlineItemOnDrop(viewRef.current, latestRef.current.readOnly, draggedId, targetId, position);
      },
    };

    const state = EditorState.create({
      doc: initialDoc,
      schema: outlineSchema,
      plugins: [
        history(),
        createOutlineKeymapPlugin({
          latestRef,
          undoHandler: undo,
          redoHandler: redo,
          executeToggleTodo: (itemPos, nodeId) => callbacksRef.current.executeToggleTodo(itemPos, nodeId),
          executeDeferNode: (itemPos, target, knownNodeId) =>
            callbacksRef.current.executeDeferNode(itemPos, target, knownNodeId),
          executeToggleCollapse: (itemPos, nodeId) => callbacksRef.current.executeToggleCollapse(itemPos, nodeId),
          executeAddOrFocusNote: (itemPos, nodeId) => callbacksRef.current.executeAddOrFocusNote(itemPos, nodeId),
          executeProtectedDelete: (itemPos, nodeId, sourceBindingId, force) =>
            callbacksRef.current.executeProtectedDelete(itemPos, nodeId, sourceBindingId, force),
          setDeleteGuard: (value) => callbacksRef.current.setDeleteGuard(value),
        }),
        keymap(baseKeymap),
        decoPlugin,
        createSearchReplacePlugin(),
      ],
    });

    const activeNodeViews = activeNodeViewsRef.current;
    activeNodeViews.clear();
    prevReadOnlyRef.current = latestRef.current.readOnly;

    const view = new EditorView(host, {
      state,
      attributes: () => ({ role: "tree", "aria-label": translate("outline.editorAria") }),
      editable: () => !latestRef.current.readOnly,
      nodeViews: {
        outlineItem: (node, v, getPos) => {
          const itemView = new OutlineItemNodeView(node, v, getPos, nodeViewBridge, () => {
            activeNodeViews.delete(itemView);
          });
          activeNodeViews.add(itemView);
          return itemView;
        },
      },
      dispatchTransaction: (tr) => {
        const nextState = view.state.apply(tr);
        view.updateState(nextState);
        const nextCanUndo = undo(nextState);
        const nextCanRedo = redo(nextState);
        setCanUndo(nextCanUndo);
        setCanRedo(nextCanRedo);
        const previousHistory = historyStateRef.current;
        if (
          previousHistory.canUndo !== nextCanUndo ||
          previousHistory.canRedo !== nextCanRedo
        ) {
          historyStateRef.current = { canUndo: nextCanUndo, canRedo: nextCanRedo };
          callbacksRef.current.onHistoryStateChange?.({
            canUndo: nextCanUndo,
            canRedo: nextCanRedo,
          });
        }
        if (tr.docChanged || Boolean(tr.getMeta(searchReplacePluginKey))) {
          setSearchTxSeq((prev) => prev + 1);
        }

        if (!isApplyingExternalRef.current && tr.docChanged) {
          callbacksRef.current.scheduleFlush(false);
        }
        if (tr.docChanged || tr.selectionSet) {
          callbacksRef.current.updateTriggerFromView(view);
        }
        if (tr.docChanged) {
          requestAnimationFrame(() => callbacksRef.current.syncMetaSlotsState());
        }
      },
      handleKeyDown: (v, event) =>
        handleOutlineTriggerKeyDown({
          view: v,
          event,
          activeTriggerRef,
          triggerSelectionRef,
          setTriggerIndex: (value) => callbacksRef.current.setTriggerIndex(value),
          setActiveTrigger: (value) => callbacksRef.current.setActiveTrigger(value),
        }),
      handlePaste: (v, event) =>
        handleOutlinePaste(v, event, latestRef, (immediate) => callbacksRef.current.scheduleFlush(immediate)),
      handleDOMEvents: {
        copy: (v, event) => handleOutlineCopy(v, event, latestRef),
        compositionend: (v) => {
          requestAnimationFrame(() => {
            if (v.isDestroyed) return;
            callbacksRef.current.updateTriggerFromView(v);
          });
          return false;
        },
      },
      handleClick: (_v, _pos, event) => handleOutlineClick(event, latestRef),
    });

    const metaSlotsMap = metaSlotsMapRef.current;
    viewRef.current = view;
    setSearchView(view);
    callbacksRef.current.syncHighlightScroll();
    committedSessionKeyRef.current = effectiveEditorKey;
    committedSessionRef.current = {
      documentId: latestRef.current.documentId,
      readOnly: latestRef.current.readOnly,
      onBatchMutate: latestRef.current.onBatchMutate,
    };
    const handleUnloadFlush = (): void => {
      callbacksRef.current.flushPendingSnapshot(view, committedSessionRef.current);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", handleUnloadFlush);
      window.addEventListener("pagehide", handleUnloadFlush);
    }
    requestAnimationFrame(() => callbacksRef.current.syncMetaSlotsState());

    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("beforeunload", handleUnloadFlush);
        window.removeEventListener("pagehide", handleUnloadFlush);
      }
      callbacksRef.current.flushPendingSnapshot(view, committedSessionRef.current);
      callbacksRef.current.resetSyncScope(mountFocusRoot);
      setSearchView((prev) => (prev === view ? null : prev));
      view.destroy();
      viewRef.current = null;
      activeNodeViews.clear();
      metaSlotsMap.clear();
    };
  }, [
    activeTriggerRef,
    editorHostRef,
    effectiveEditorKey,
    isApplyingExternalRef,
    lastSyncedNodesRef,
    latestRef,
    metaSlotsMapRef,
    triggerSelectionRef,
    viewRef,
  ]);

  useEffect(() => {
    const current = committedSessionRef.current;
    if (!current || committedSessionKeyRef.current !== effectiveEditorKey) return;
    if (!current.readOnly && readOnly) {
      flushPendingSnapshot(viewRef.current, current);
    }
    committedSessionRef.current = {
      documentId,
      readOnly,
      onBatchMutate,
    };
  }, [
    documentId,
    effectiveEditorKey,
    flushPendingSnapshot,
    onBatchMutate,
    readOnly,
    viewRef,
  ]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.isDestroyed) return;
    const expectedEditable = readOnly ? "false" : "true";
    view.setProps({ editable: () => !readOnly });
    if (view.dom.getAttribute("contenteditable") !== expectedEditable) {
      view.dom.contentEditable = expectedEditable;
    }
    if (prevReadOnlyRef.current !== readOnly || prevViewModeRef.current !== viewMode) {
      prevReadOnlyRef.current = readOnly;
      prevViewModeRef.current = viewMode;
      for (const itemView of activeNodeViewsRef.current) {
        itemView.syncReadOnly();
      }
      view.dispatch(
        view.state.tr.setMeta(PM_TX_META.REFRESH_DECOS, true).setMeta("addToHistory", false),
      );
    }
  }, [effectiveEditorKey, readOnly, viewMode, viewRef]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || view.isDestroyed) return;
    view.dom.setAttribute("aria-label", translate("outline.editorAria"));
    view.dispatch(
      view.state.tr.setMeta(PM_TX_META.REFRESH_DECOS, true).setMeta("addToHistory", false),
    );
  }, [locale, viewRef]);

  const flushPendingChanges = useCallback((): void => {
    const current = committedSessionRef.current;
    if (!current || current.readOnly) return;
    flushPendingSnapshot(viewRef.current, current);
  }, [flushPendingSnapshot, viewRef]);

  return {
    canUndo,
    canRedo,
    searchView,
    searchTxSeq,
    flushPendingChanges,
  };
}
