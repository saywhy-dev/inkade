import {
  SingleTabLeaderElector,
  SyncEngine,
  type DeadLetterRecord,
  type OutboxMutationRecord,
  type SyncAuthAction,
  type SyncEngineState,
  type SyncTransport,
} from "@inkade/sync-engine";
import type { MobileAuthMode } from "../storage/credentials.ts";
import type { MobileSharedSyncStores } from "../storage/sync-sqlite-store.ts";
import type { ConnectionState } from "../store/app-store.ts";

export interface OfflineSyncControllerDeps {
  readonly getStores: () => Promise<MobileSharedSyncStores> | MobileSharedSyncStores;
  readonly getConnection: () => ConnectionState;
  readonly getIsOnline?: (() => boolean) | undefined;
  readonly createTransport: (
    baseUrl: string,
    authMode: MobileAuthMode,
    token?: string | null,
  ) => SyncTransport;
  readonly setSyncState: (
    syncing: boolean,
    pendingCount: number,
    deadLetterCount: number,
  ) => void;
  readonly onApplied?: (
    state: SyncEngineState,
    options: { readonly silent: boolean; readonly appliedCount: number },
  ) => Promise<void> | void;
  readonly onConflicts?: (
    conflictCount: number,
    state: SyncEngineState,
  ) => Promise<void> | void;
  readonly onDeadLetters?: (
    newDeadCount: number,
    state: SyncEngineState,
  ) => Promise<void> | void;
  readonly onAuthAction?: (action: SyncAuthAction) => Promise<void> | void;
  readonly onRetryableFailure?: (
    errorMessage: string,
    options: { readonly silent: boolean },
  ) => Promise<void> | void;
  readonly requestTimeoutMs?: number | undefined;
}

export interface OfflineSyncController {
  flushOfflineQueueNow(silent?: boolean): Promise<void>;
  isFlushing(): boolean;
}

export function countOfflineMutationBuckets(
  mutations: readonly OutboxMutationRecord[],
  deadLetters: readonly DeadLetterRecord[],
): { readonly pendingCount: number; readonly deadLetterCount: number } {
  const actionablePending = mutations.filter((m) => m.status !== "blocked_by_dependency").length;
  return {
    pendingCount: actionablePending,
    deadLetterCount: deadLetters.length,
  };
}

/**
 * Creates a single-flight SyncEngine coordinator backed by the shared Dual-Zone SQLite stores
 * (`SqliteOutboxStore` + `SqliteReplicaStore` + `SqliteFtsSearchIndex`) and Native HTTP transport.
 */
export function createOfflineSyncController(
  deps: OfflineSyncControllerDeps,
): OfflineSyncController {
  let activeFlushPromise: Promise<void> | null = null;

  const flushOfflineQueueNow = async (silent = false): Promise<void> => {
    const connection = deps.getConnection();
    if (connection.status !== "connected") return;
    if (activeFlushPromise) {
      return activeFlushPromise;
    }

    const run = async (): Promise<void> => {
      const stores = await deps.getStores();
      const [beforeMutations, beforeDeadLetters, beforeMeta] = await Promise.all([
        stores.outboxStore.listMutations(),
        stores.outboxStore.listDeadLetters(),
        stores.replicaStore.getMeta(),
      ]);
      const initialCounts = countOfflineMutationBuckets(beforeMutations, beforeDeadLetters);
      const beforeConflicts = beforeMutations.filter((m) => m.status === "conflict").length;
      const beforeLastSeq = beforeMeta?.lastSeq ?? 0;

      deps.setSyncState(false, initialCounts.pendingCount, initialCounts.deadLetterCount);

      const online = deps.getIsOnline ? deps.getIsOnline() : true;
      if (!online) {
        return;
      }

      const transport = deps.createTransport(
        connection.baseUrl,
        connection.authMode,
        connection.token,
      );

      let engineError: unknown = null;
      const engine = new SyncEngine({
        namespace: stores.namespace,
        replicaStore: stores.replicaStore,
        outboxStore: stores.outboxStore,
        searchIndex: stores.searchIndex,
        transport,
        leaderElector: new SingleTabLeaderElector(),
        initialOnline: online,
        fallbackPullIntervalMs: 0,
        ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
        ...(deps.onAuthAction
          ? {
              onAuthAction: async (action) => {
                await deps.onAuthAction?.(action);
              },
            }
          : {}),
      });

      deps.setSyncState(true, initialCounts.pendingCount, initialCounts.deadLetterCount);
      try {
        await engine.start();
        await engine.syncNow();
        const state = engine.getState();
        const remainingActive = state.pendingCount + state.inFlightCount + state.conflictCount;
        deps.setSyncState(false, remainingActive, state.deadLetterCount);

        const appliedCount = Math.max(0, initialCounts.pendingCount - remainingActive);
        const progressed = appliedCount > 0 || state.lastSeq > beforeLastSeq;
        if (progressed && state.lastError === null) {
          await deps.onApplied?.(state, {
            silent,
            appliedCount: Math.max(1, appliedCount),
          });
        }
        if (state.conflictCount > beforeConflicts) {
          await deps.onConflicts?.(state.conflictCount, state);
        }
        const newDeadCount = state.deadLetterCount - initialCounts.deadLetterCount;
        if (newDeadCount > 0) {
          await deps.onDeadLetters?.(newDeadCount, state);
        }
        if (state.lastError !== null && !silent) {
          await deps.onRetryableFailure?.(state.lastError, { silent });
        }
      } catch (error) {
        engineError = error;
        throw error;
      } finally {
        try {
          await engine.stop();
        } catch (stopErr) {
          if (!engineError) {
            console.warn("[mobile-sync] failed to stop sync engine cleanly", stopErr);
          }
        }
        const [afterMutations, afterDead] = await Promise.all([
          stores.outboxStore.listMutations().catch(() => []),
          stores.outboxStore.listDeadLetters().catch(() => []),
        ]);
        const counts = countOfflineMutationBuckets(afterMutations, afterDead);
        deps.setSyncState(false, counts.pendingCount, counts.deadLetterCount);
      }
    };

    activeFlushPromise = run().finally(() => {
      activeFlushPromise = null;
    });
    return activeFlushPromise;
  };

  return {
    flushOfflineQueueNow,
    isFlushing: () => activeFlushPromise !== null,
  };
}
