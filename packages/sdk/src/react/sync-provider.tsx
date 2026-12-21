import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type { DocumentId, EntityRef } from "@inkade/core";
import type {
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxEscapeBundle,
  ProtocolMismatchBlockedReason,
  ProtocolMismatchNamespaceReport,
  ProtocolMismatchReport,
  SyncEngine,
  SyncEngineState,
  SyncReplicaDeltaEvent,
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
} from "react";
import { inkadeQueryKeys } from "../query-keys.ts";
import { hydrateQueryClientFromReplica } from "./replica/replica-hydrate.ts";
import { hasPendingOnlineDerivedInvalidations } from "./replica/replica-hydrate-invalidations.ts";
import type { SyncReplicaHydrationDelta } from "./replica/synced-entity-registry.ts";
import {
  createActiveEditorRebaseRegistry,
  didSyncProgressChange,
  useEngineStateSelector,
  useEngineStateSubscription,
  type ActiveEditorRebaseHandler,
  type ActiveEditorRebaseRegistry,
} from "./sync/sync-engine-store.ts";

const RECHECK_PROTOCOL_COMPATIBILITY_NOOP = (): Promise<ProtocolMismatchReport | null> =>
  Promise.resolve(null);
const CONFIRM_DISCARD_PROTOCOL_MISMATCH_NOOP = (): Promise<ProtocolMismatchReport | null> =>
  Promise.resolve(null);
const EXPORT_NAMESPACE_ESCAPE_BUNDLES_NOOP = (): Promise<readonly OutboxEscapeBundle[]> =>
  Promise.resolve([]);

export interface SyncProtocolMismatchController {
  readonly protocolMismatchBlocked: boolean;
  readonly blockedReason: ProtocolMismatchBlockedReason | null;
  readonly protocolMismatch: ProtocolMismatchReport | null;
  readonly inactiveNamespaceDiagnostics: readonly ProtocolMismatchNamespaceReport[];
  readonly recheckProtocolCompatibility: () => Promise<ProtocolMismatchReport | null>;
  readonly confirmDiscardProtocolMismatchAndResetReplica: (input: {
    readonly confirmDiscard: true;
    readonly includeInactiveNamespaces?: boolean | undefined;
  }) => Promise<ProtocolMismatchReport | null>;
  readonly exportAllNamespaceEscapeBundles: () => Promise<readonly OutboxEscapeBundle[]>;
}

export interface SyncRealtimeFreshnessState {
  readonly realtimeConnected: boolean;
  readonly pendingCatchupPull: boolean;
}

export interface SyncRealtimeFreshnessController {
  getSnapshot(): SyncRealtimeFreshnessState;
  subscribe(listener: () => void): () => void;
  setRealtimeConnected(connected: boolean): void;
  setPendingCatchupPull(pending: boolean): void;
  markCatchupPending(): void;
  requestCatchupPull(): void;
  onEngineState(state: SyncEngineState): void;
  onHydrationSettled(): void;
  reset(): void;
}

export type HydrationScheduler = (run: () => void) => (() => void) | void;

export interface SyncEngineContextValue {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly outboxStore: LocalOutboxStore | null;
  readonly rebaseRegistry: ActiveEditorRebaseRegistry;
  readonly realtimeFreshness?: SyncRealtimeFreshnessController | undefined;
  readonly recheckProtocolCompatibility: () => Promise<ProtocolMismatchReport | null>;
  readonly confirmDiscardProtocolMismatchAndResetReplica: (input: {
    readonly confirmDiscard: true;
    readonly includeInactiveNamespaces?: boolean | undefined;
  }) => Promise<ProtocolMismatchReport | null>;
  readonly exportAllNamespaceEscapeBundles: () => Promise<readonly OutboxEscapeBundle[]>;
}

const EMPTY_INACTIVE_NAMESPACE_DIAGNOSTICS: readonly ProtocolMismatchNamespaceReport[] = [];

export const SyncEngineContext = createContext<SyncEngineContextValue | null>(null);

export interface SyncEngineProviderProps {
  readonly engine: SyncEngine | null;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly outboxStore?: LocalOutboxStore | null | undefined;
  readonly rebaseRegistry?: ActiveEditorRebaseRegistry | undefined;
  readonly queryClient?: QueryClient | undefined;
  readonly scheduleHydration?: HydrationScheduler | undefined;
  readonly children: React.ReactNode;
}

function createRealtimeFreshnessController(
  engine: SyncEngine | null,
  isHydrationBusy: () => boolean,
): SyncRealtimeFreshnessController {
  let snapshot: SyncRealtimeFreshnessState = {
    realtimeConnected: false,
    pendingCatchupPull: false,
  };
  const listeners = new Set<() => void>();
  let awaitingPullSettled = false;
  let clearWhenHydrationFinishes = false;
  let sawActivePullPhase = false;
  let prevOnline = engine ? engine.getState().online : true;
  let baselineSeq = engine ? engine.getState().lastSeq : 0;
  let baselineSyncAt = engine ? engine.getState().lastSyncAt : null;

  const notify = (): void => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setPending = (pending: boolean): void => {
    if (snapshot.pendingCatchupPull === pending) return;
    snapshot = { ...snapshot, pendingCatchupPull: pending };
    notify();
  };

  const armCatchupBarrier = (): void => {
    if (!engine) {
      awaitingPullSettled = false;
      clearWhenHydrationFinishes = false;
      setPending(false);
      return;
    }
    const state = engine.getState();
    baselineSeq = state.lastSeq;
    baselineSyncAt = state.lastSyncAt;
    sawActivePullPhase = state.phase === "syncing" || state.phase === "bootstrapping";
    awaitingPullSettled = true;
    clearWhenHydrationFinishes = false;
    setPending(true);
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setRealtimeConnected: (connected) => {
      if (snapshot.realtimeConnected === connected) return;
      snapshot = { ...snapshot, realtimeConnected: connected };
      notify();
    },
    setPendingCatchupPull: (pending) => {
      if (!pending) {
        awaitingPullSettled = false;
        clearWhenHydrationFinishes = false;
      }
      setPending(pending);
    },
    markCatchupPending: () => {
      armCatchupBarrier();
    },
    requestCatchupPull: () => {
      armCatchupBarrier();
      engine?.triggerPoke();
    },
    onEngineState: (nextState) => {
      const becameOnline = !prevOnline && nextState.online;
      prevOnline = nextState.online;
      if (becameOnline) {
        armCatchupBarrier();
      }
      if (!awaitingPullSettled) return;
      if (nextState.phase === "syncing" || nextState.phase === "bootstrapping") {
        sawActivePullPhase = true;
      }
      if (
        nextState.phase === "revoked" ||
        nextState.phase === "paused_session_expired" ||
        nextState.protocolMismatchBlocked ||
        nextState.protocolMismatch?.blocked
      ) {
        awaitingPullSettled = false;
        clearWhenHydrationFinishes = false;
        setPending(false);
        return;
      }
      const progressed =
        sawActivePullPhase ||
        nextState.lastSeq !== baselineSeq ||
        nextState.lastSyncAt !== baselineSyncAt;
      if (nextState.phase === "idle" && nextState.lastError === null && progressed) {
        awaitingPullSettled = false;
        if (isHydrationBusy()) {
          clearWhenHydrationFinishes = true;
        } else {
          clearWhenHydrationFinishes = false;
          setPending(false);
        }
      }
    },
    onHydrationSettled: () => {
      if (!awaitingPullSettled && clearWhenHydrationFinishes && !isHydrationBusy()) {
        clearWhenHydrationFinishes = false;
        setPending(false);
      }
    },
    reset: () => {
      awaitingPullSettled = false;
      clearWhenHydrationFinishes = false;
      sawActivePullPhase = false;
      prevOnline = engine ? engine.getState().online : true;
      if (!snapshot.realtimeConnected && !snapshot.pendingCatchupPull) return;
      snapshot = { realtimeConnected: false, pendingCatchupPull: false };
      notify();
    },
  };
}

export interface SyncRealtimeFreshnessTarget {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly realtimeFreshness?: SyncRealtimeFreshnessController | undefined;
}

/**
 * Pure read-only readiness check combining SyncEngine state and the realtime SSE bridge:
 * `replicaStore !== null && bootstrapComplete && phase === "idle" && realtimeConnected && !pendingCatchupPull && !protocolMismatchBlocked`.
 */
export function isRealtimeReplicaFresh(
  syncCtx: SyncRealtimeFreshnessTarget | null | undefined,
): boolean {
  if (!syncCtx || syncCtx.replicaStore === null || !syncCtx.engine) {
    return false;
  }
  const engineState = syncCtx.engine.getState();
  if (!engineState.bootstrapComplete) {
    return false;
  }
  if (engineState.protocolMismatchBlocked || engineState.protocolMismatch?.blocked) {
    return false;
  }
  if (
    !engineState.online ||
    engineState.phase === "offline" ||
    engineState.phase === "revoked" ||
    engineState.phase === "paused_session_expired" ||
    engineState.phase === "syncing" ||
    engineState.phase === "bootstrapping"
  ) {
    return false;
  }
  const freshness = syncCtx.realtimeFreshness?.getSnapshot();
  if (!freshness) {
    return false;
  }
  return freshness.realtimeConnected && !freshness.pendingCatchupPull;
}

function isAuthBootstrapQueryKey(key: readonly unknown[]): boolean {
  return (
    key[0] === inkadeQueryKeys.all[0] &&
    (key[1] === "bootstrap" || key[1] === "whoami" || key[1] === "session-boot")
  );
}

function purgeNonBootstrapQueries(queryClient: QueryClient): void {
  queryClient.removeQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return !(Array.isArray(key) && isAuthBootstrapQueryKey(key));
    },
  });
  void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
  void queryClient.invalidateQueries(
    { queryKey: inkadeQueryKeys.sessionBoot() },
    { cancelRefetch: false },
  );
}

function markNonBootstrapQueriesStale(queryClient: QueryClient): void {
  const rootKey = inkadeQueryKeys.all[0];
  void queryClient.invalidateQueries(
    {
      predicate: (query) => {
        const key = query.queryKey;
        return Array.isArray(key) && key[0] === rootKey && !isAuthBootstrapQueryKey(key);
      },
      refetchType: "none",
    },
    { cancelRefetch: false },
  );
}

/**
 * Trailing coalescing window for hydration triggers.
 *
 * A single bootstrap/pull advances several engine counters (seq, phase, pending/in-flight counts)
 * in quick succession; each transition used to re-run a full replica hydration and, with it, the
 * derived refetches behind `workspace-summary`. A short window collapses those bursts into one
 * run without delaying the first hydration after mount (which stays immediate).
 */
const HYDRATION_COALESCE_MS = 50;

function useReplicaHydrationSubscription(
  engine: SyncEngine | null,
  replicaStore: LocalReplicaStore | null,
  resolvedQueryClient: QueryClient | null | undefined,
  scheduleHydrationRef: { readonly current: HydrationScheduler | undefined },
  freshnessController: SyncRealtimeFreshnessController,
  hydrationBusyRef: { current: boolean },
): void {
  useEffect(() => {
    if (!engine && (!replicaStore || !resolvedQueryClient)) {
      hydrationBusyRef.current = false;
      return;
    }

    let disposed = false;
    let inFlight = false;
    let rerunPending = false;
    let pendingNonDeltaFull = false;
    let hasPendingDelta = false;
    let pendingReset = false;
    let pendingAuthoritativeReplace = false;
    const pendingUpserts = new Map<string, EntityRef>();
    const pendingDeletes = new Map<string, EntityRef>();
    const pendingReplaceKeys = new Set<string>();
    let scheduledTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelScheduledRun: (() => void) | null = null;
    let pendingOnline = engine ? engine.getState().online : true;
    let prevState: SyncEngineState | null = engine ? engine.getState() : null;

    const syncBusyFlag = (): void => {
      hydrationBusyRef.current =
        inFlight ||
        rerunPending ||
        hasPendingDelta ||
        pendingNonDeltaFull ||
        scheduledTimer !== null ||
        cancelScheduledRun !== null;
    };

    const mergeDelta = (delta: SyncReplicaDeltaEvent): void => {
      hasPendingDelta = true;
      if (delta.reset) {
        pendingReset = true;
        pendingAuthoritativeReplace = false;
        pendingUpserts.clear();
        pendingDeletes.clear();
        pendingReplaceKeys.clear();
      }
      if (delta.authoritativeReplace) {
        pendingAuthoritativeReplace = true;
      }
      for (const ref of delta.upserts) {
        const k = `${ref.entityType}:${ref.entityId}`;
        pendingUpserts.set(k, ref);
        pendingDeletes.delete(k);
      }
      for (const ref of delta.deletes) {
        const k = `${ref.entityType}:${ref.entityId}`;
        pendingDeletes.set(k, ref);
        pendingUpserts.delete(k);
        pendingReplaceKeys.delete(k);
      }
      if (delta.replaceKeys) {
        for (const key of delta.replaceKeys) {
          if (!pendingDeletes.has(key)) {
            pendingReplaceKeys.add(key);
          }
        }
      }
      syncBusyFlag();
    };

    const takePendingDelta = (): SyncReplicaHydrationDelta | undefined => {
      if (!hasPendingDelta) return undefined;
      const delta: SyncReplicaHydrationDelta = {
        upserts: [...pendingUpserts.values()],
        deletes: [...pendingDeletes.values()],
        reset: pendingReset,
        ...(pendingReplaceKeys.size > 0 ? { replaceKeys: [...pendingReplaceKeys] } : {}),
        ...(pendingAuthoritativeReplace ? { authoritativeReplace: true } : {}),
      };
      hasPendingDelta = false;
      pendingReset = false;
      pendingAuthoritativeReplace = false;
      pendingUpserts.clear();
      pendingDeletes.clear();
      pendingReplaceKeys.clear();
      syncBusyFlag();
      return delta;
    };

    const cancelScheduledHydration = (): void => {
      if (scheduledTimer !== null) {
        clearTimeout(scheduledTimer);
        scheduledTimer = null;
      }
      if (cancelScheduledRun !== null) {
        cancelScheduledRun();
        cancelScheduledRun = null;
      }
      syncBusyFlag();
    };

    const runHydration = (): void => {
      if (!replicaStore || !resolvedQueryClient) {
        pendingNonDeltaFull = false;
        hasPendingDelta = false;
        syncBusyFlag();
        freshnessController.onHydrationSettled();
        return;
      }
      if (inFlight) {
        rerunPending = true;
        syncBusyFlag();
        return;
      }
      inFlight = true;
      syncBusyFlag();
      void (async () => {
        try {
          do {
            rerunPending = false;
            const useNonDelta = pendingNonDeltaFull;
            pendingNonDeltaFull = false;
            const delta = useNonDelta ? undefined : takePendingDelta();
            if (useNonDelta) {
              // Drop redundant delta keys covered by this non-delta pass cleanly.
              takePendingDelta();
            }
            if (!useNonDelta && !delta) {
              continue;
            }
            const currentState = engine ? engine.getState() : null;
            const hasPendingOutbox =
              currentState !== null && currentState.pendingCount + currentState.inFlightCount > 0;
            await hydrateQueryClientFromReplica(resolvedQueryClient, replicaStore, {
              online: pendingOnline,
              hasPendingOutbox,
              ...(delta !== undefined ? { delta } : {}),
            });
          } while ((rerunPending || hasPendingDelta || pendingNonDeltaFull) && !disposed);
        } catch {
          // intentional-fallback: Best-effort cache hydration; SyncEngine diagnostics capture storage failures.
        } finally {
          inFlight = false;
          syncBusyFlag();
          freshnessController.onHydrationSettled();
        }
      })();
    };

    const dispatchScheduledRun = (): void => {
      const scheduler = scheduleHydrationRef.current;
      if (!scheduler) {
        if (!disposed) runHydration();
        return;
      }
      let ranSynchronously = false;
      const cleanup = scheduler(() => {
        ranSynchronously = true;
        cancelScheduledRun = null;
        syncBusyFlag();
        if (!disposed) runHydration();
      });
      if (!ranSynchronously && typeof cleanup === "function" && !disposed) {
        cancelScheduledRun = cleanup;
        syncBusyFlag();
      } else if (disposed && typeof cleanup === "function") {
        cleanup();
      }
    };

    const scheduleCoalescedHydration = (
      online: boolean,
      options?: { readonly immediate?: boolean | undefined; readonly nonDelta?: boolean | undefined },
    ): void => {
      pendingOnline = online;
      if (options?.nonDelta) {
        pendingNonDeltaFull = true;
      }
      syncBusyFlag();
      if (inFlight) {
        rerunPending = true;
        syncBusyFlag();
        return;
      }
      if (options?.immediate) {
        cancelScheduledHydration();
        runHydration();
        return;
      }
      if (scheduledTimer !== null || cancelScheduledRun !== null) return;
      scheduledTimer = setTimeout(() => {
        scheduledTimer = null;
        syncBusyFlag();
        if (!disposed) {
          dispatchScheduledRun();
        }
      }, HYDRATION_COALESCE_MS);
      syncBusyFlag();
    };

    if ((!engine || !pendingOnline) && replicaStore && resolvedQueryClient) {
      scheduleCoalescedHydration(pendingOnline, { immediate: true, nonDelta: true });
    }
    if (!engine) {
      return () => {
        disposed = true;
        cancelScheduledHydration();
        hydrationBusyRef.current = false;
      };
    }

    const hasDeltaStream = typeof engine.subscribeReplicaDelta === "function";
    const unsubscribeState = engine.subscribe((nextState) => {
      if (disposed) return;
      const previous = prevState;
      prevState = nextState;

      freshnessController.onEngineState(nextState);

      if (!resolvedQueryClient || !replicaStore) return;

      if (nextState.phase === "revoked" && previous?.phase !== "revoked") {
        purgeNonBootstrapQueries(resolvedQueryClient);
        return;
      }

      if (!hasDeltaStream) {
        if (didSyncProgressChange(previous, nextState)) {
          scheduleCoalescedHydration(nextState.online, { nonDelta: true });
        }
        return;
      }

      if (previous?.online !== nextState.online && !nextState.online) {
        scheduleCoalescedHydration(false, { immediate: true, nonDelta: true });
        return;
      }

      if (previous?.online === false && nextState.online) {
        markNonBootstrapQueriesStale(resolvedQueryClient);
      }

      const wasPending =
        previous !== null && previous.pendingCount + previous.inFlightCount > 0;
      const isPendingNow = nextState.pendingCount + nextState.inFlightCount > 0;
      const outboxDrained = wasPending && !isPendingNow;
      const bootstrapFinished = !previous?.bootstrapComplete && nextState.bootstrapComplete;
      const mismatchRecovered =
        Boolean(previous?.protocolMismatchBlocked) && !nextState.protocolMismatchBlocked;

      if (outboxDrained || bootstrapFinished || mismatchRecovered) {
        if (hasPendingDelta || pendingNonDeltaFull) {
          scheduleCoalescedHydration(nextState.online);
        } else if (inFlight || hasPendingOnlineDerivedInvalidations(resolvedQueryClient)) {
          hasPendingDelta = true;
          scheduleCoalescedHydration(nextState.online);
        }
      }
    });

    const unsubscribeDelta = hasDeltaStream
      ? engine.subscribeReplicaDelta((delta) => {
          if (disposed) return;
          mergeDelta(delta);
          scheduleCoalescedHydration(engine.getState().online);
        })
      : undefined;

    return () => {
      disposed = true;
      cancelScheduledHydration();
      hydrationBusyRef.current = false;
      unsubscribeDelta?.();
      unsubscribeState();
    };
  }, [engine, freshnessController, hydrationBusyRef, replicaStore, resolvedQueryClient, scheduleHydrationRef]);
}

/**
 * Provides reactive `SyncEngine` state, `LocalReplicaStore` / `LocalOutboxStore` bindings,
 * active editor non-destructive rebase registration, Delta-driven TanStack `QueryClient`
 * hydration, and lightweight realtime freshness signals.
 */
export function SyncEngineProvider({
  engine,
  replicaStore = null,
  outboxStore = null,
  rebaseRegistry,
  queryClient,
  scheduleHydration,
  children,
}: SyncEngineProviderProps): React.ReactElement {
  const contextQueryClient = useContext(QueryClientContext);
  const resolvedQueryClient = queryClient ?? contextQueryClient;
  const [fallbackRegistry] = useState<ActiveEditorRebaseRegistry>(() =>
    createActiveEditorRebaseRegistry(),
  );
  const resolvedRegistry = rebaseRegistry ?? fallbackRegistry;
  const scheduleHydrationRef = useRef<HydrationScheduler | undefined>(scheduleHydration);
  const hydrationBusyRef = useRef<boolean>(false);

  useEffect(() => {
    scheduleHydrationRef.current = scheduleHydration;
  }, [scheduleHydration]);

  const realtimeFreshness = useMemo(
    () => createRealtimeFreshnessController(engine, () => hydrationBusyRef.current),
    [engine],
  );

  useEffect(() => () => {
    realtimeFreshness.reset();
  }, [realtimeFreshness]);

  useReplicaHydrationSubscription(
    engine,
    replicaStore,
    resolvedQueryClient,
    scheduleHydrationRef,
    realtimeFreshness,
    hydrationBusyRef,
  );

  const recheckProtocolCompatibility = useCallback((): Promise<ProtocolMismatchReport | null> => {
    return engine ? engine.recheckProtocolCompatibility() : Promise.resolve(null);
  }, [engine]);

  const confirmDiscardProtocolMismatchAndResetReplica = useCallback(
    (input: {
      readonly confirmDiscard: true;
      readonly includeInactiveNamespaces?: boolean | undefined;
    }): Promise<ProtocolMismatchReport | null> => {
      return engine ? engine.confirmDiscardProtocolMismatchAndResetReplica(input) : Promise.resolve(null);
    },
    [engine],
  );

  const exportAllNamespaceEscapeBundles = useCallback((): Promise<readonly OutboxEscapeBundle[]> => {
    return engine ? engine.exportAllNamespaceEscapeBundles() : Promise.resolve([]);
  }, [engine]);

  const contextValue = useMemo<SyncEngineContextValue>(
    () => ({
      engine,
      replicaStore,
      outboxStore,
      rebaseRegistry: resolvedRegistry,
      realtimeFreshness,
      recheckProtocolCompatibility,
      confirmDiscardProtocolMismatchAndResetReplica,
      exportAllNamespaceEscapeBundles,
    }),
    [
      confirmDiscardProtocolMismatchAndResetReplica,
      engine,
      exportAllNamespaceEscapeBundles,
      outboxStore,
      realtimeFreshness,
      recheckProtocolCompatibility,
      replicaStore,
      resolvedRegistry,
    ],
  );

  return <SyncEngineContext.Provider value={contextValue}>{children}</SyncEngineContext.Provider>;
}

/** Returns the current `SyncEngineContextValue`, or `null` outside `<SyncEngineProvider>`. */
export function useOptionalSyncEngine(): SyncEngineContextValue | null {
  return useContext(SyncEngineContext);
}

/** Returns the active `SyncEngine` instance or throws a descriptive error if missing. */
export function useSyncEngine(): SyncEngine {
  const ctx = useContext(SyncEngineContext);
  if (!ctx || !ctx.engine) {
    throw new Error("useSyncEngine must be used inside <SyncEngineProvider> with an active SyncEngine");
  }
  return ctx.engine;
}

/** Subscribes reactively via `useSyncExternalStore` to `SyncEngineState`. */
export function useSyncEngineState(): SyncEngineState | null {
  const ctx = useContext(SyncEngineContext);
  return useEngineStateSubscription(ctx?.engine ?? null);
}

/** Subscribes reactively via `useSyncExternalStore` to a selected slice of `SyncEngineState`. */
export function useSyncEngineSelector<T>(selector: (state: SyncEngineState | null) => T): T {
  const ctx = useContext(SyncEngineContext);
  return useEngineStateSelector(ctx?.engine ?? null, selector);
}

/** Exposes D5 fail-closed protocol mismatch status and recovery actions from `<SyncEngineProvider>`. */
export function useSyncProtocolMismatch(): SyncProtocolMismatchController {
  const ctx = useContext(SyncEngineContext);
  const syncState = useEngineStateSubscription(ctx?.engine ?? null);

  const protocolMismatchBlocked = Boolean(
    syncState?.protocolMismatchBlocked || syncState?.protocolMismatch?.blocked,
  );
  const blockedReason = syncState?.blockedReason ?? syncState?.protocolMismatch?.primaryReason ?? null;
  const protocolMismatch = syncState?.protocolMismatch ?? null;
  const inactiveNamespaceDiagnostics =
    syncState?.inactiveNamespaceDiagnostics ?? EMPTY_INACTIVE_NAMESPACE_DIAGNOSTICS;

  const recheckProtocolCompatibility =
    ctx?.recheckProtocolCompatibility ?? RECHECK_PROTOCOL_COMPATIBILITY_NOOP;
  const confirmDiscardProtocolMismatchAndResetReplica =
    ctx?.confirmDiscardProtocolMismatchAndResetReplica ?? CONFIRM_DISCARD_PROTOCOL_MISMATCH_NOOP;
  const exportAllNamespaceEscapeBundles =
    ctx?.exportAllNamespaceEscapeBundles ?? EXPORT_NAMESPACE_ESCAPE_BUNDLES_NOOP;

  return useMemo<SyncProtocolMismatchController>(
    () => ({
      protocolMismatchBlocked,
      blockedReason,
      protocolMismatch,
      inactiveNamespaceDiagnostics,
      recheckProtocolCompatibility,
      confirmDiscardProtocolMismatchAndResetReplica,
      exportAllNamespaceEscapeBundles,
    }),
    [
      blockedReason,
      confirmDiscardProtocolMismatchAndResetReplica,
      exportAllNamespaceEscapeBundles,
      inactiveNamespaceDiagnostics,
      protocolMismatch,
      protocolMismatchBlocked,
      recheckProtocolCompatibility,
    ],
  );
}

/** Registers an active document editor's non-destructive rebase handler in `SyncEngineProvider`. */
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
    if (!registry || !documentId || !hasHandler) return;
    return registry.register(documentId, (event) => {
      const currentHandler = handlerRef.current;
      return currentHandler ? currentHandler(event) : { applied: false };
    });
  }, [documentId, hasHandler, registry]);
}
