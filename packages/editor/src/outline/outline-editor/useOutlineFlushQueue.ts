import {
  asOutlineNodeId,
  type BatchOutlineNodesResult,
  type OutlineBatchOperation,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import type React from "react";
import { useCallback, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";
import { prosemirrorToOutlineBatchOps } from "../outline-diff-ops.ts";
import { mergeBatchResultWithExternalNodes } from "./outline-reconcile-helpers.ts";
import { applyTempIdMapToDoc, applyTempIdMapToState } from "./pm-helpers.ts";
import type { OutlineLatestState } from "./types.ts";

const OUTLINE_SYNC_DEBOUNCE_OPTIONS = { maxWait: 2000 } as const;

export type FlightSyncState =
  | { readonly status: "idle"; readonly dirty: boolean }
  | {
      readonly status: "in_flight";
      readonly promise: Promise<BatchOutlineNodesResult | null>;
      readonly ops: readonly OutlineBatchOperation[];
      readonly dirtyWhileInFlight: boolean;
    };

export const IDLE_FLIGHT_SYNC_STATE: FlightSyncState = { status: "idle", dirty: false };

function readFlightState(ref: React.RefObject<FlightSyncState>): FlightSyncState {
  return ref.current;
}

type OutlineMutationHandlers = Pick<
  OutlineLatestState,
  | "documentId"
  | "onBatchMutate"
  | "onCreateNode"
  | "onUpdateNode"
  | "onMoveNode"
  | "onDeleteNode"
>;

export function dispatchOutlineOpsWithHandlers(
  ops: readonly OutlineBatchOperation[],
  handlers: OutlineMutationHandlers,
): void {
  if (ops.length === 0) return;
  if (handlers.onBatchMutate) {
    void Promise.resolve(handlers.onBatchMutate(ops)).catch((err) => {
      console.error("[outline-sync] batch mutate dispatch failed:", err);
    });
    return;
  }
  for (const op of ops) {
    if (op.op === "create") {
      handlers.onCreateNode?.({
        documentId: handlers.documentId,
        parentNodeId: op.parentNodeId ? asOutlineNodeId(op.parentNodeId) : null,
        orderKey: op.orderKey,
        contentMarkdown: op.contentMarkdown,
        noteMarkdown: op.noteMarkdown,
        checked: op.checked ?? null,
        collapsed: op.collapsed ?? false,
        authorType: op.authorType ?? "human",
        sourceBindingId: op.sourceBindingId,
        mirrorOfNodeId:
          op.mirrorOfNodeId == null ? op.mirrorOfNodeId : asOutlineNodeId(op.mirrorOfNodeId),
      });
    } else if (op.op === "update") {
      handlers.onUpdateNode?.(op.nodeId, {
        contentMarkdown: op.contentMarkdown,
        noteMarkdown: op.noteMarkdown,
        checked: op.checked,
        collapsed: op.collapsed,
        mirrorOfNodeId:
          op.mirrorOfNodeId == null ? op.mirrorOfNodeId : asOutlineNodeId(op.mirrorOfNodeId),
      });
    } else if (op.op === "move") {
      handlers.onMoveNode?.(op.nodeId, {
        parentNodeId: op.parentNodeId === null ? null : asOutlineNodeId(op.parentNodeId),
        orderKey: op.orderKey,
      });
    } else if (op.op === "delete") {
      handlers.onDeleteNode?.(op.nodeId);
    }
  }
}

export interface UseOutlineFlushQueueOptions {
  readonly viewRef: React.RefObject<EditorView | null>;
  readonly lastSyncedNodesRef: React.RefObject<readonly OutlineNode[]>;
  readonly flightSyncRef: React.RefObject<FlightSyncState>;
  readonly isApplyingExternalRef: React.RefObject<boolean>;
  readonly latestRef: React.RefObject<OutlineLatestState>;
  readonly scopeEpochRef: React.RefObject<number>;
  readonly docScopeRootRef: React.RefObject<OutlineNodeId | null>;
  readonly sseUpdateSeqRef: React.RefObject<number>;
  readonly tempToServerIdRef: React.RefObject<Map<string, string>>;
  readonly syncMetaSlotsState: () => void;
  readonly syncDebounceMs?: number | undefined;
}

export function useOutlineFlushQueue({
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
  syncDebounceMs = 280,
}: UseOutlineFlushQueueOptions) {
  const lastTeardownFlushedDocRef = useRef<PMNode | null>(null);

  const markDirty = useCallback((): void => {
    const cur = flightSyncRef.current;
    flightSyncRef.current =
      cur.status === "in_flight"
        ? { ...cur, dirtyWhileInFlight: true }
        : { status: "idle", dirty: true };
  }, [flightSyncRef]);

  const flushChanges = useCallback(async (): Promise<BatchOutlineNodesResult | null> => {
    const view = viewRef.current;
    if (!view || latestRef.current.readOnly) return null;

    const entryEpoch = scopeEpochRef.current;
    const currentFlight = flightSyncRef.current;
    if (currentFlight.status === "in_flight") {
      flightSyncRef.current = { ...currentFlight, dirtyWhileInFlight: true };
      const settled = await currentFlight.promise;
      const afterFlight = readFlightState(flightSyncRef);
      if (
        afterFlight.status === "idle" &&
        afterFlight.dirty &&
        viewRef.current === view &&
        scopeEpochRef.current === entryEpoch
      ) {
        return flushChanges();
      }
      return settled;
    }

    const capturedEpoch = scopeEpochRef.current;
    const flushFocusRootId = docScopeRootRef.current;
    const ops = prosemirrorToOutlineBatchOps(
      lastSyncedNodesRef.current,
      view.state.doc,
      flushFocusRootId,
    );
    if (ops.length === 0) {
      flightSyncRef.current = IDLE_FLIGHT_SYNC_STATE;
      return null;
    }

    if (!latestRef.current.onBatchMutate) {
      flightSyncRef.current = IDLE_FLIGHT_SYNC_STATE;
      dispatchOutlineOpsWithHandlers(ops, latestRef.current);
      return null;
    }

    const startNodes = lastSyncedNodesRef.current;
    const startSseSeq = sseUpdateSeqRef.current;
    let shouldFollowUpFlush = false;

    const runBatch = async (): Promise<BatchOutlineNodesResult | null> => {
      try {
        const result = await latestRef.current.onBatchMutate!(ops);
        if (!result || viewRef.current !== view || scopeEpochRef.current !== capturedEpoch) {
          return result ?? null;
        }

        for (const [tempId, realId] of Object.entries(result.tempIdMap)) {
          tempToServerIdRef.current.set(tempId, realId);
        }

        lastSyncedNodesRef.current =
          sseUpdateSeqRef.current === startSseSeq
            ? result.nodes
            : mergeBatchResultWithExternalNodes(
                lastSyncedNodesRef.current,
                startNodes,
                result,
              );

        const reconcileTr = applyTempIdMapToState(view.state, result.tempIdMap);
        if (reconcileTr) {
          isApplyingExternalRef.current = true;
          try {
            view.dispatch(reconcileTr);
          } finally {
            isApplyingExternalRef.current = false;
          }
          syncMetaSlotsState();
        }
        return result;
      } finally {
        const ending = flightSyncRef.current;
        shouldFollowUpFlush =
          ending.status === "in_flight" &&
          ending.dirtyWhileInFlight &&
          viewRef.current === view &&
          scopeEpochRef.current === capturedEpoch;
        flightSyncRef.current = { status: "idle", dirty: shouldFollowUpFlush };
        if (shouldFollowUpFlush) {
          void flushChanges();
        }
      }
    };

    const promise = runBatch();
    flightSyncRef.current = {
      status: "in_flight",
      promise,
      ops,
      dirtyWhileInFlight: false,
    };
    return promise;
  }, [
    docScopeRootRef,
    flightSyncRef,
    isApplyingExternalRef,
    lastSyncedNodesRef,
    latestRef,
    scopeEpochRef,
    sseUpdateSeqRef,
    syncMetaSlotsState,
    tempToServerIdRef,
    viewRef,
  ]);

  const triggerFlushChanges = useCallback(() => {
    void flushChanges();
  }, [flushChanges]);

  const debouncedSync = useDebounceCallback(
    triggerFlushChanges,
    syncDebounceMs,
    syncDebounceMs > 0 ? OUTLINE_SYNC_DEBOUNCE_OPTIONS : undefined,
  );

  const flushPendingSnapshot = useCallback(
    (
      view: EditorView | null,
      handlers: (OutlineMutationHandlers & { readonly readOnly: boolean }) | null,
    ): void => {
      debouncedSync.cancel();
      if (!view || !handlers || handlers.readOnly) return;
      const finalDoc = view.state.doc;
      if (lastTeardownFlushedDocRef.current === finalDoc) return;
      lastTeardownFlushedDocRef.current = finalDoc;

      const scopeRoot = docScopeRootRef.current;
      const prevSynced = lastSyncedNodesRef.current;
      const currentFlight = flightSyncRef.current;

      if (currentFlight.status === "in_flight") {
        flightSyncRef.current = { ...currentFlight, dirtyWhileInFlight: false };
        void currentFlight.promise
          .then((settled) => {
            const baseNodes = settled ? settled.nodes : prevSynced;
            const mappedDoc = settled ? applyTempIdMapToDoc(finalDoc, settled.tempIdMap) : finalDoc;
            const remainingOps = prosemirrorToOutlineBatchOps(baseNodes, mappedDoc, scopeRoot);
            dispatchOutlineOpsWithHandlers(remainingOps, handlers);
          })
          .catch((err) => {
            console.error("[outline-sync] teardown continuation fallback after flight rejection:", err);
            const fallbackOps = prosemirrorToOutlineBatchOps(prevSynced, finalDoc, scopeRoot);
            dispatchOutlineOpsWithHandlers(fallbackOps, handlers);
          });
        return;
      }

      flightSyncRef.current = IDLE_FLIGHT_SYNC_STATE;
      const ops = prosemirrorToOutlineBatchOps(prevSynced, finalDoc, scopeRoot);
      dispatchOutlineOpsWithHandlers(ops, handlers);
    },
    [debouncedSync, docScopeRootRef, flightSyncRef, lastSyncedNodesRef],
  );

  const scheduleFlush = useCallback(
    (immediate = false) => {
      debouncedSync.cancel();
      markDirty();
      if (immediate) {
        void flushChanges();
        return;
      }
      debouncedSync();
    },
    [debouncedSync, flushChanges, markDirty],
  );

  const resetFlushQueue = useCallback(() => {
    debouncedSync.cancel();
    lastTeardownFlushedDocRef.current = null;
    flightSyncRef.current = IDLE_FLIGHT_SYNC_STATE;
  }, [debouncedSync, flightSyncRef]);

  return {
    debouncedSync,
    markDirty,
    flushChanges,
    flushPendingSnapshot,
    scheduleFlush,
    resetFlushQueue,
  };
}
