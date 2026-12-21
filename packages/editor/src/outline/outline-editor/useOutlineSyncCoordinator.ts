import { asOutlineNodeId } from "@inkade/core/pure";
import type {
  AdeThreadBinding,
  DocumentId,
  OutlineNode,
  OutlineNodeId,
} from "@inkade/core";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import { outlineToProseMirrorDoc, prosemirrorToOutlineBatchOps } from "../outline-diff-ops.ts";
import { outlineSchema } from "../outline-schema.ts";
import { reconcileExternalNodesIntoDoc } from "./outline-reconcile.ts";
import { findItemPosByNodeId, markExternalSyncTr, markRefreshDecosTr } from "./pm-helpers.ts";
import type { OutlineLatestState } from "./types.ts";
import {
  IDLE_FLIGHT_SYNC_STATE,
  useOutlineFlushQueue,
  type FlightSyncState,
} from "./useOutlineFlushQueue.ts";
import { useOutlineMetaSlots } from "./useOutlineMetaSlots.ts";
import { useOutlineNodeActions } from "./useOutlineNodeActions.ts";

export type { FlightSyncState };

export interface UseOutlineSyncCoordinatorOptions {
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly editorHostRef: React.RefObject<HTMLDivElement | null>;
  readonly metaSlotsMapRef: React.RefObject<Map<string, HTMLElement>>;
  readonly lastSyncedNodesRef: React.RefObject<readonly OutlineNode[]>;
  readonly flightSyncRef: React.RefObject<FlightSyncState>;
  readonly isApplyingExternalRef: React.RefObject<boolean>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly nodes: readonly OutlineNode[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly rolloverDocDatesById?: ReadonlyMap<DocumentId, string> | undefined;
  readonly focusRootId: OutlineNodeId | null;
  readonly highlightedNodeId?: OutlineNodeId | null | undefined;
  readonly onCommitFocusRootId?: ((nextId: OutlineNodeId | null, notifyParent: boolean) => void) | undefined;
  readonly isComposingIme?: boolean | undefined;
  readonly syncDebounceMs?: number | undefined;
}

export function useOutlineSyncCoordinator(options: UseOutlineSyncCoordinatorOptions) {
  const {
    viewRef, editorHostRef, metaSlotsMapRef, lastSyncedNodesRef, flightSyncRef, isApplyingExternalRef,
    latestRef, nodes, bindings, rolloverDocDatesById, focusRootId, highlightedNodeId,
    onCommitFocusRootId, isComposingIme = false, syncDebounceMs,
  } = options;
  const scopeEpochRef = useRef<number>(0);
  const docScopeRootRef = useRef<OutlineNodeId | null>(focusRootId);
  const pendingTargetFocusRootRef = useRef<OutlineNodeId | null>(focusRootId);
  const zoomRequestSeqRef = useRef<number>(0);
  const sseUpdateSeqRef = useRef<number>(0);
  const prevNodesPropRef = useRef<readonly OutlineNode[]>(nodes);
  const tempToServerIdRef = useRef<Map<string, string>>(new Map());
  const lastScrolledHighlightRef = useRef<OutlineNodeId | null>(null);
  const lastRevealAttemptRef = useRef<OutlineNodeId | null>(null);
  const metaSyncRafRef = useRef<number | null>(null);

  const { metaSlotEntries, syncMetaSlotsState } = useOutlineMetaSlots({
    viewRef,
    metaSlotsMapRef,
    isApplyingExternalRef,
    latestRef,
    bindings,
    rolloverDocDatesById,
    highlightedNodeId,
  });

  const scheduleScopeMetaSlotsSync = useCallback(() => {
    if (metaSyncRafRef.current !== null) cancelAnimationFrame(metaSyncRafRef.current);
    metaSyncRafRef.current = requestAnimationFrame(() => {
      metaSyncRafRef.current = null;
      syncMetaSlotsState();
    });
  }, [syncMetaSlotsState]);

  useEffect(() => () => {
    if (metaSyncRafRef.current !== null) {
      cancelAnimationFrame(metaSyncRafRef.current);
      metaSyncRafRef.current = null;
    }
  }, []);

  const { debouncedSync, markDirty, flushChanges, flushPendingSnapshot, scheduleFlush, resetFlushQueue } =
    useOutlineFlushQueue({
      viewRef,
      lastSyncedNodesRef,
      flightSyncRef,
      isApplyingExternalRef,
      latestRef,
      scopeEpochRef,
      docScopeRootRef,
      sseUpdateSeqRef,
      tempToServerIdRef,
      syncMetaSlotsState,
      syncDebounceMs,
    });

  const nodeActions = useOutlineNodeActions({
    viewRef,
    lastSyncedNodesRef,
    flightSyncRef,
    latestRef,
    tempToServerIdRef,
    debouncedSync,
    markDirty,
    flushChanges,
    syncMetaSlotsState,
  });
  const { resolveLiveNodeId, executeToggleCollapse } = nodeActions;

  const resetSyncScope = useCallback(
    (initialScopeRootId: OutlineNodeId | null) => {
      resetFlushQueue();
      scopeEpochRef.current += 1;
      docScopeRootRef.current = initialScopeRootId;
      pendingTargetFocusRootRef.current = initialScopeRootId;
      tempToServerIdRef.current.clear();
    },
    [resetFlushQueue],
  );

  const drainCurrentScopeOps = useCallback(
    async (reqSeq: number, view: EditorView): Promise<boolean> => {
      if (latestRef.current.readOnly) return true;
      for (let attempt = 0; attempt < 4; attempt += 1) {
        if (zoomRequestSeqRef.current !== reqSeq || viewRef.current !== view) return false;
        const currentOps = prosemirrorToOutlineBatchOps(
          lastSyncedNodesRef.current,
          view.state.doc,
          docScopeRootRef.current,
        );
        const curFlight = flightSyncRef.current;
        if (curFlight.status !== "in_flight" && !curFlight.dirty && currentOps.length === 0) {
          return true;
        }
        const hadOpsOrInFlight = currentOps.length > 0 || curFlight.status === "in_flight";
        const batchRes = await flushChanges();
        if (!latestRef.current.onBatchMutate) return true;
        if (hadOpsOrInFlight && !batchRes) return false;
      }
      return zoomRequestSeqRef.current === reqSeq && viewRef.current === view;
    },
    [flightSyncRef, flushChanges, lastSyncedNodesRef, latestRef, viewRef],
  );

  const applyScopeDocument = useCallback(
    (view: EditorView, sourceNodes: readonly OutlineNode[], targetRoot: OutlineNodeId | null) => {
      const nextDoc = outlineToProseMirrorDoc(sourceNodes, targetRoot, outlineSchema);
      isApplyingExternalRef.current = true;
      try {
        view.dispatch(
          markExternalSyncTr(view.state.tr.replaceWith(0, view.state.doc.content.size, nextDoc.content)),
        );
      } finally {
        isApplyingExternalRef.current = false;
      }
      docScopeRootRef.current = targetRoot;
      pendingTargetFocusRootRef.current = targetRoot;
      lastSyncedNodesRef.current = sourceNodes;
      scheduleScopeMetaSlotsSync();
    },
    [isApplyingExternalRef, lastSyncedNodesRef, scheduleScopeMetaSlotsSync],
  );

  const rollbackPendingFocusRoot = useCallback(
    (reqSeq: number, targetId: OutlineNodeId | null) => {
      if (zoomRequestSeqRef.current === reqSeq && pendingTargetFocusRootRef.current === targetId) {
        pendingTargetFocusRootRef.current = docScopeRootRef.current;
      }
    },
    [],
  );

  const requestFocusRootChange = useCallback(
    async (
      nextId: OutlineNodeId | null,
      options?: { readonly notifyParent?: boolean | undefined },
    ): Promise<void> => {
      const notifyParent = options?.notifyParent ?? true;
      if (nextId === pendingTargetFocusRootRef.current) return;

      pendingTargetFocusRootRef.current = nextId;
      const reqSeq = ++zoomRequestSeqRef.current;
      const view = viewRef.current;
      debouncedSync.cancel();

      try {
        if (view && !(await drainCurrentScopeOps(reqSeq, view))) {
          rollbackPendingFocusRoot(reqSeq, nextId);
          return;
        }
      } catch (err) {
        console.warn("[outline-sync] pre-zoom flush aborted:", err);
        rollbackPendingFocusRoot(reqSeq, nextId);
        return;
      }

      if (zoomRequestSeqRef.current !== reqSeq) return;
      const resolvedNext = nextId ? asOutlineNodeId(resolveLiveNodeId(nextId) ?? nextId) : null;
      pendingTargetFocusRootRef.current = resolvedNext;
      scopeEpochRef.current += 1;

      if (onCommitFocusRootId) onCommitFocusRootId(resolvedNext, notifyParent);
      else latestRef.current.setFocusRootId(resolvedNext);
    },
    [debouncedSync, drainCurrentScopeOps, latestRef, onCommitFocusRootId, resolveLiveNodeId, rollbackPendingFocusRoot, viewRef],
  );

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;

    const nodesPropChanged = prevNodesPropRef.current !== nodes;
    prevNodesPropRef.current = nodes;

    const curFlight = flightSyncRef.current;
    const hasPendingOrInFlight = curFlight.status === "in_flight" || curFlight.dirty;
    if (
      nodes.length === 0 &&
      (hasPendingOrInFlight ||
        (lastSyncedNodesRef.current.length === 0 && view.state.doc.textContent.trim().length > 0))
    ) {
      return;
    }

    const activeServerById = new Map(nodes.filter((n) => n.deletedAt === null).map((n) => [n.id, n]));
    const activeBaseById = new Map(
      lastSyncedNodesRef.current.filter((n) => n.deletedAt === null).map((n) => [n.id, n]),
    );

    if (
      docScopeRootRef.current !== null &&
      docScopeRootRef.current === focusRootId &&
      !activeServerById.has(docScopeRootRef.current) &&
      activeBaseById.has(docScopeRootRef.current)
    ) {
      debouncedSync.cancel();
      scopeEpochRef.current += 1;
      flightSyncRef.current = IDLE_FLIGHT_SYNC_STATE;
      applyScopeDocument(view, nodes, null);
      onCommitFocusRootId?.(null, true);
      return;
    }

    if (docScopeRootRef.current !== focusRootId) {
      debouncedSync.cancel();
      const pendingOldOps = prosemirrorToOutlineBatchOps(
        lastSyncedNodesRef.current,
        view.state.doc,
        docScopeRootRef.current,
      );
      const needsSerialAsyncDrain =
        curFlight.status === "idle" &&
        (curFlight.dirty || pendingOldOps.length > 0) &&
        Boolean(latestRef.current.onBatchMutate) &&
        !latestRef.current.readOnly;

      if (needsSerialAsyncDrain) {
        const reqSeq = ++zoomRequestSeqRef.current;
        pendingTargetFocusRootRef.current = focusRootId;
        void drainCurrentScopeOps(reqSeq, view)
          .then((drainedOk) => {
            if (!drainedOk || zoomRequestSeqRef.current !== reqSeq || viewRef.current !== view) {
              rollbackPendingFocusRoot(reqSeq, focusRootId);
              return;
            }
            scopeEpochRef.current += 1;
            flightSyncRef.current = IDLE_FLIGHT_SYNC_STATE;
            applyScopeDocument(view, lastSyncedNodesRef.current, focusRootId);
          })
          .catch((err) => {
            console.warn("[outline-sync] external scope switch drain failed:", err);
            rollbackPendingFocusRoot(reqSeq, focusRootId);
          });
        return;
      }

      if (curFlight.status === "idle" && (curFlight.dirty || pendingOldOps.length > 0)) {
        void flushChanges();
      }
      scopeEpochRef.current += 1;
      flightSyncRef.current = IDLE_FLIGHT_SYNC_STATE;
      applyScopeDocument(view, nodesPropChanged ? nodes : lastSyncedNodesRef.current, focusRootId);
      return;
    }

    if (nodesPropChanged) sseUpdateSeqRef.current += 1;

    const { tr, nextLastSyncedNodes } = reconcileExternalNodesIntoDoc({
      state: view.state,
      schema: outlineSchema,
      baseNodes: lastSyncedNodesRef.current,
      serverNodes: nodes,
      focusRootId: docScopeRootRef.current,
      hasEditorFocus: typeof view.hasFocus === "function" ? view.hasFocus() : false,
      isComposing: Boolean(view.composing) || isComposingIme,
      inFlightOps: curFlight.status === "in_flight" ? curFlight.ops : [],
    });

    lastSyncedNodesRef.current = nextLastSyncedNodes;
    if (!tr && !nodesPropChanged) return;

    isApplyingExternalRef.current = true;
    try {
      view.dispatch(tr ?? markRefreshDecosTr(view.state.tr));
    } finally {
      isApplyingExternalRef.current = false;
    }
    let cancelled = false;
    const rafId = requestAnimationFrame(() => {
      if (!cancelled) syncMetaSlotsState();
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [
    applyScopeDocument,
    debouncedSync,
    drainCurrentScopeOps,
    flightSyncRef,
    flushChanges,
    focusRootId,
    isApplyingExternalRef,
    isComposingIme,
    lastSyncedNodesRef,
    latestRef,
    nodes,
    onCommitFocusRootId,
    rollbackPendingFocusRoot,
    syncMetaSlotsState,
    viewRef,
  ]);

  const revealCollapsedAncestors = useCallback(
    (view: EditorView, targetId: OutlineNodeId) => {
      const activeById = latestRef.current.activeById;
      const collapsedAncestorIds: OutlineNodeId[] = [];
      const seen = new Set<OutlineNodeId>();
      let current = activeById.get(targetId);
      while (current?.parentNodeId && !seen.has(current.parentNodeId)) {
        seen.add(current.parentNodeId);
        const parent = activeById.get(current.parentNodeId);
        if (!parent) break;
        if (parent.collapsed) collapsedAncestorIds.push(parent.id);
        current = parent;
      }
      for (const ancestorId of collapsedAncestorIds.reverse()) {
        const pos = findItemPosByNodeId(view.state.doc, ancestorId);
        if (pos !== null) executeToggleCollapse(pos, ancestorId);
      }
    },
    [executeToggleCollapse, latestRef],
  );

  const syncHighlightScroll = useCallback(() => {
    const targetId = latestRef.current.highlightedNodeId;
    if (!targetId) {
      lastScrolledHighlightRef.current = null;
      lastRevealAttemptRef.current = null;
      return;
    }
    if (lastScrolledHighlightRef.current === targetId || !editorHostRef.current) return;
    const escapedId =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(targetId)
        : targetId.replace(/["\\]/g, "\\$&");
    const selector = `[data-outline-item][data-node-id="${escapedId}"]`;
    let el = editorHostRef.current.querySelector(selector);
    if (!(el instanceof HTMLElement) && lastRevealAttemptRef.current !== targetId) {
      lastRevealAttemptRef.current = targetId;
      const view = viewRef.current;
      if (view && !latestRef.current.readOnly) {
        revealCollapsedAncestors(view, targetId);
        el = editorHostRef.current.querySelector(selector);
      }
    }
    if (el instanceof HTMLElement) {
      lastScrolledHighlightRef.current = targetId;
      el.scrollIntoView({ block: "center", behavior: "smooth" });
    }
  }, [editorHostRef, latestRef, revealCollapsedAncestors, viewRef]);

  useEffect(() => {
    syncHighlightScroll();
  }, [highlightedNodeId, nodes, syncHighlightScroll]);

    return {
      ...nodeActions, metaSlotEntries, syncMetaSlotsState, syncHighlightScroll,
      debouncedSync, scheduleFlush, flushChanges, flushPendingSnapshot,
      requestFocusRootChange, resetSyncScope,
    };
}
