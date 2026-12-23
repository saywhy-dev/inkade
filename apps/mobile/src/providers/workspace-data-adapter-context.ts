import {
  createConnectedSyncAdapter,
  readReplicaTask,
  useOptionalSyncEngine,
  type ConnectedSyncAdapterDeps,
  type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import { CORE_ENTITY_TYPES } from "@inkade/core";
import { useOptionalInkadeSdkContext } from "@inkade/sdk/react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef } from "react";
import { useAppStore } from "../store/app-store.ts";

export const MobileWorkspaceDataAdapterContext = createContext<WorkspaceDataAdapter | null>(null);

/** Returns the active `WorkspaceDataAdapter` injected by `<MobileSdkSyncProvider>`, or `null`. */
export function useOptionalWorkspaceDataAdapter(): WorkspaceDataAdapter | null {
  return useContext(MobileWorkspaceDataAdapterContext);
}

/** Returns the active `WorkspaceDataAdapter` injected by `<MobileSdkSyncProvider>`. */
export function useWorkspaceDataAdapter(): WorkspaceDataAdapter {
  const adapter = useContext(MobileWorkspaceDataAdapterContext);
  if (!adapter) {
    throw new Error("useWorkspaceDataAdapter must be used inside <MobileSdkSyncProvider>");
  }
  return adapter;
}

/**
 * Wraps `createConnectedSyncAdapter` with a pre-bootstrap `object.patch` enqueue fallback for
 * `tasks.update` / `tasks.complete` when a task was fetched over HTTP before landing in the
 * local replica store. Never modifies `LocalVaultAdapter`.
 */
export function createMobileConnectedAdapter(
  deps: ConnectedSyncAdapterDeps,
): WorkspaceDataAdapter {
  const base = createConnectedSyncAdapter(deps);
  const listeners = new Set<() => void>();
  const notify = (): void => {
    for (const listener of [...listeners]) listener();
  };
  return {
    ...base,
    subscribe(listener) {
      listeners.add(listener);
      const unsub = base.subscribe(listener);
      return () => {
        listeners.delete(listener);
        unsub();
      };
    },
    tasks: {
      ...base.tasks,
      async update(taskId, input) {
        const prev = deps.replicaStore ? await readReplicaTask(deps.replicaStore, taskId) : null;
        if (prev || !deps.engine) {
          return base.tasks.update(taskId, input);
        }
        await deps.engine.enqueueMutationWithProjection({
          op: {
            op: "object.patch",
            entityType: CORE_ENTITY_TYPES.byKey.Task,
            entityId: taskId,
            expectedVersion: input.expectedVersion ?? 1,
            patch: input,
          },
        });
        notify();
        return null;
      },
      async complete(taskId, completed = true) {
        const prev = deps.replicaStore ? await readReplicaTask(deps.replicaStore, taskId) : null;
        if (prev || !deps.engine) {
          return base.tasks.complete(taskId, completed);
        }
        await deps.engine.enqueueMutationWithProjection({
          op: {
            op: "object.patch",
            entityType: CORE_ENTITY_TYPES.byKey.Task,
            entityId: taskId,
            expectedVersion: 1,
            patch: { completed },
          },
        });
        notify();
        return null;
      },
    },
  };
}

/**
 * Resolves the active `WorkspaceDataAdapter` from `<MobileSdkSyncProvider>`, falling back to a
 * connected adapter over `<InkadeSdkProvider>` + `<SyncEngineProvider>` when a unit test renders
 * hooks without mounting `<MobileSdkSyncProvider>`. Never builds a connected adapter in
 * `local_only` mode.
 */
export function useMobileWorkspaceDataAdapter(): WorkspaceDataAdapter | null {
  const contextAdapter = useContext(MobileWorkspaceDataAdapterContext);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const sdkCtx = useOptionalInkadeSdkContext();
  const syncCtx = useOptionalSyncEngine();
  const isStandaloneLocalMode = sessionMode === "local_only";

  const fallbackAdapter = useMemo<WorkspaceDataAdapter | null>(() => {
    if (contextAdapter !== null || isStandaloneLocalMode) {
      return null;
    }
    return createMobileConnectedAdapter({
      client: sdkCtx?.client ?? null,
      engine: syncCtx?.engine ?? null,
      replicaStore: syncCtx?.replicaStore ?? null,
    });
  }, [contextAdapter, isStandaloneLocalMode, sdkCtx?.client, syncCtx?.engine, syncCtx?.replicaStore]);

  return contextAdapter ?? fallbackAdapter;
}

const adapterInstanceIds = new WeakMap<WorkspaceDataAdapter, number>();
let nextAdapterInstanceId = 0;

function getAdapterInstanceId(adapter: WorkspaceDataAdapter | null): number {
  if (!adapter) return 0;
  const existing = adapterInstanceIds.get(adapter);
  if (existing !== undefined) return existing;
  nextAdapterInstanceId += 1;
  adapterInstanceIds.set(adapter, nextAdapterInstanceId);
  return nextAdapterInstanceId;
}

/**
 * Reactive reader hook backed by `WorkspaceDataAdapter.subscribe(...)` and TanStack Query.
 * Isolates results by `(adapter.mode, adapterInstanceId, refreshKey)` so vault/session switches
 * never expose stale data even across freshly mounted components, and propagates errors directly.
 */
export function useWorkspaceAdapterValue<T>(
  adapter: WorkspaceDataAdapter | null,
  enabled: boolean,
  reader: (activeAdapter: WorkspaceDataAdapter) => Promise<T>,
  initialValue: T,
  refreshKey: string,
): {
  readonly data: T;
  readonly isPending: boolean;
  readonly error: Error | null;
  readonly refetch: () => Promise<T>;
} {
  const queryClient = useQueryClient();
  const readerRef = useRef(reader);
  readerRef.current = reader;
  const initialValueRef = useRef(initialValue);
  initialValueRef.current = initialValue;
  const adapterMode = adapter ? adapter.mode : "none";
  const adapterInstanceId = getAdapterInstanceId(adapter);
  const queryKey = useMemo(
    () => ["workspace-adapter-value", adapterMode, adapterInstanceId, refreshKey] as const,
    [adapterInstanceId, adapterMode, refreshKey],
  );
  const queryEnabled = enabled && adapter !== null;

  const query = useQuery<T, Error>({
    queryKey,
    enabled: queryEnabled,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    queryFn: () => {
      if (!adapter) {
        return Promise.resolve(initialValueRef.current);
      }
      return readerRef.current(adapter);
    },
  });

  useEffect(() => {
    if (!queryEnabled || !adapter) return;
    return adapter.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey });
    });
  }, [adapter, queryClient, queryEnabled, queryKey]);

  const refetch = useCallback(async (): Promise<T> => {
    if (!adapter) return initialValueRef.current;
    const result = await query.refetch({ throwOnError: true });
    return result.data !== undefined ? result.data : initialValueRef.current;
  }, [adapter, query]);

  return {
    data: queryEnabled && query.data !== undefined ? query.data : initialValue,
    isPending: queryEnabled ? query.isPending : false,
    error: queryEnabled ? query.error : null,
    refetch,
  };
}
