import { QueryClientContext, type QueryClient } from "@tanstack/react-query";
import type { DocumentId } from "@inkade/core";
import type {
  LocalOutboxStore,
  LocalReplicaStore,
  OutboxEscapeBundle,
  ProtocolMismatchBlockedReason,
  ProtocolMismatchReport,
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
} from "react";
import { inkadeQueryKeys } from "../query-keys.ts";
import { hydrateQueryClientFromReplica } from "./replica/replica-hydrate.ts";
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
  readonly recheckProtocolCompatibility: () => Promise<ProtocolMismatchReport | null>;
  readonly confirmDiscardProtocolMismatchAndResetReplica: (input: {
    readonly confirmDiscard: true;
    readonly includeInactiveNamespaces?: boolean | undefined;
  }) => Promise<ProtocolMismatchReport | null>;
  readonly exportAllNamespaceEscapeBundles: () => Promise<readonly OutboxEscapeBundle[]>;
}

export interface SyncEngineContextValue {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly outboxStore: LocalOutboxStore | null;
  readonly rebaseRegistry: ActiveEditorRebaseRegistry;
  readonly recheckProtocolCompatibility: () => Promise<ProtocolMismatchReport | null>;
  readonly confirmDiscardProtocolMismatchAndResetReplica: (input: {
    readonly confirmDiscard: true;
    readonly includeInactiveNamespaces?: boolean | undefined;
  }) => Promise<ProtocolMismatchReport | null>;
  readonly exportAllNamespaceEscapeBundles: () => Promise<readonly OutboxEscapeBundle[]>;
}

export const SyncEngineContext = createContext<SyncEngineContextValue | null>(null);

export interface SyncEngineProviderProps {
  readonly engine: SyncEngine | null;
  readonly replicaStore?: LocalReplicaStore | null | undefined;
  readonly outboxStore?: LocalOutboxStore | null | undefined;
  readonly rebaseRegistry?: ActiveEditorRebaseRegistry | undefined;
  readonly queryClient?: QueryClient | undefined;
  readonly children: React.ReactNode;
}

function purgeNonBootstrapQueries(queryClient: QueryClient): void {
  const rootKey = inkadeQueryKeys.bootstrap()[0];
  queryClient.removeQueries({
    predicate: (query) => {
      const key = query.queryKey;
      return !(
        Array.isArray(key) &&
        key[0] === rootKey &&
        (key[1] === "bootstrap" || key[1] === "whoami")
      );
    },
  });
  void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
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
): void {
  useEffect(() => {
    if (!replicaStore || !resolvedQueryClient) return;

    let disposed = false;
    let inFlight = false;
    let rerunPending = false;
    let scheduledHydration: ReturnType<typeof setTimeout> | null = null;
    let pendingOnline = engine ? engine.getState().online : true;
    let prevState: SyncEngineState | null = engine ? engine.getState() : null;

    const cancelScheduledHydration = (): void => {
      if (scheduledHydration === null) return;
      clearTimeout(scheduledHydration);
      scheduledHydration = null;
    };

    const runHydration = (): void => {
      if (inFlight) {
        rerunPending = true;
        return;
      }
      inFlight = true;
      void (async () => {
        try {
          do {
            rerunPending = false;
            const currentState = engine ? engine.getState() : null;
            const hasPendingOutbox =
              currentState !== null && currentState.pendingCount + currentState.inFlightCount > 0;
            await hydrateQueryClientFromReplica(resolvedQueryClient, replicaStore, {
              online: pendingOnline,
              hasPendingOutbox,
            });
          } while (rerunPending && !disposed);
        } catch {
          /* Best-effort cache hydration; SyncEngine diagnostics capture storage failures. */
        } finally {
          inFlight = false;
        }
      })();
    };

    const triggerHydration = (online: boolean, options?: { readonly immediate?: boolean | undefined }): void => {
      pendingOnline = online;
      if (inFlight) {
        rerunPending = true;
        return;
      }
      if (options?.immediate) {
        cancelScheduledHydration();
        runHydration();
        return;
      }
      if (scheduledHydration !== null) return;
      scheduledHydration = setTimeout(() => {
        scheduledHydration = null;
        if (!disposed) runHydration();
      }, HYDRATION_COALESCE_MS);
    };

    if (!engine || !pendingOnline) {
      triggerHydration(pendingOnline, { immediate: true });
    }
    if (!engine) {
      return () => {
        disposed = true;
        cancelScheduledHydration();
      };
    }

    const unsubscribe = engine.subscribe((nextState) => {
      if (disposed) return;
      const previous = prevState;
      prevState = nextState;

      if (nextState.phase === "revoked" && previous?.phase !== "revoked") {
        purgeNonBootstrapQueries(resolvedQueryClient);
        return;
      }
      if (didSyncProgressChange(previous, nextState)) {
        triggerHydration(nextState.online);
      }
    });

    return () => {
      disposed = true;
      cancelScheduledHydration();
      unsubscribe();
    };
  }, [engine, replicaStore, resolvedQueryClient]);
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

  useReplicaHydrationSubscription(engine, replicaStore, resolvedQueryClient);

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
      recheckProtocolCompatibility,
      confirmDiscardProtocolMismatchAndResetReplica,
      exportAllNamespaceEscapeBundles,
    }),
    [
      confirmDiscardProtocolMismatchAndResetReplica,
      engine,
      exportAllNamespaceEscapeBundles,
      outboxStore,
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
      recheckProtocolCompatibility,
      confirmDiscardProtocolMismatchAndResetReplica,
      exportAllNamespaceEscapeBundles,
    }),
    [
      blockedReason,
      confirmDiscardProtocolMismatchAndResetReplica,
      exportAllNamespaceEscapeBundles,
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
