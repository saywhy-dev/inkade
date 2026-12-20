import type { DocumentId } from "@inkade/core";
import type {
  ActiveEditorRebaseBridge,
  ActiveEditorRebaseEvent,
  ProtocolMismatchReport,
  SyncEngine,
  SyncEngineState,
} from "@inkade/sync-engine";
import { useCallback, useSyncExternalStore } from "react";

export interface ActiveEditorRebaseResult {
  readonly applied: boolean;
  readonly currentSha256?: string | undefined;
}

export type ActiveEditorRebaseHandler = (
  event: ActiveEditorRebaseEvent,
) => Promise<ActiveEditorRebaseResult> | ActiveEditorRebaseResult;

export interface ActiveEditorRebaseRegistry {
  readonly bridge: ActiveEditorRebaseBridge;
  register(documentId: DocumentId, handler: ActiveEditorRebaseHandler): () => void;
}

/**
 * Creates a registry wiring mounted document editors to `SyncEngine`'s `ActiveEditorRebaseBridge`
 * so auto-merged content can rebase non-destructively without losing active keystrokes.
 */
export function createActiveEditorRebaseRegistry(): ActiveEditorRebaseRegistry {
  const handlersByDoc = new Map<DocumentId, Set<ActiveEditorRebaseHandler>>();

  const bridge: ActiveEditorRebaseBridge = {
    async applyNonDestructiveRebase(
      event: ActiveEditorRebaseEvent,
    ): Promise<ActiveEditorRebaseResult> {
      const registered = handlersByDoc.get(event.documentId);
      if (!registered || registered.size === 0) {
        return { applied: false };
      }

      let lastResult: ActiveEditorRebaseResult = { applied: false };
      for (const handler of [...registered]) {
        const res = await handler(event);
        if (res.applied) {
          lastResult = res;
        } else if (!lastResult.applied) {
          lastResult = res;
        }
      }
      return lastResult;
    },
  };

  return {
    bridge,
    register(documentId: DocumentId, handler: ActiveEditorRebaseHandler): () => void {
      let set = handlersByDoc.get(documentId);
      if (!set) {
        set = new Set();
        handlersByDoc.set(documentId, set);
      }
      set.add(handler);
      return () => {
        const current = handlersByDoc.get(documentId);
        if (!current) return;
        current.delete(handler);
        if (current.size === 0) {
          handlersByDoc.delete(documentId);
        }
      };
    },
  };
}

interface EngineSnapshotAdapter {
  subscribe(listener: () => void): () => void;
  getSnapshot(): SyncEngineState;
}

const ENGINE_ADAPTER_CACHE = new WeakMap<SyncEngine, EngineSnapshotAdapter>();

function areProtocolMismatchReportsEqual(
  a: ProtocolMismatchReport | null | undefined,
  b: ProtocolMismatchReport | null | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.blocked === b.blocked &&
    a.expectedProtocolVersion === b.expectedProtocolVersion &&
    a.expectedWorkspaceSchemaVersion === b.expectedWorkspaceSchemaVersion &&
    a.actualWorkspaceSchemaVersion === b.actualWorkspaceSchemaVersion &&
    a.primaryReason === b.primaryReason &&
    a.totalIncompatibleMutations === b.totalIncompatibleMutations &&
    a.totalIncompatibleConflicts === b.totalIncompatibleConflicts &&
    a.totalUncommittedDrafts === b.totalUncommittedDrafts &&
    a.totalPendingBlobs === b.totalPendingBlobs &&
    a.needsDisposableReplicaReset === b.needsDisposableReplicaReset &&
    a.namespaces.length === b.namespaces.length
  );
}

function areSyncIdentityEqual(a: SyncEngineState, b: SyncEngineState): boolean {
  return (
    a.phase === b.phase &&
    a.online === b.online &&
    a.isLeader === b.isLeader &&
    a.namespace === b.namespace &&
    a.clientId === b.clientId &&
    a.serverInstanceId === b.serverInstanceId &&
    a.syncEpoch === b.syncEpoch &&
    a.lastSeq === b.lastSeq &&
    a.bootstrapComplete === b.bootstrapComplete
  );
}

function areSyncCountsEqual(a: SyncEngineState, b: SyncEngineState): boolean {
  return (
    a.pendingCount === b.pendingCount &&
    a.inFlightCount === b.inFlightCount &&
    a.conflictCount === b.conflictCount &&
    a.deadLetterCount === b.deadLetterCount &&
    a.pendingBlobCount === b.pendingBlobCount &&
    a.mergeReviewCount === b.mergeReviewCount &&
    a.droppedLegacyMutationsCount === b.droppedLegacyMutationsCount &&
    a.lastSyncAt === b.lastSyncAt &&
    a.lastError === b.lastError &&
    a.quotaDegradedLevel === b.quotaDegradedLevel
  );
}

function areSyncStatesEqual(a: SyncEngineState, b: SyncEngineState): boolean {
  return (
    areSyncIdentityEqual(a, b) &&
    areSyncCountsEqual(a, b) &&
    Boolean(a.protocolMismatchBlocked) === Boolean(b.protocolMismatchBlocked) &&
    (a.blockedReason ?? null) === (b.blockedReason ?? null) &&
    areProtocolMismatchReportsEqual(a.protocolMismatch, b.protocolMismatch)
  );
}

function getEngineSnapshotAdapter(engine: SyncEngine): EngineSnapshotAdapter {
  const existing = ENGINE_ADAPTER_CACHE.get(engine);
  if (existing) return existing;

  let current = engine.getState();
  const listeners = new Set<() => void>();
  let engineUnsub: (() => void) | null = null;

  const adapter: EngineSnapshotAdapter = {
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (engineUnsub === null) {
        const latest = engine.getState();
        if (!areSyncStatesEqual(current, latest)) {
          current = latest;
          queueMicrotask(() => {
            for (const fn of [...listeners]) fn();
          });
        }
        engineUnsub = engine.subscribe((next) => {
          if (areSyncStatesEqual(current, next)) return;
          current = next;
          for (const fn of [...listeners]) fn();
        });
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && engineUnsub !== null) {
          engineUnsub();
          engineUnsub = null;
        }
      };
    },
    getSnapshot(): SyncEngineState {
      if (engineUnsub === null) {
        const latest = engine.getState();
        if (!areSyncStatesEqual(current, latest)) current = latest;
      }
      return current;
    },
  };

  ENGINE_ADAPTER_CACHE.set(engine, adapter);
  return adapter;
}

const NOOP_SUBSCRIBE = (_listener: () => void): (() => void) => () => {
  // No active SyncEngine instance.
};

export function useEngineStateSubscription(engine: SyncEngine | null): SyncEngineState | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!engine) return NOOP_SUBSCRIBE(onStoreChange);
      return getEngineSnapshotAdapter(engine).subscribe(onStoreChange);
    },
    [engine],
  );

  const getSnapshot = useCallback((): SyncEngineState | null => {
    if (!engine) return null;
    return getEngineSnapshotAdapter(engine).getSnapshot();
  }, [engine]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

/**
 * Subscribes to a selected slice of `SyncEngineState`, re-rendering only when
 * `Object.is` changes for the selected value.
 */
export function useEngineStateSelector<T>(
  engine: SyncEngine | null,
  selector: (state: SyncEngineState | null) => T,
): T {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!engine) return NOOP_SUBSCRIBE(onStoreChange);
      return getEngineSnapshotAdapter(engine).subscribe(onStoreChange);
    },
    [engine],
  );

  const getSnapshot = useCallback((): T => {
    if (!engine) return selector(null);
    return selector(getEngineSnapshotAdapter(engine).getSnapshot());
  }, [engine, selector]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function didSyncProgressChange(
  prev: SyncEngineState | null,
  next: SyncEngineState,
): boolean {
  if (!prev) return true;
  if (
    prev.lastSeq !== next.lastSeq ||
    prev.lastSyncAt !== next.lastSyncAt ||
    prev.bootstrapComplete !== next.bootstrapComplete ||
    prev.pendingCount !== next.pendingCount ||
    prev.inFlightCount !== next.inFlightCount ||
    prev.conflictCount !== next.conflictCount ||
    prev.blockedCount !== next.blockedCount ||
    prev.mergeReviewCount !== next.mergeReviewCount ||
    prev.deadLetterCount !== next.deadLetterCount
  ) {
    return true;
  }
  if (prev.protocolMismatchBlocked !== next.protocolMismatchBlocked) {
    return !next.protocolMismatchBlocked;
  }
  if (prev.phase !== next.phase) {
    return (
      next.phase === "idle" ||
      prev.phase === "bootstrapping" ||
      prev.phase === "syncing" ||
      next.phase === "revoked"
    );
  }
  return false;
}
