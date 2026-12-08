import {
  InkadeApiError,
  inkadeQueryKeys,
  type BootstrapResponse,
  type InkadeClient,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { getActiveWorkspaceId, setActiveWorkspaceId } from "../../lib/api.ts";
import { setAuthOfflineFallbackActive } from "../../lib/auth-reachability.ts";
import { isNativeMobileShell, postToNativeShell } from "../../lib/mobile-shell.ts";
import {
  clearCachedSessionSnapshot,
  readCachedSessionSnapshot,
  writeCachedSessionSnapshot,
  type CachedSessionSnapshot,
} from "../../lib/session-snapshot.ts";
import {
  isAuthRejection,
  isUnreachableServerError,
  readNativeBootstrapOfflineSnapshot,
} from "./AuthGateSupport.tsx";

export function purgeWebSyncSessionsLazy(): void {
  void import("../../lib/sync-runtime.ts")
    .then((mod) => mod.purgeActiveWebSyncSessions())
    .catch(() => undefined);
}

export interface UseAuthOfflineFallbackParams {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly embed: boolean;
  readonly activeWorkspaceId: string | null;
  readonly snapshotOrigin: string | undefined;
  readonly bootstrapData: BootstrapResponse | undefined;
  readonly bootstrapError: unknown;
  readonly bootstrapIsError: boolean;
  readonly bootstrapIsSuccess: boolean;
  readonly whoamiData: WhoAmIScopeResponse | undefined;
  readonly whoamiError: unknown;
  readonly whoamiIsError: boolean;
  readonly onRefetchQueries: () => void;
}

function useOnlineReverifyProbe(
  effectiveOfflineSnapshot: CachedSessionSnapshot | null,
  bootstrapIsSuccess: boolean,
  bootstrapIsError: boolean,
  bootstrapError: unknown,
  reverifyOnlineSession: () => Promise<void>,
): void {
  useEffect(() => {
    if (isNativeMobileShell()) {
      if (effectiveOfflineSnapshot || bootstrapIsSuccess) {
        postToNativeShell({ kind: "ready", path: window.location.pathname || "/daily" });
      } else if (bootstrapIsError) {
        postToNativeShell({
          kind: "server_unreachable",
          message: bootstrapError instanceof Error ? bootstrapError.message : undefined,
        });
      }
    }
    if (!effectiveOfflineSnapshot || typeof window === "undefined") return;
    const probeIfVisible = (): void => {
      if (typeof navigator !== "undefined" && navigator.onLine === false) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      void reverifyOnlineSession();
    };
    const onOnline = (): void => {
      void reverifyOnlineSession();
    };
    window.addEventListener("online", onOnline);
    window.addEventListener("focus", probeIfVisible);
    document.addEventListener("visibilitychange", probeIfVisible);
    const intervalId = window.setInterval(probeIfVisible, 3_000);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("focus", probeIfVisible);
      document.removeEventListener("visibilitychange", probeIfVisible);
      window.clearInterval(intervalId);
    };
  }, [
    bootstrapError,
    bootstrapIsError,
    bootstrapIsSuccess,
    effectiveOfflineSnapshot,
    reverifyOnlineSession,
  ]);
}

function useOfflineCacheSeed(
  effectiveOfflineSnapshot: CachedSessionSnapshot | null,
  queryClient: QueryClient,
  embed: boolean,
  shouldTryOfflineCache: boolean,
  snapshotOrigin: string | undefined,
  seededOfflineRef: React.RefObject<boolean>,
  setOfflineSnapshot: React.Dispatch<React.SetStateAction<CachedSessionSnapshot | null>>,
): void {
  const [, setOfflineCacheSeededTick] = useState(0);

  useLayoutEffect(() => {
    if (effectiveOfflineSnapshot) {
      let seeded = false;
      if (queryClient.getQueryData(inkadeQueryKeys.bootstrap()) === undefined) {
        queryClient.setQueryData(inkadeQueryKeys.bootstrap(), effectiveOfflineSnapshot.bootstrap);
        seeded = true;
      }
      if (queryClient.getQueryData(inkadeQueryKeys.whoami()) === undefined) {
        queryClient.setQueryData(inkadeQueryKeys.whoami(), effectiveOfflineSnapshot.whoami);
        seeded = true;
      }
      if (seeded) setOfflineCacheSeededTick((n) => n + 1);
    }
    setAuthOfflineFallbackActive(Boolean(effectiveOfflineSnapshot));
    return () => {
      setAuthOfflineFallbackActive(false);
    };
  }, [effectiveOfflineSnapshot, queryClient]);

  useEffect(() => {
    if (embed) {
      seededOfflineRef.current = false;
      setOfflineSnapshot(null);
      return;
    }
    if (!shouldTryOfflineCache) return;
    const snapshot =
      readCachedSessionSnapshot(snapshotOrigin) ??
      readNativeBootstrapOfflineSnapshot(snapshotOrigin);
    if (snapshot && snapshot.bootstrap.initialized) {
      seededOfflineRef.current = true;
      setOfflineSnapshot(snapshot);
      if (queryClient.getQueryData(inkadeQueryKeys.bootstrap()) === undefined) {
        queryClient.setQueryData(inkadeQueryKeys.bootstrap(), snapshot.bootstrap);
      }
      if (queryClient.getQueryData(inkadeQueryKeys.whoami()) === undefined) {
        queryClient.setQueryData(inkadeQueryKeys.whoami(), snapshot.whoami);
      }
    } else {
      seededOfflineRef.current = false;
      setOfflineSnapshot(null);
    }
  }, [embed, queryClient, seededOfflineRef, setOfflineSnapshot, shouldTryOfflineCache, snapshotOrigin]);
}

async function runOnlineSessionReverify(options: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly snapshotOrigin: string | undefined;
  readonly mountedRef: React.RefObject<boolean>;
  readonly seededOfflineRef: React.RefObject<boolean>;
  readonly refetchRef: React.RefObject<() => void>;
  readonly setOfflineSnapshot: React.Dispatch<React.SetStateAction<CachedSessionSnapshot | null>>;
}): Promise<void> {
  const {
    client,
    queryClient,
    snapshotOrigin,
    mountedRef,
    seededOfflineRef,
    refetchRef,
    setOfflineSnapshot,
  } = options;
  try {
    const freshBootstrap = await client.bootstrap.status();
    if (!mountedRef.current) return;
    if (!freshBootstrap.initialized) {
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      queryClient.setQueryData(inkadeQueryKeys.bootstrap(), freshBootstrap);
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
      setOfflineSnapshot(null);
      return;
    }
    const freshWhoami = await client.auth.whoami();
    if (!mountedRef.current) return;
    seededOfflineRef.current = false;
    writeCachedSessionSnapshot(freshBootstrap, freshWhoami, snapshotOrigin);
    queryClient.setQueryData(inkadeQueryKeys.bootstrap(), freshBootstrap);
    queryClient.setQueryData(inkadeQueryKeys.whoami(), freshWhoami);
    setOfflineSnapshot(null);
  } catch (err) {
    if (!mountedRef.current) return;
    if (isAuthRejection(err) || !isUnreachableServerError(err)) {
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      if (isAuthRejection(err)) purgeWebSyncSessionsLazy();
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.bootstrap() });
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
      setOfflineSnapshot(null);
      refetchRef.current();
    }
  }
}

function useSyncAuthSnapshotEffect(options: {
  readonly activeWorkspaceId: string | null;
  readonly snapshotOrigin: string | undefined;
  readonly bootstrapData: BootstrapResponse | undefined;
  readonly bootstrapError: unknown;
  readonly bootstrapIsError: boolean;
  readonly whoamiData: WhoAmIScopeResponse | undefined;
  readonly whoamiError: unknown;
  readonly whoamiIsError: boolean;
  readonly offlineSnapshot: CachedSessionSnapshot | null;
  readonly seededOfflineRef: React.RefObject<boolean>;
  readonly setOfflineSnapshot: React.Dispatch<React.SetStateAction<CachedSessionSnapshot | null>>;
}): void {
  const {
    activeWorkspaceId,
    snapshotOrigin,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    whoamiData,
    whoamiError,
    whoamiIsError,
    offlineSnapshot,
    seededOfflineRef,
    setOfflineSnapshot,
  } = options;
  useEffect(() => {
    if (activeWorkspaceId && offlineSnapshot && offlineSnapshot.whoami.workspaceId !== activeWorkspaceId) {
      seededOfflineRef.current = false;
      setOfflineSnapshot(null);
    }
    if (!seededOfflineRef.current && bootstrapData && whoamiData) {
      writeCachedSessionSnapshot(bootstrapData, whoamiData, snapshotOrigin);
      setOfflineSnapshot(null);
    }
    if (bootstrapIsError && bootstrapError && !isUnreachableServerError(bootstrapError)) {
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      setOfflineSnapshot(null);
    }
    if (whoamiIsError && whoamiError && isAuthRejection(whoamiError)) {
      if (
        whoamiError instanceof InkadeApiError &&
        whoamiError.status === 403 &&
        getActiveWorkspaceId() !== null
      ) {
        setActiveWorkspaceId(null);
        return;
      }
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      setOfflineSnapshot(null);
      purgeWebSyncSessionsLazy();
    }
  }, [
    activeWorkspaceId,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    offlineSnapshot,
    seededOfflineRef,
    setOfflineSnapshot,
    snapshotOrigin,
    whoamiData,
    whoamiError,
    whoamiIsError,
  ]);
}

export function useAuthOfflineFallback(params: UseAuthOfflineFallbackParams): {
  readonly offlineSnapshot: CachedSessionSnapshot | null;
  readonly effectiveOfflineSnapshot: CachedSessionSnapshot | null;
  readonly reverifyOnlineSession: () => Promise<void>;
} {
  const {
    client,
    queryClient,
    embed,
    activeWorkspaceId,
    snapshotOrigin,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    bootstrapIsSuccess,
    whoamiData,
    whoamiError,
    whoamiIsError,
    onRefetchQueries,
  } = params;

  const [offlineSnapshot, setOfflineSnapshot] = useState<CachedSessionSnapshot | null>(null);
  const mountedRef = useRef(true);
  const seededOfflineRef = useRef(false);
  const reverifyingRef = useRef(false);
  const refetchRef = useRef(onRefetchQueries);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    refetchRef.current = onRefetchQueries;
  }, [onRefetchQueries]);

  useSyncAuthSnapshotEffect({
    activeWorkspaceId,
    snapshotOrigin,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    whoamiData,
    whoamiError,
    whoamiIsError,
    offlineSnapshot,
    seededOfflineRef,
    setOfflineSnapshot,
  });

  const shouldTryOfflineCache =
    (bootstrapIsError && isUnreachableServerError(bootstrapError)) ||
    (whoamiIsError && isUnreachableServerError(whoamiError));

  const synchronousOfflineSnapshot: CachedSessionSnapshot | null =
    !embed && shouldTryOfflineCache
      ? (offlineSnapshot ??
          readCachedSessionSnapshot(snapshotOrigin) ??
          readNativeBootstrapOfflineSnapshot(snapshotOrigin))
      : null;
  const effectiveOfflineSnapshot =
    offlineSnapshot ??
    (synchronousOfflineSnapshot?.bootstrap.initialized ? synchronousOfflineSnapshot : null);

  useOfflineCacheSeed(
    effectiveOfflineSnapshot,
    queryClient,
    embed,
    shouldTryOfflineCache,
    snapshotOrigin,
    seededOfflineRef,
    setOfflineSnapshot,
  );

  const reverifyOnlineSession = useCallback(async (): Promise<void> => {
    if (reverifyingRef.current || embed) return;
    reverifyingRef.current = true;
    try {
      await runOnlineSessionReverify({
        client,
        queryClient,
        snapshotOrigin,
        mountedRef,
        seededOfflineRef,
        refetchRef,
        setOfflineSnapshot,
      });
    } finally {
      reverifyingRef.current = false;
    }
  }, [client, embed, queryClient, snapshotOrigin]);

  useOnlineReverifyProbe(
    effectiveOfflineSnapshot,
    bootstrapIsSuccess,
    bootstrapIsError,
    bootstrapError,
    reverifyOnlineSession,
  );

  return { offlineSnapshot, effectiveOfflineSnapshot, reverifyOnlineSession };
}
