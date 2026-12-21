import { useQueryClient } from "@tanstack/react-query";
import type {
  LocalOutboxStore,
  LocalReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import type { InkadeClient } from "../../client.ts";
import { isInkadeApiError, isLikelyNetworkError } from "../../errors.ts";
import {
  isRealtimeReplicaFresh,
  type SyncRealtimeFreshnessController,
} from "../sync-provider.tsx";
import { hasBootstrappedReplica } from "./replica-readers.ts";
import { isReplicaFirstSyncedEntity } from "./synced-entity-registry.ts";

export const DEFAULT_REPLICA_FALLBACK_STALE_TIME = 15_000;

export interface SyncReplicaQueryContext {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly outboxStore: LocalOutboxStore | null;
  readonly realtimeFreshness?: SyncRealtimeFreshnessController | undefined;
}

export interface ExecuteReplicaFirstQueryOptions<T> {
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly entityType?: string | undefined;
  readonly forceRemote?: boolean | undefined;
  readonly fetchRemote: () => Promise<T>;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null | undefined>;
  readonly emptyErrorMessage?: string | undefined;
}

/**
 * Ensures an `InkadeClient` is present when remote network operations are required.
 */
export function requireInkadeClient(client: InkadeClient | null): InkadeClient {
  if (!client) {
    throw new Error("useInkadeClient must be used inside <InkadeSdkProvider>");
  }
  return client;
}

/**
 * Distinguishes offline/transport failures (safe to fall back to `LocalReplicaStore`) from
 * authoritative HTTP responses (`401`, `403`, `404`, `400`, `409`, `422`, `500`), which must
 * surface to the caller rather than masking auth or permission denials.
 */
export function isOfflineOrNetworkFailure(error: unknown, engine: SyncEngine | null): boolean {
  if (isInkadeApiError(error) && error.status > 0 && error.status < 502) {
    return false;
  }
  if (engine?.getState().online === false) {
    return true;
  }
  return isLikelyNetworkError(error);
}

const NOOP_UNSUBSCRIBE = () => {};

/**
 * Subscribes only to the boolean output of `isRealtimeReplicaFresh(syncCtx)` so high-frequency
 * sync ticks (`pendingCount`, `lastSeq`) never re-render query hooks unless freshness flips.
 */
export function useRealtimeReplicaFresh(
  syncCtx: SyncReplicaQueryContext | null | undefined,
): boolean {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (!syncCtx) return NOOP_UNSUBSCRIBE;
      const unsubEngine = syncCtx.engine ? syncCtx.engine.subscribe(onStoreChange) : null;
      const unsubFreshness = syncCtx.realtimeFreshness
        ? syncCtx.realtimeFreshness.subscribe(onStoreChange)
        : null;
      if (!unsubEngine && !unsubFreshness) return NOOP_UNSUBSCRIBE;
      return () => {
        unsubEngine?.();
        unsubFreshness?.();
      };
    },
    [syncCtx],
  );
  return useSyncExternalStore(
    subscribe,
    () => isRealtimeReplicaFresh(syncCtx),
    () => false,
  );
}

/**
 * Returns `Infinity` staleTime ONLY for Sync V4 whitelisted core entities when the local SQLite
 * replica is fresh and realtime SSE is caught up; returns `defaultStaleTime` otherwise so
 * derived endpoints and catch-up / pre-bootstrap windows continue to revalidate against HTTP.
 */
export function resolveReplicaFirstStaleTime(
  syncCtxOrFresh: SyncReplicaQueryContext | boolean | null | undefined,
  entityType: string | undefined,
  defaultStaleTime: number = DEFAULT_REPLICA_FALLBACK_STALE_TIME,
): number {
  if (!entityType || !isReplicaFirstSyncedEntity(entityType)) {
    return defaultStaleTime;
  }
  const fresh =
    typeof syncCtxOrFresh === "boolean"
      ? syncCtxOrFresh
      : isRealtimeReplicaFresh(syncCtxOrFresh);
  return fresh ? Number.POSITIVE_INFINITY : defaultStaleTime;
}

/**
 * Serves core synced entity queries from `LocalReplicaStore` in ~1-3ms when `isRealtimeReplicaFresh`
 * is true (falling back to HTTP on local miss or network error). Offline reads serve replica
 * directly; authoritative HTTP failures (`401`/`403`/`404`/`409`) are never masked.
 */
export async function executeReplicaFirstQuery<T>(
  options: ExecuteReplicaFirstQueryOptions<T>,
): Promise<T> {
  const { syncCtx, entityType, forceRemote, fetchRemote, readReplica, emptyErrorMessage } = options;
  const replicaStore = syncCtx?.replicaStore ?? null;

  if (replicaStore && syncCtx?.engine?.getState().online === false) {
    const local = await readReplica(replicaStore);
    if (local !== null && local !== undefined) return local;
    throw new Error(emptyErrorMessage ?? "Entity not available in offline replica");
  }

  if (
    !forceRemote &&
    replicaStore &&
    entityType &&
    isReplicaFirstSyncedEntity(entityType) &&
    isRealtimeReplicaFresh(syncCtx)
  ) {
    const local = await readReplica(replicaStore);
    if (local !== null && local !== undefined) return local;
  }

  try {
    return await fetchRemote();
  } catch (error) {
    if (replicaStore && isOfflineOrNetworkFailure(error, syncCtx?.engine ?? null)) {
      const fallback = await readReplica(replicaStore);
      if (fallback !== null && fallback !== undefined) return fallback;
    }
    throw error;
  }
}

/**
 * Seeds a TanStack Query cache entry from `LocalReplicaStore` as stale (`updatedAt: 0`) when the
 * cache has no data yet, enabling 0ms initial render while allowing online revalidation.
 */
export function usePrimeQueryFromReplica<T>(options: {
  readonly queryKey: readonly unknown[];
  readonly enabled: boolean;
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null>;
  readonly shouldSeed?: ((data: T, hasBootstrap: boolean) => boolean) | undefined;
}): void {
  const queryClient = useQueryClient();
  const replicaStore = options.syncCtx?.replicaStore ?? null;
  const serializedKey = JSON.stringify(options.queryKey);
  const queryKeyRef = useRef(options.queryKey);
  const engineRef = useRef(options.syncCtx?.engine ?? null);
  const readReplicaRef = useRef(options.readReplica);
  const shouldSeedRef = useRef(options.shouldSeed);

  useEffect(() => {
    queryKeyRef.current = options.queryKey;
    engineRef.current = options.syncCtx?.engine ?? null;
    readReplicaRef.current = options.readReplica;
    shouldSeedRef.current = options.shouldSeed;
  }, [options.queryKey, options.readReplica, options.shouldSeed, options.syncCtx?.engine]);

  useEffect(() => {
    if (!options.enabled || !replicaStore) return;
    if (queryClient.getQueryData(queryKeyRef.current) !== undefined) return;

    let active = true;
    void (async () => {
      try {
        const [meta, value] = await Promise.all([
          replicaStore.getMeta(),
          readReplicaRef.current(replicaStore),
        ]);
        if (!active || value === null || value === undefined) return;
        const hasBootstrap =
          engineRef.current?.getState().bootstrapComplete === true || hasBootstrappedReplica(meta);
        if (shouldSeedRef.current && !shouldSeedRef.current(value, hasBootstrap)) return;
        if (queryClient.getQueryData(queryKeyRef.current) === undefined) {
          queryClient.setQueryData(queryKeyRef.current, value, { updatedAt: 0 });
        }
      } catch {
        /* Best-effort local replica priming; remote queryFn remains authoritative. */
      }
    })();

    return () => {
      active = false;
    };
  }, [options.enabled, queryClient, replicaStore, serializedKey]);
}
