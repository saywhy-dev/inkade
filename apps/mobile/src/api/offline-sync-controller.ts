import {
  SingleTabLeaderElector,
  SyncEngine,
  type ActiveEditorRebaseBridge,
  type DeadLetterRecord,
  type OutboxMutationRecord,
  type SyncAuthAction,
  type SyncEngineState,
  type SyncTransport,
} from "@inkade/sync-engine";
import type { MobileAuthMode } from "../storage/credentials.ts";
import type { MobileSharedSyncStores } from "../storage/sync-sqlite-store.ts";
import type { ConnectionState } from "../store/app-store.ts";

export interface ActiveMobileSyncSession {
  readonly connectionKey: string;
  readonly namespace: string;
  readonly engine: SyncEngine;
  readonly stores: MobileSharedSyncStores;
}

export interface OfflineSyncControllerDeps {
  readonly getStores: () => Promise<MobileSharedSyncStores> | MobileSharedSyncStores;
  readonly getConnection: () => ConnectionState;
  readonly getIsOnline?: (() => boolean) | undefined;
  readonly createTransport: (
    baseUrl: string,
    authMode: MobileAuthMode,
    token?: string | null,
  ) => SyncTransport;
  readonly editorRebaseBridge?: ActiveEditorRebaseBridge | undefined;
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
  getActiveSession(): ActiveMobileSyncSession | null;
  ensureActiveSession(): Promise<ActiveMobileSyncSession | null>;
  subscribeSession(listener: () => void): () => void;
  setOnline(online: boolean): void;
  disposeSession(): Promise<void>;
}

/**
 * Computes a stable identity key for a connected mobile session so the single shared
 * `SyncEngine` is reused across flushes/hooks and cleanly replaced on server/account switch.
 */
export function getMobileConnectionSessionKey(connection: ConnectionState): string | null {
  if (connection.status !== "connected") {
    return null;
  }
  const { baseUrl, authMode, token, whoami } = connection;
  const principalId =
    whoami.principalKind === "user"
      ? `user:${whoami.userId ?? ""}`
      : `token:${whoami.tokenId ?? ""}`;
  return [
    baseUrl,
    authMode,
    token ?? "",
    whoami.serverInstanceId ?? "",
    whoami.workspaceId,
    principalId,
  ].join("\0");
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
 *
 * Owns exactly ONE long-lived `SyncEngine` instance per active connection key so native React SDK
 * hooks (`SyncEngineProvider`), background queue flushes, and dead-letter actions never spawn
 * competing `SyncEngine` writers on the same SQLite database.
 */
export function createOfflineSyncController(
  deps: OfflineSyncControllerDeps,
): OfflineSyncController {
  let activeFlushPromise: Promise<void> | null = null;
  let activeSession: ActiveMobileSyncSession | null = null;
  let activeEngineUnsub: (() => void) | null = null;
  let pendingSession: {
    readonly connectionKey: string;
    readonly promise: Promise<ActiveMobileSyncSession | null>;
  } | null = null;
  let sessionGeneration = 0;
  const sessionListeners = new Set<() => void>();

  const notifySessionListeners = (): void => {
    for (const listener of [...sessionListeners]) {
      listener();
    }
  };

  const disposeSession = async (): Promise<void> => {
    sessionGeneration += 1;
    pendingSession = null;
    if (activeEngineUnsub) {
      activeEngineUnsub();
      activeEngineUnsub = null;
    }
    const prev = activeSession;
    activeSession = null;
    if (prev !== null) {
      notifySessionListeners();
      try {
        await prev.engine.stop();
      } catch (stopErr) {
        console.warn("[mobile-sync] failed to stop sync engine cleanly", stopErr);
      }
    }
  };

  const ensureActiveSessionInternal = async (
    preloadedStores?: MobileSharedSyncStores,
  ): Promise<ActiveMobileSyncSession | null> => {
    const connection = deps.getConnection();
    const key = getMobileConnectionSessionKey(connection);
    if (!key || connection.status !== "connected") {
      if (activeSession || pendingSession) {
        await disposeSession();
      }
      return null;
    }

    if (activeSession && activeSession.connectionKey === key) {
      return activeSession;
    }

    if (pendingSession && pendingSession.connectionKey === key) {
      return pendingSession.promise;
    }

    if (activeSession && activeSession.connectionKey !== key) {
      await disposeSession();
    }

    const gen = ++sessionGeneration;
    const creationPromise = (async (): Promise<ActiveMobileSyncSession | null> => {
      const stores = preloadedStores ?? (await deps.getStores());
      if (gen !== sessionGeneration || getMobileConnectionSessionKey(deps.getConnection()) !== key) {
        return null;
      }

      const online = deps.getIsOnline ? deps.getIsOnline() : true;
      const transport = deps.createTransport(
        connection.baseUrl,
        connection.authMode,
        connection.token,
      );

      const engine = new SyncEngine({
        namespace: stores.namespace,
        replicaStore: stores.replicaStore,
        outboxStore: stores.outboxStore,
        searchIndex: stores.searchIndex,
        transport,
        leaderElector: new SingleTabLeaderElector(),
        initialOnline: online,
        fallbackPullIntervalMs: 0,
        ...(deps.editorRebaseBridge ? { editorRebaseBridge: deps.editorRebaseBridge } : {}),
        ...(deps.requestTimeoutMs !== undefined ? { requestTimeoutMs: deps.requestTimeoutMs } : {}),
        ...(deps.onAuthAction
          ? {
              onAuthAction: async (action) => {
                await deps.onAuthAction?.(action);
              },
            }
          : {}),
      });

      await engine.start();

      if (gen !== sessionGeneration || getMobileConnectionSessionKey(deps.getConnection()) !== key) {
        await engine.stop().catch(() => {
          // Discard superseded engine when connection changed mid-startup.
        });
        return null;
      }

      const nextSession: ActiveMobileSyncSession = {
        connectionKey: key,
        namespace: stores.namespace,
        engine,
        stores,
      };
      activeSession = nextSession;
      activeEngineUnsub = engine.subscribe((state) => {
        if (activeFlushPromise !== null || activeSession !== nextSession) {
          return;
        }
        const syncing = state.phase === "syncing" || state.phase === "bootstrapping";
        const actionablePending = state.pendingCount + state.inFlightCount + state.conflictCount;
        deps.setSyncState(syncing, actionablePending, state.deadLetterCount);
      });
      notifySessionListeners();
      return nextSession;
    })();

    const trackedPromise = creationPromise.finally(() => {
      if (pendingSession?.promise === trackedPromise) {
        pendingSession = null;
      }
    });
    pendingSession = { connectionKey: key, promise: trackedPromise };
    return trackedPromise;
  };

  const flushOfflineQueueNow = async (silent = false): Promise<void> => {
    const connection = deps.getConnection();
    const expectedKey = getMobileConnectionSessionKey(connection);
    if (!expectedKey || connection.status !== "connected") return;
    if (activeFlushPromise) {
      return activeFlushPromise;
    }

    const run = async (): Promise<void> => {
      const stores =
        activeSession && activeSession.connectionKey === expectedKey
          ? activeSession.stores
          : await deps.getStores();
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
        if (activeSession && activeSession.connectionKey === expectedKey) {
          activeSession.engine.setOnline(false);
        }
        return;
      }

      deps.setSyncState(true, initialCounts.pendingCount, initialCounts.deadLetterCount);
      try {
        const session = await ensureActiveSessionInternal(stores);
        if (!session) {
          return;
        }
        if (!session.engine.getState().online) {
          session.engine.setOnline(true);
        }
        await session.engine.syncNow();
        const state = session.engine.getState();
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
      } finally {
        if (getMobileConnectionSessionKey(deps.getConnection()) !== expectedKey) {
          await disposeSession();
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
    getActiveSession: () => activeSession,
    ensureActiveSession: () => ensureActiveSessionInternal(),
    subscribeSession: (listener) => {
      sessionListeners.add(listener);
      return () => {
        sessionListeners.delete(listener);
      };
    },
    setOnline: (online) => {
      if (activeSession) {
        activeSession.engine.setOnline(online);
      }
    },
    disposeSession,
  };
}
