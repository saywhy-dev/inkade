import { asOutlineNodeId, type DocumentId } from "@inkade/core";
import { t as translate } from "@inkade/i18n";
import { baseKeymap } from "@tiptap/pm/commands";
import { history, redo, undo } from "@tiptap/pm/history";
import { keymap } from "@tiptap/pm/keymap";
import { EditorState } from "@tiptap/pm/state";
import { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type * as Y from "yjs";
import { searchReplacePluginKey, createSearchReplacePlugin } from "../../core/prosemirror-search.ts";
import {
  createInkadeYjsProseMirrorPlugins,
  prosemirrorToYXmlFragment,
  yjsRedoCommand,
  yjsUndoCommand,
  ySyncPluginKey,
} from "../../core/yjs-prosemirror.ts";
import { outlineToProseMirrorDoc } from "../outline-diff-ops.ts";
import { outlineSchema } from "../outline-schema.ts";
import { createOutlineKeymapPlugin } from "./outline-commands.ts";
import { handleOutlineClick, handleOutlinePaste, handleOutlineTriggerKeyDown } from "./outline-dom-events.ts";
import { createOutlineLivePreviewPlugin } from "./outline-live-preview.ts";
import { resolveOutlineNodeMetaViewModel } from "./outline-meta-view-model.ts";
import { moveOutlineItemOnDrop } from "./outline-tree-commands.ts";
import { OutlineItemNodeView } from "./OutlineItemNodeView.ts";
import type {
  ActiveTrigger,
  NodeActionMenuState,
  NodeViewActionBridge,
  OutlineDeferTarget,
  OutlineLatestState,
  OutlineTriggerItem,
  PendingDeleteGuard,
  ProseMirrorOutlineEditorProps,
} from "./types.ts";

export interface CommittedOutlineSession {
  readonly documentId: DocumentId;
  readonly readOnly: boolean;
  readonly onBatchMutate: ProseMirrorOutlineEditorProps["onBatchMutate"];
  readonly onCreateNode: ProseMirrorOutlineEditorProps["onCreateNode"];
  readonly onUpdateNode: ProseMirrorOutlineEditorProps["onUpdateNode"];
  readonly onMoveNode: ProseMirrorOutlineEditorProps["onMoveNode"];
  readonly onDeleteNode: ProseMirrorOutlineEditorProps["onDeleteNode"];
}

export interface UseOutlineEditorViewOptions {
  readonly effectiveEditorKey: string;
  readonly documentId: DocumentId;
  readonly readOnly: boolean;
  readonly rolloverDocDatesById?: ProseMirrorOutlineEditorProps["rolloverDocDatesById"];
  readonly onBatchMutate: ProseMirrorOutlineEditorProps["onBatchMutate"];
  readonly onCreateNode: ProseMirrorOutlineEditorProps["onCreateNode"];
  readonly onUpdateNode: ProseMirrorOutlineEditorProps["onUpdateNode"];
  readonly onMoveNode: ProseMirrorOutlineEditorProps["onMoveNode"];
  readonly onDeleteNode: ProseMirrorOutlineEditorProps["onDeleteNode"];
  readonly collaborativeDoc?: Y.Doc | undefined;
  readonly syncFragmentName: string;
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
}

export function useOutlineEditorView(options: UseOutlineEditorViewOptions) {
  const {
    effectiveEditorKey, documentId, readOnly, rolloverDocDatesById,
    onBatchMutate, onCreateNode, onUpdateNode, onMoveNode, onDeleteNode,
    collaborativeDoc, syncFragmentName, editorHostRef, viewRef, metaSlotsMapRef,
    lastSyncedNodesRef, isApplyingExternalRef, latestRef, activeTriggerRef, triggerSelectionRef,
    setActiveTrigger, setTriggerIndex, updateTriggerFromView, setNodeMenu, setDeleteGuard,
    resetSyncScope, scheduleFlush, flushPendingSnapshot, syncMetaSlotsState, syncHighlightScroll,
    executeToggleTodo, executeToggleTodoCheckbox, executeDeferNode,
    executeToggleCollapse, executeAddOrFocusNote, executeProtectedDelete,
  } = options;
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [searchView, setSearchView] = useState<EditorView | null>(null);
  const [searchTxSeq, setSearchTxSeq] = useState(0);

  const committedSessionKeyRef = useRef<string>(effectiveEditorKey);
  const committedSessionRef = useRef<CommittedOutlineSession | null>(null);
  const rolloverDocDatesRef = useRef(rolloverDocDatesById);
  useLayoutEffect(() => {
    rolloverDocDatesRef.current = rolloverDocDatesById;
  });

  useEffect(() => {
    const host = editorHostRef.current;
    if (!host) return;

    const mountFocusRoot = latestRef.current.focusRootId;
    resetSyncScope(mountFocusRoot);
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
    });

    const nodeViewBridge: NodeViewActionBridge = {
      readOnly: () => latestRef.current.readOnly,
      onZoomIn: (nodeId) => {
        if (nodeId.trim()) latestRef.current.setFocusRootId(asOutlineNodeId(nodeId));
      },
      onToggleTodo: (itemPos) => executeToggleTodoCheckbox(itemPos),
      onToggleCollapse: (itemPos) => executeToggleCollapse(itemPos),
      onAddNote: (itemPos) => executeAddOrFocusNote(itemPos),
      onOpenNodeMenu: (itemPos, nodeId, sourceBindingId, rect) => {
        setNodeMenu({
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

    const yjsFragment = collaborativeDoc ? collaborativeDoc.getXmlFragment(syncFragmentName) : null;
    if (yjsFragment && yjsFragment.length === 0) {
      prosemirrorToYXmlFragment(initialDoc, yjsFragment);
    }
    const isCollaborative = Boolean(yjsFragment);
    const undoHandler = yjsFragment ? yjsUndoCommand : undo;
    const redoHandler = yjsFragment ? yjsRedoCommand : redo;

    const state = EditorState.create({
      ...(yjsFragment ? {} : { doc: initialDoc }),
      schema: outlineSchema,
      plugins: [
        ...(yjsFragment ? createInkadeYjsProseMirrorPlugins(yjsFragment) : [history()]),
        createOutlineKeymapPlugin({
          latestRef,
          undoHandler,
          redoHandler,
          executeToggleTodo,
          executeDeferNode,
          executeToggleCollapse,
          executeAddOrFocusNote,
          executeProtectedDelete,
          setDeleteGuard,
        }),
        keymap(baseKeymap),
        decoPlugin,
        createSearchReplacePlugin(),
      ],
    });

    const view = new EditorView(host, {
      state,
      attributes: () => ({ role: "tree", "aria-label": translate("outline.editorAria") }),
      editable: () => !latestRef.current.readOnly,
      nodeViews: {
        outlineItem: (node, v, getPos) => new OutlineItemNodeView(node, v, getPos, nodeViewBridge),
      },
      dispatchTransaction: (tr) => {
        const nextState = view.state.apply(tr);
        view.updateState(nextState);
        setCanUndo(undoHandler(nextState));
        setCanRedo(redoHandler(nextState));
        if (tr.docChanged || Boolean(tr.getMeta(searchReplacePluginKey))) {
          setSearchTxSeq((prev) => prev + 1);
        }

        const isRemoteYjs = Boolean(tr.getMeta(ySyncPluginKey));
        if (!isCollaborative && !isApplyingExternalRef.current && !isRemoteYjs && tr.docChanged) {
          scheduleFlush(false);
        }
        if (tr.docChanged || tr.selectionSet) {
          updateTriggerFromView(view);
        }
        if (tr.docChanged) {
          requestAnimationFrame(() => syncMetaSlotsState());
        }
      },
      handleKeyDown: (v, event) =>
        handleOutlineTriggerKeyDown({
          view: v,
          event,
          activeTriggerRef,
          triggerSelectionRef,
          setTriggerIndex,
          setActiveTrigger,
        }),
      handlePaste: (v, event) => handleOutlinePaste(v, event, latestRef, scheduleFlush),
      handleClick: (_v, _pos, event) => handleOutlineClick(event, latestRef),
    });

    const metaSlotsMap = metaSlotsMapRef.current;
    viewRef.current = view;
    setSearchView(view);
    syncHighlightScroll();
    committedSessionKeyRef.current = effectiveEditorKey;
    committedSessionRef.current = {
      documentId: latestRef.current.documentId,
      readOnly: latestRef.current.readOnly,
      onBatchMutate: latestRef.current.onBatchMutate,
      onCreateNode: latestRef.current.onCreateNode,
      onUpdateNode: latestRef.current.onUpdateNode,
      onMoveNode: latestRef.current.onMoveNode,
      onDeleteNode: latestRef.current.onDeleteNode,
    };
    const handleUnloadFlush = (): void => {
      flushPendingSnapshot(view, committedSessionRef.current);
    };
    if (typeof window !== "undefined") {
      window.addEventListener("beforeunload", handleUnloadFlush);
      window.addEventListener("pagehide", handleUnloadFlush);
    }
    requestAnimationFrame(() => syncMetaSlotsState());

    return () => {
      if (typeof window !== "undefined") {
        window.removeEventListener("beforeunload", handleUnloadFlush);
        window.removeEventListener("pagehide", handleUnloadFlush);
      }
      flushPendingSnapshot(view, committedSessionRef.current);
      resetSyncScope(mountFocusRoot);
      setSearchView((prev) => (prev === view ? null : prev));
      view.destroy();
      viewRef.current = null;
      metaSlotsMap.clear();
    };
  }, [
    activeTriggerRef,
    collaborativeDoc,
    editorHostRef,
    effectiveEditorKey,
    executeAddOrFocusNote,
    executeDeferNode,
    executeProtectedDelete,
    executeToggleCollapse,
    executeToggleTodo,
    executeToggleTodoCheckbox,
    flushPendingSnapshot,
    isApplyingExternalRef,
    lastSyncedNodesRef,
    latestRef,
    metaSlotsMapRef,
    resetSyncScope,
    scheduleFlush,
    setActiveTrigger,
    setDeleteGuard,
    setNodeMenu,
    setTriggerIndex,
    syncFragmentName,
    syncHighlightScroll,
    syncMetaSlotsState,
    triggerSelectionRef,
    updateTriggerFromView,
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
      onCreateNode,
      onUpdateNode,
      onMoveNode,
      onDeleteNode,
    };
  }, [
    documentId,
    effectiveEditorKey,
    flushPendingSnapshot,
    onBatchMutate,
    onCreateNode,
    onDeleteNode,
    onMoveNode,
    onUpdateNode,
    readOnly,
    viewRef,
  ]);

  return {
    canUndo,
    canRedo,
    searchView,
    searchTxSeq,
  };
}
