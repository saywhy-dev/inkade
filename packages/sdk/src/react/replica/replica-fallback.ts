import { useQueryClient } from "@tanstack/react-query";
import type {
  LocalOutboxStore,
  LocalReplicaStore,
  SyncEngine,
  SyncEngineState,
} from "@inkade/sync-engine";
import { useEffect, useRef } from "react";
import type { InkadeClient } from "../../client.ts";
import { isInkadeApiError, isLikelyNetworkError } from "../../errors.ts";
import { hasBootstrappedReplica } from "./replica-readers.ts";

export interface SyncReplicaQueryContext {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly outboxStore: LocalOutboxStore | null;
  readonly syncState: SyncEngineState | null;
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

/**
 * Runs a remote fetch with seamless `LocalReplicaStore` fallback when offline or when a network
 * error occurs. Single-entity readers throw if missing from replica; list readers serve `[]`.
 */
export async function executeQueryWithReplicaFallback<T>(options: {
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly fetchRemote: () => Promise<T>;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null>;
  readonly emptyErrorMessage?: string | undefined;
}): Promise<T> {
  const { syncCtx, fetchRemote, readReplica, emptyErrorMessage } = options;
  const replicaStore = syncCtx?.replicaStore ?? null;

  if (replicaStore && syncCtx?.engine?.getState().online === false) {
    const local = await readReplica(replicaStore);
    if (local !== null) return local;
    throw new Error(emptyErrorMessage ?? "Entity not available in offline replica");
  }

  try {
    return await fetchRemote();
  } catch (error) {
    if (replicaStore && isOfflineOrNetworkFailure(error, syncCtx?.engine ?? null)) {
      const fallback = await readReplica(replicaStore);
      if (fallback !== null) return fallback;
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
  const readReplicaRef = useRef(options.readReplica);
  const shouldSeedRef = useRef(options.shouldSeed);

  useEffect(() => {
    queryKeyRef.current = options.queryKey;
    readReplicaRef.current = options.readReplica;
    shouldSeedRef.current = options.shouldSeed;
  }, [options.queryKey, options.readReplica, options.shouldSeed]);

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
        const hasBootstrap = hasBootstrappedReplica(meta);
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
