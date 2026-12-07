import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type { DocumentId } from "@inkade/core";
import type {
  ActiveEditorRebaseBridge,
  ActiveEditorRebaseEvent,
  AutoMergeReviewRecord,
  DeadLetterRecord,
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxMutationRecord,
  SyncDiagnosticEntry,
  SyncEngine,
  SyncEngineState,
} from "@inkade/sync-engine";
import type React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { inkadeQueryKeys } from "../query-keys.ts";
import { hydrateQueryClientFromReplica } from "./sync-query-bridge.ts";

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
    async applyNonDestructiveRebase(event: ActiveEditorRebaseEvent): Promise<ActiveEditorRebaseResult> {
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

export interface SyncEngineContextValue {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly outboxStore: LocalOutboxStore | null;
  readonly rebaseRegistry: ActiveEditorRebaseRegistry;
  readonly syncState: SyncEngineState | null;
}

const SyncEngineContext = createContext<SyncEngineContextValue | null>(null);

interface EngineSnapshotAdapter {
  subscribe(listener: () => void): () => void;
  getSnapshot(): SyncEngineState;
}

const ENGINE_ADAPTER_CACHE = new WeakMap<SyncEngine, EngineSnapshotAdapter>();

function areSyncStatesEqual(a: SyncEngineState, b: SyncEngineState): boolean {
  return (
    a.phase === b.phase &&
    a.online === b.online &&
    a.isLeader === b.isLeader &&
    a.namespace === b.namespace &&
    a.clientId === b.clientId &&
    a.serverInstanceId === b.serverInstanceId &&
    a.syncEpoch === b.syncEpoch &&
    a.lastSeq === b.lastSeq &&
    a.bootstrapComplete === b.bootstrapComplete &&
    a.pendingCount === b.pendingCount &&
    a.inFlightCount === b.inFlightCount &&
    a.conflictCount === b.conflictCount &&
    a.deadLetterCount === b.deadLetterCount &&
    a.pendingBlobCount === b.pendingBlobCount &&
    a.mergeReviewCount === b.mergeReviewCount &&
    a.lastSyncAt === b.lastSyncAt &&
    a.lastError === b.lastError &&
    a.quotaDegradedLevel === b.quotaDegradedLevel
  );
}

function getEngineSnapshotAdapter(engine: SyncEngine): EngineSnapshotAdapter {
  const existing = ENGINE_ADAPTER_CACHE.get(engine);
  if (existing) {
    return existing;
  }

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
            for (const fn of [...listeners]) {
              fn();
            }
          });
        }
        engineUnsub = engine.subscribe((next) => {
          if (areSyncStatesEqual(current, next)) {
            return;
          }
          current = next;
          for (const fn of [...listeners]) {
            fn();
          }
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
        if (!areSyncStatesEqual(current, latest)) {
          current = latest;
        }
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

function useEngineStateSubscription(engine: SyncEngine | null): SyncEngineState | null {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!engine) {
        return NOOP_SUBSCRIBE(onStoreChange);
      }
      return getEngineSnapshotAdapter(engine).subscribe(onStoreChange);
    },
    [engine],
  );

  const getSnapshot = useCallback((): SyncEngineState | null => {
    if (!engine) {
      return null;
    }
    return getEngineSnapshotAdapter(engine).getSnapshot();
  }, [engine]);

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

function didSyncProgressChange(prev: SyncEngineState | null, next: SyncEngineState): boolean {
  if (!prev) return true;
  if (
    prev.lastSeq !== next.lastSeq ||
    prev.lastSyncAt !== next.lastSyncAt ||
    prev.bootstrapComplete !== next.bootstrapComplete ||
    prev.pendingCount !== next.pendingCount ||
    prev.inFlightCount !== next.inFlightCount ||
    prev.conflictCount !== next.conflictCount ||
    prev.mergeReviewCount !== next.mergeReviewCount ||
    prev.deadLetterCount !== next.deadLetterCount
  ) {
    return true;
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

export interface SyncEngineProviderProps {
  readonly engine: SyncEngine | null;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly outboxStore?: LocalOutboxStore | null | undefined;
  readonly rebaseRegistry?: ActiveEditorRebaseRegistry | undefined;
  readonly queryClient?: QueryClient | undefined;
  readonly children: React.ReactNode;
}

/**
 * Provides reactive `SyncEngine` state, `LocalReplicaStore` / `LocalOutboxStore` bindings,
 * active editor non-destructive rebase registration, and automatic TanStack `QueryClient`
 * hydration when sync cycles progress.
 */
export function SyncEngineProvider({
  engine,
  replicaStore = null,
  outboxStore = null,
  rebaseRegistry,
  queryClient,
  children,
}: SyncEngineProviderProps): React.ReactElement {
  const contextQueryClient = useContext(QueryClientContext);
  const resolvedQueryClient = queryClient ?? contextQueryClient;
  const [fallbackRegistry] = useState<ActiveEditorRebaseRegistry>(() =>
    createActiveEditorRebaseRegistry(),
  );
  const resolvedRegistry = rebaseRegistry ?? fallbackRegistry;
  const syncState = useEngineStateSubscription(engine);

  useEffect(() => {
    if (!replicaStore || !resolvedQueryClient) {
      return;
    }

    let disposed = false;
    let inFlight = false;
    let rerunPending = false;
    let pendingOnline = engine ? engine.getState().online : true;
    let prevState: SyncEngineState | null = engine ? engine.getState() : null;

    const triggerHydration = (online: boolean): void => {
      pendingOnline = online;
      if (inFlight) {
        rerunPending = true;
        return;
      }
      inFlight = true;
      void (async () => {
        try {
          do {
            rerunPending = false;
            const onlineFlag = pendingOnline;
            await hydrateQueryClientFromReplica(resolvedQueryClient, replicaStore, {
              online: onlineFlag,
            });
          } while (rerunPending && !disposed);
        } catch {
          /* Best-effort cache hydration; SyncEngine diagnostics capture storage failures. */
        } finally {
          inFlight = false;
        }
      })();
    };

    if (!engine || !pendingOnline) {
      triggerHydration(pendingOnline);
    }

    if (!engine) {
      return () => {
        disposed = true;
      };
    }

    const unsubscribe = engine.subscribe((nextState) => {
      if (disposed) return;
      const previous = prevState;
      prevState = nextState;

      if (nextState.phase === "revoked" && previous?.phase !== "revoked") {
        resolvedQueryClient.removeQueries({
          predicate: (query) => {
            const key = query.queryKey;
            return !(
              Array.isArray(key) &&
              key[0] === inkadeQueryKeys.all[0] &&
              (key[1] === "bootstrap" || key[1] === "whoami")
            );
          },
        });
        void resolvedQueryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
        return;
      }

      if (didSyncProgressChange(previous, nextState)) {
        triggerHydration(nextState.online);
      }
    });

    return () => {
      disposed = true;
      unsubscribe();
    };
  }, [engine, replicaStore, resolvedQueryClient]);

  const contextValue = useMemo<SyncEngineContextValue>(
    () => ({
      engine,
      replicaStore,
      outboxStore,
      rebaseRegistry: resolvedRegistry,
      syncState,
    }),
    [engine, outboxStore, replicaStore, resolvedRegistry, syncState],
  );

  return (
    <SyncEngineContext.Provider value={contextValue}>
      {children}
    </SyncEngineContext.Provider>
  );
}

/**
 * Returns the current `SyncEngineContextValue`, or `null` when mounted outside `<SyncEngineProvider>`.
 */
export function useOptionalSyncEngine(): SyncEngineContextValue | null {
  return useContext(SyncEngineContext);
}

/**
 * Returns the active `SyncEngine` instance or throws a descriptive error if missing.
 */
export function useSyncEngine(): SyncEngine {
  const ctx = useContext(SyncEngineContext);
  if (!ctx || !ctx.engine) {
    throw new Error("useSyncEngine must be used inside <SyncEngineProvider> with an active SyncEngine");
  }
  return ctx.engine;
}

/**
 * Subscribes reactively via `useSyncExternalStore` to `SyncEngineState`, re-rendering only on state transitions.
 */
export function useSyncEngineState(): SyncEngineState | null {
  const ctx = useContext(SyncEngineContext);
  return useEngineStateSubscription(ctx?.engine ?? null);
}

/**
 * Registers an active document editor's non-destructive rebase handler in `SyncEngineProvider`
 * using a stable ref wrapper so editor re-renders never churn registration.
 */
export function useRegisterActiveEditorRebase(
  documentId: DocumentId | undefined,
  handler: ActiveEditorRebaseHandler | null,
): void {
  const ctx = useContext(SyncEngineContext);
  const registry = ctx?.rebaseRegistry ?? null;
  const handlerRef = useRef<ActiveEditorRebaseHandler | null>(handler);
  const hasHandler = handler !== null;

  useEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    if (!registry || !documentId || !hasHandler) {
      return;
    }
    return registry.register(documentId, (event) => {
      const currentHandler = handlerRef.current;
      if (!currentHandler) {
        return { applied: false };
      }
      return currentHandler(event);
    });
  }, [documentId, hasHandler, registry]);
}

export interface OutboxListHookState {
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<void>;
}

function useReactiveOutboxList<T>(
  outboxStore: LocalOutboxStore | null,
  loader: (store: LocalOutboxStore) => Promise<readonly T[]>,
  triggerKey: string,
): {
  readonly items: readonly T[];
  readonly isLoading: boolean;
  readonly error: Error | null;
  readonly refresh: () => Promise<void>;
} {
  const [items, setItems] = useState<readonly T[]>([]);
  const [isLoading, setIsLoading] = useState<boolean>(false);
  const [error, setError] = useState<Error | null>(null);
  const loaderRef = useRef(loader);
  const mountedRef = useRef(true);
  const requestIdRef = useRef(0);

  useEffect(() => {
    loaderRef.current = loader;
  }, [loader]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async (): Promise<void> => {
    const reqId = requestIdRef.current + 1;
    requestIdRef.current = reqId;
    if (!outboxStore) {
      if (mountedRef.current) {
        setItems([]);
        setIsLoading(false);
        setError(null);
      }
      return;
    }

    if (mountedRef.current) {
      setIsLoading(true);
    }
    try {
      const next = await loaderRef.current(outboxStore);
      if (!mountedRef.current || requestIdRef.current !== reqId) return;
      setItems(next);
      setError(null);
    } catch (err) {
      if (!mountedRef.current || requestIdRef.current !== reqId) return;
      setError(err instanceof Error ? err : new Error(String(err)));
    } finally {
      if (mountedRef.current && requestIdRef.current === reqId) {
        setIsLoading(false);
      }
    }
  }, [outboxStore]);

  useEffect(() => {
    void refresh().catch(() => {
      /* Error state is captured in hook state by refresh(). */
    });
  }, [refresh, triggerKey]);

  return { items, isLoading, error, refresh };
}

export interface UseSyncConflictsResult extends OutboxListHookState {
  readonly conflicts: readonly OutboxMutationRecord[];
}

/**
 * Reactively loads `status === "conflict"` outbox mutations whenever `conflictCount` or `lastSyncAt` changes.
 */
export function useSyncConflicts(): UseSyncConflictsResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${syncState?.conflictCount ?? 0}:${syncState?.lastSyncAt ?? ""}`;

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    (store) => store.listMutations({ status: "conflict" }),
    triggerKey,
  );

  return {
    conflicts: items,
    isLoading,
    error,
    refresh,
  };
}

export interface UseSyncMergeReviewsResult extends OutboxListHookState {
  readonly mergeReviews: readonly AutoMergeReviewRecord[];
}

/**
 * Reactively loads undismissed `AutoMergeReviewRecord[]` from `outboxStore` (optionally scoped to `documentId`).
 */
export function useSyncMergeReviews(documentId?: DocumentId): UseSyncMergeReviewsResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${documentId ?? ""}:${syncState?.mergeReviewCount ?? 0}:${syncState?.lastSyncAt ?? ""}`;

  const loader = useCallback(
    async (store: LocalOutboxStore): Promise<readonly AutoMergeReviewRecord[]> => {
      const reviews = await store.listMergeReviews();
      return reviews.filter(
        (review) => !review.dismissed && (documentId === undefined || review.documentId === documentId),
      );
    },
    [documentId],
  );

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    loader,
    triggerKey,
  );

  return {
    mergeReviews: items,
    isLoading,
    error,
    refresh,
  };
}

export interface UseSyncDeadLettersResult extends OutboxListHookState {
  readonly deadLetters: readonly DeadLetterRecord[];
}

/**
 * Reactively loads `DeadLetterRecord[]` from `outboxStore` whenever `deadLetterCount` changes.
 */
export function useSyncDeadLetters(): UseSyncDeadLettersResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = String(syncState?.deadLetterCount ?? 0);

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    (store) => store.listDeadLetters(),
    triggerKey,
  );

  return {
    deadLetters: items,
    isLoading,
    error,
    refresh,
  };
}

export interface UseSyncDiagnosticsResult extends OutboxListHookState {
  readonly diagnostics: readonly SyncDiagnosticEntry[];
}

const MAX_REACTIVE_DIAGNOSTICS = 50;

/**
 * Reactively loads the most recent 50 `SyncDiagnosticEntry[]` from `outboxStore` with manual `refresh()`.
 */
export function useSyncDiagnostics(): UseSyncDiagnosticsResult {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);
  const outboxStore = ctx?.outboxStore ?? null;
  const triggerKey = `${syncState?.phase ?? ""}:${syncState?.lastSyncAt ?? ""}:${syncState?.lastError ?? ""}`;

  const { items, isLoading, error, refresh } = useReactiveOutboxList(
    outboxStore,
    async (store) => {
      const entries = await store.listDiagnostics();
      return entries.slice(-MAX_REACTIVE_DIAGNOSTICS);
    },
    triggerKey,
  );

  return {
    diagnostics: items,
    isLoading,
    error,
    refresh,
  };
}
