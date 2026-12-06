import type { InkadeClient } from "@inkade/sdk";
import {
  flushOfflineMutationQueue,
  type FlushOfflineQueueResult,
  type OfflineMutationQueueBackend,
  type OfflineQueuedMutation,
} from "@inkade/sdk/offline";
import type { MobileAuthMode } from "../storage/credentials.ts";
import type { ConnectionStatus } from "../store/app-store.ts";

export interface OfflineSyncConnectionSnapshot {
  readonly baseUrl: string | null;
  readonly authMode: MobileAuthMode;
  readonly token: string | null;
  readonly connectionStatus: ConnectionStatus;
}

export interface OfflineSyncControllerDeps {
  readonly backend: OfflineMutationQueueBackend;
  readonly getConnection: () => OfflineSyncConnectionSnapshot;
  readonly createClient: (
    baseUrl: string,
    authMode: MobileAuthMode,
    token?: string | null,
  ) => InkadeClient;
  readonly setSyncState: (
    syncing: boolean,
    pendingCount: number,
    deadLetterCount: number,
  ) => void;
  readonly onApplied?: (
    res: FlushOfflineQueueResult,
    options: { readonly silent: boolean },
  ) => Promise<void> | void;
  readonly onConflicts?: (res: FlushOfflineQueueResult) => Promise<void> | void;
  readonly onDeadLetters?: (
    nonConflictDeadCount: number,
    res: FlushOfflineQueueResult,
  ) => Promise<void> | void;
  readonly onRetryableFailure?: (
    res: FlushOfflineQueueResult,
    options: { readonly silent: boolean },
  ) => Promise<void> | void;
  readonly respectBackoff?: boolean | undefined;
}

export interface OfflineSyncController {
  flushOfflineQueueNow(silent?: boolean): Promise<void>;
  isFlushing(): boolean;
}

export function countOfflineMutationBuckets(
  mutations: readonly OfflineQueuedMutation[],
): { readonly pendingCount: number; readonly deadLetterCount: number } {
  const deadLetterCount = mutations.filter((m) => m.status === "dead_letter").length;
  const evictedCount = mutations.filter((m) => m.status === "evicted").length;
  return {
    pendingCount: mutations.length - deadLetterCount - evictedCount,
    deadLetterCount,
  };
}

/**
 * Creates a pure single-flight offline queue flush coordinator decoupled from React Native / Expo.
 * Concurrent calls share the active flush promise so reconnect and foreground resume never double-replay.
 */
export function createOfflineSyncController(
  deps: OfflineSyncControllerDeps,
): OfflineSyncController {
  let activeFlushPromise: Promise<void> | null = null;

  const flushOfflineQueueNow = async (silent = false): Promise<void> => {
    const { baseUrl, authMode, token, connectionStatus } = deps.getConnection();
    if (!baseUrl || connectionStatus !== "connected") return;
    if (activeFlushPromise) {
      return activeFlushPromise;
    }

    const run = async (): Promise<void> => {
      const all = await deps.backend.listMutations();
      const { pendingCount, deadLetterCount } = countOfflineMutationBuckets(all);
      deps.setSyncState(false, pendingCount, deadLetterCount);
      if (pendingCount === 0) return;

      const client = deps.createClient(baseUrl, authMode, token);
      deps.setSyncState(true, pendingCount, deadLetterCount);
      try {
        const res = await flushOfflineMutationQueue(deps.backend, client, {
          respectBackoff: deps.respectBackoff ?? true,
        });
        deps.setSyncState(false, res.remaining, res.deadLetterCount);

        if (res.applied.length > 0) {
          await deps.onApplied?.(res, { silent });
        }
        if (res.conflicts.length > 0) {
          await deps.onConflicts?.(res);
        }
        const nonConflictDeadCount = res.deadLetters.length - res.conflicts.length;
        if (nonConflictDeadCount > 0) {
          await deps.onDeadLetters?.(nonConflictDeadCount, res);
        }
        if (res.failed.some((f) => f.retryable) && !silent && res.applied.length === 0) {
          await deps.onRetryableFailure?.(res, { silent });
        }
      } finally {
        const after = await deps.backend.listMutations().catch(() => []);
        const counts = countOfflineMutationBuckets(after);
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
