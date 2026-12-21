import { asOutlineNodeId, cycleTodoState, toggleTodoCheckedState } from "@inkade/core/pure";
import type { BatchOutlineNodesResult, OutlineNode } from "@inkade/core";
import { TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { useCallback, useState } from "react";
import { createClientTempNodeId, isClientTempNodeId } from "../outline-diff-ops.ts";
import { createOutlineItemNode, getOutlineItemAttrs, outlineSchema } from "../outline-schema.ts";
import { guardBindingProtectedAction } from "./outline-tree-commands.ts";
import {
  findItemPosByNodeId,
  findNoteInItem,
  findPreviousOutlineItemPos,
  getParaBoundsInItem,
  markExternalSyncTr,
  resolveOutlineItemPos,
} from "./pm-helpers.ts";
import type { OutlineDeferTarget, OutlineLatestState, PendingDeleteGuard } from "./types.ts";
import type { FlightSyncState } from "./useOutlineFlushQueue.ts";

export interface UseOutlineNodeActionsOptions {
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly lastSyncedNodesRef: React.RefObject<readonly OutlineNode[]>;
  readonly flightSyncRef: React.RefObject<FlightSyncState>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly tempToServerIdRef: React.RefObject<Map<string, string>>;
  readonly debouncedSync: { readonly cancel: () => void };
  readonly markDirty: () => void;
  readonly flushChanges: () => Promise<BatchOutlineNodesResult | null>;
  readonly syncMetaSlotsState: () => void;
}

export function useOutlineNodeActions({
  viewRef,
  lastSyncedNodesRef,
  flightSyncRef,
  latestRef,
  tempToServerIdRef,
  debouncedSync,
  markDirty,
  flushChanges,
  syncMetaSlotsState,
}: UseOutlineNodeActionsOptions) {
  const [deleteGuard, setDeleteGuard] = useState<PendingDeleteGuard | null>(null);

  const resolveLiveNodeId = useCallback(
    (nodeId?: string | null): string | null => {
      if (!nodeId) return null;
      let current = nodeId;
      const seen = new Set<string>();
      while (tempToServerIdRef.current.has(current) && !seen.has(current)) {
        seen.add(current);
        current = tempToServerIdRef.current.get(current)!;
      }
      return current;
    },
    [tempToServerIdRef],
  );

  const resolveLiveItemPos = useCallback(
    (fallbackItemPos: number, nodeId?: string | null): number | null => {
      const view = viewRef.current;
      if (!view) return null;
      return resolveOutlineItemPos(view.state.doc, fallbackItemPos, resolveLiveNodeId(nodeId));
    },
    [resolveLiveNodeId, viewRef],
  );

  const ensurePersistedNode = useCallback(
    async (itemPos: number, knownNodeId?: string | null): Promise<OutlineNode | null> => {
      const view = viewRef.current;
      if (!view) return null;
      const initialLiveId = resolveLiveNodeId(knownNodeId);
      const livePos = resolveOutlineItemPos(view.state.doc, itemPos, initialLiveId);
      if (livePos === null) return null;

      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return null;

      const rawAttrs = getOutlineItemAttrs(item.attrs);
      let resolvedId = initialLiveId ?? rawAttrs.nodeId;

      debouncedSync.cancel();

      let nodeObj = resolvedId
        ? latestRef.current.activeById.get(asOutlineNodeId(resolvedId)) ??
          lastSyncedNodesRef.current.find((n) => n.deletedAt === null && n.id === resolvedId)
        : undefined;
      const curFlight = flightSyncRef.current;
      const isDirtyOrInFlight = curFlight.status === "in_flight" || curFlight.dirty;
      if (isDirtyOrInFlight || !nodeObj) {
        markDirty();
        const batchRes = await flushChanges();
        if (batchRes) {
          if (resolvedId && batchRes.tempIdMap[resolvedId]) {
            resolvedId = batchRes.tempIdMap[resolvedId] ?? resolvedId;
          }
          const isTempOrAnonymous = !resolvedId || isClientTempNodeId(resolvedId);
          const expectedText = item.child(0).textContent;
          nodeObj =
            (resolvedId ? batchRes.nodes.find((n) => n.id === resolvedId) : undefined) ??
            (isTempOrAnonymous
              ? batchRes.created.find((n) => n.contentMarkdown === expectedText)
              : undefined);
        } else if (resolvedId) {
          nodeObj =
            latestRef.current.activeById.get(asOutlineNodeId(resolvedId)) ??
            lastSyncedNodesRef.current.find((n) => n.deletedAt === null && n.id === resolvedId) ??
            nodeObj;
        }
      }
      return nodeObj ?? null;
    },
    [
      debouncedSync,
      flightSyncRef,
      flushChanges,
      lastSyncedNodesRef,
      latestRef,
      markDirty,
      resolveLiveNodeId,
      viewRef,
    ],
  );

  const executeDeferNode = useCallback(
    async (itemPos: number, target: OutlineDeferTarget, knownNodeId?: string | null) => {
      const view = viewRef.current;
      const deferFn = latestRef.current.onDeferNode;
      if (!view || latestRef.current.readOnly || !deferFn) return;
      const nodeObj = await ensurePersistedNode(itemPos, knownNodeId);
      if (!nodeObj) return;
      const result = await deferFn(nodeObj, target);
      if (result?.targetDocId && viewRef.current === view) {
        const targetPos = findItemPosByNodeId(view.state.doc, nodeObj.id);
        const targetNode = targetPos !== null ? view.state.doc.nodeAt(targetPos) : null;
        if (targetPos !== null && targetNode) {
          const tr = markExternalSyncTr(
            view.state.tr.setNodeMarkup(targetPos, undefined, {
              ...targetNode.attrs,
              rolledOverToDocId: result.targetDocId,
            }),
          );
          view.dispatch(tr);
          syncMetaSlotsState();
        }
      }
    },
    [ensurePersistedNode, latestRef, syncMetaSlotsState, viewRef],
  );

  const applyCheckedTransition = useCallback(
    (
      itemPos: number,
      computeNext: (current: boolean | null) => boolean | null,
      nodeId?: string | null,
    ) => {
      const view = viewRef.current;
      if (!view || latestRef.current.readOnly) return;
      const livePos = resolveLiveItemPos(itemPos, nodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;
      const attrs = getOutlineItemAttrs(item.attrs);
      view.dispatch(
        view.state.tr.setNodeMarkup(livePos, undefined, {
          ...item.attrs,
          checked: computeNext(attrs.checked),
        }),
      );
    },
    [latestRef, resolveLiveItemPos, viewRef],
  );

  const executeToggleTodo = useCallback(
    (itemPos: number, nodeId?: string | null) =>
      applyCheckedTransition(itemPos, cycleTodoState, nodeId),
    [applyCheckedTransition],
  );

  const executeToggleTodoCheckbox = useCallback(
    (itemPos: number, nodeId?: string | null) =>
      applyCheckedTransition(itemPos, toggleTodoCheckedState, nodeId),
    [applyCheckedTransition],
  );

  const executeToggleCollapse = useCallback(
    (itemPos: number, nodeId?: string | null) => {
      const view = viewRef.current;
      if (!view) return;
      const livePos = resolveLiveItemPos(itemPos, nodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;
      const attrs = getOutlineItemAttrs(item.attrs);
      view.dispatch(
        view.state.tr.setNodeMarkup(livePos, undefined, {
          ...item.attrs,
          collapsed: !attrs.collapsed,
        }),
      );
    },
    [resolveLiveItemPos, viewRef],
  );

  const executeAddOrFocusNote = useCallback(
    (itemPos: number, nodeId?: string | null) => {
      const view = viewRef.current;
      if (!view || latestRef.current.readOnly) return;
      const livePos = resolveLiveItemPos(itemPos, nodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;

      const existing = findNoteInItem(item, livePos);
      if (existing) {
        view.dispatch(
          view.state.tr.setSelection(
            TextSelection.create(view.state.doc, existing.pos + 1 + existing.node.content.size),
          ),
        );
        view.focus();
        return;
      }

      const insertPos = livePos + 1 + item.child(0).nodeSize;
      const noteNode = outlineSchema.nodes["outlineNote"].create();
      let tr = view.state.tr.insert(insertPos, noteNode);
      tr = tr.setSelection(TextSelection.create(tr.doc, insertPos + 1));
      view.dispatch(tr);
      view.focus();
    },
    [latestRef, resolveLiveItemPos, viewRef],
  );

  const executeProtectedDelete = useCallback(
    (itemPos: number, nodeId: string | null, sourceBindingId: string | null, force = false) => {
      const view = viewRef.current;
      if (!view || latestRef.current.readOnly) return;

      const resolvedNodeId = resolveLiveNodeId(nodeId);
      const livePos = resolveOutlineItemPos(view.state.doc, itemPos, resolvedNodeId);
      if (livePos === null) return;
      const item = view.state.doc.nodeAt(livePos);
      if (!item || item.type.name !== "outlineItem") return;

      const itemAttrs = getOutlineItemAttrs(item.attrs);
      const effectiveNodeId = itemAttrs.nodeId ?? resolvedNodeId;
      const effectiveSourceBindingId = itemAttrs.sourceBindingId ?? sourceBindingId;

      if (
        !force &&
        guardBindingProtectedAction({
          nodeId: effectiveNodeId,
          sourceBindingId: effectiveSourceBindingId,
          bindingsCountByNode: latestRef.current.bindingsCountByNode,
          setDeleteGuard,
        })
      ) {
        return;
      }

      if (view.state.doc.childCount === 1 && livePos === 0) {
        const replacement = createOutlineItemNode({ nodeId: createClientTempNodeId() });
        view.dispatch(view.state.tr.replaceWith(0, item.nodeSize, replacement));
        return;
      }

      const prevPos = findPreviousOutlineItemPos(view.state.doc, livePos);
      let tr = view.state.tr.delete(livePos, livePos + item.nodeSize);
      if (prevPos !== null) {
        const mappedPrev = tr.mapping.map(prevPos);
        const prevNode = tr.doc.nodeAt(mappedPrev);
        if (prevNode) {
          tr = tr.setSelection(TextSelection.create(tr.doc, getParaBoundsInItem(prevNode, mappedPrev).to));
        }
      }
      view.dispatch(tr);
      view.focus();
    },
    [latestRef, resolveLiveNodeId, viewRef],
  );

  const handleConfirmProtectedDelete = useCallback((): void => {
    if (!deleteGuard || !viewRef.current) return;
    const pos = findItemPosByNodeId(viewRef.current.state.doc, deleteGuard.nodeId);
    if (pos !== null) {
      executeProtectedDelete(pos, deleteGuard.nodeId, null, true);
    }
    setDeleteGuard(null);
  }, [deleteGuard, executeProtectedDelete, viewRef]);

  return {
    deleteGuard,
    setDeleteGuard,
    resolveLiveNodeId,
    resolveLiveItemPos,
    ensurePersistedNode,
    executeDeferNode,
    executeToggleTodo,
    executeToggleTodoCheckbox,
    executeToggleCollapse,
    executeAddOrFocusNote,
    executeProtectedDelete,
    handleConfirmProtectedDelete,
  };
}
