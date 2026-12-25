import { useInkadeTranslation } from "@inkade/i18n";
import {
  InkadeApiError,
  inkadeQueryKeys,
  isInkadeApiError,
  type BootstrapResponse,
  type InkadeClient,
  type WhoAmIScopeResponse,
} from "@inkade/sdk";
import type { SessionIdentity } from "@inkade/client-runtime/controllers";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { setActiveWorkspaceId } from "../../lib/api.ts";
import { sessionConnectivityStore } from "../../lib/session-connectivity-store.ts";
import { performForcedSessionWipe } from "../../lib/sync-runtime/session-exit-guard.ts";
import {
  formatSyncLifecycleError,
  resolveCurrentWebSessionIdentity,
} from "../../lib/sync-runtime/web-session-fence.ts";
import {
  ensureWebSessionController,
  handleWebAuthLifecycleEvent,
  setWebSessionQueryClient,
  syncWebSessionIdentity,
} from "../../lib/sync-runtime/web-session-lifecycle.ts";
import {
  clearCachedSessionSnapshot,
  readCachedSessionSnapshot,
  writeCachedSessionSnapshot,
  type CachedSessionSnapshot,
} from "../../lib/session-snapshot.ts";
import { isAuthRejection, isUnreachableServerError } from "./AuthGateSupport.tsx";
import {
  extractAuthReason,
  isInPlaceSessionExpiredError,
  isTokenRevokedError,
  normalizeSessionBootWhoami,
  reconcileForbiddenAccessLocalState,
  seedSessionBootCaches,
  sessionBootStatusToAuthError,
  useNavigatorOnlineConnectivitySync,
} from "./auth-offline-helpers.ts";
import { useEventDrivenWhoamiRevalidation } from "./useAuthWhoamiRevalidation.ts";

export { isInPlaceSessionExpiredError };

export interface UseAuthOfflineFallbackParams {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly embed: boolean;
  readonly activeWorkspaceId: string | null;
  readonly snapshotOrigin: string | undefined;
  readonly bootstrapData: BootstrapResponse | undefined;
  readonly bootstrapError: unknown;
  readonly bootstrapIsError: boolean;
  readonly whoamiData: WhoAmIScopeResponse | undefined;
  readonly whoamiError: unknown;
  readonly whoamiIsError: boolean;
  readonly onRefetchQueries: () => void;
  readonly offlineSnapshotState?: readonly [
    CachedSessionSnapshot | null,
    React.Dispatch<React.SetStateAction<CachedSessionSnapshot | null>>,
  ] | undefined;
}

function useOnlineReverifyProbe(
  effectiveOfflineSnapshot: CachedSessionSnapshot | null,
  reverifyOnlineSession: () => Promise<void>,
): void {
  useEffect(() => {
    if (!effectiveOfflineSnapshot || typeof window === "undefined") return;
    const probeIfVisible = (): void => {
      if (!sessionConnectivityStore.getState().navigatorOnline) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      if (sessionConnectivityStore.getState().syncAuthAction !== null) return;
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
  }, [effectiveOfflineSnapshot, reverifyOnlineSession]);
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
    sessionConnectivityStore.setAuthOfflineFallback(Boolean(effectiveOfflineSnapshot));
    return () => {
      sessionConnectivityStore.setAuthOfflineFallback(false);
    };
  }, [effectiveOfflineSnapshot, queryClient]);

  useEffect(() => {
    if (embed) {
      seededOfflineRef.current = false;
      setOfflineSnapshot(null);
      return;
    }
    if (!shouldTryOfflineCache) return;
    const snapshot = readCachedSessionSnapshot(snapshotOrigin);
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

function isCapturedSessionCurrent(capturedGeneration: number, capturedIdentity: SessionIdentity): boolean {
  const controller = ensureWebSessionController();
  if (controller.getGeneration() !== capturedGeneration) return false;
  const current = controller.getSnapshot().identity;
  if (!current || current.accountId === "local-session") return true;
  return (
    current.endpoint === capturedIdentity.endpoint &&
    current.accountId === capturedIdentity.accountId &&
    current.sessionId === capturedIdentity.sessionId
  );
}

async function runForcedRevocationCleanup(
  identity: SessionIdentity,
  generation: number,
  error: unknown,
  purgeFallbackMessage: string,
): Promise<boolean> {
  try {
    const outcome = await performForcedSessionWipe("token_revoked", { identity, generation });
    if (!outcome.handled) return false;
    if (outcome.retryRequired || !outcome.localCleared) {
      sessionConnectivityStore.setSyncPurgeError(
        outcome.localError ?? purgeFallbackMessage,
      );
    }
    return true;
  } catch (wipeErr) {
    console.warn("[useAuthOfflineFallback] forced revocation cleanup failed", wipeErr, error);
    sessionConnectivityStore.setSyncPurgeError(formatSyncLifecycleError(wipeErr));
    return true;
  }
}

async function reportNonRevocationAuthEvent(
  event: Parameters<typeof handleWebAuthLifecycleEvent>[0],
): Promise<boolean> {
  try {
    const outcome = await handleWebAuthLifecycleEvent(event);
    return outcome.handled;
  } catch (lifecycleErr) {
    console.warn("[useAuthOfflineFallback] auth event reconciliation failed", lifecycleErr);
    return false;
  }
}

async function runOnlineSessionReverify(options: {
  readonly client: InkadeClient;
  readonly queryClient: QueryClient;
  readonly snapshotOrigin: string | undefined;
  readonly mountedRef: React.RefObject<boolean>;
  readonly seededOfflineRef: React.RefObject<boolean>;
  readonly refetchRef: React.RefObject<() => void>;
  readonly setOfflineSnapshot: React.Dispatch<React.SetStateAction<CachedSessionSnapshot | null>>;
  readonly purgeFallbackMessage: string;
}): Promise<void> {
  const {
    client,
    queryClient,
    snapshotOrigin,
    mountedRef,
    seededOfflineRef,
    refetchRef,
    setOfflineSnapshot,
    purgeFallbackMessage,
  } = options;
  const cachedSnapshot = readCachedSessionSnapshot(snapshotOrigin);
  const capturedIdentity = resolveCurrentWebSessionIdentity({ client, snapshot: cachedSnapshot });
  const capturedGeneration = ensureWebSessionController().getGeneration();
  try {
    const boot = await client.bootstrap.sessionBoot();
    if (!mountedRef.current || !isCapturedSessionCurrent(capturedGeneration, capturedIdentity)) return;
    if (boot.authStatus === "token_revoked") {
      const revokedErr = sessionBootStatusToAuthError("token_revoked");
      const handled = await runForcedRevocationCleanup(
        capturedIdentity,
        capturedGeneration,
        revokedErr,
        purgeFallbackMessage,
      );
      if (!mountedRef.current || !handled) return;
      sessionConnectivityStore.setSyncAuthAction({
        kind: "token_revoked",
        ...extractAuthReason(revokedErr),
      });
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      setActiveWorkspaceId(null);
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.bootstrap() });
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.spacesPrefix() });
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      queryClient.setQueryData(inkadeQueryKeys.sessionBoot(), boot);
      setOfflineSnapshot(null);
      return;
    }
    if (!boot.bootstrap.initialized) {
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      queryClient.setQueryData(inkadeQueryKeys.bootstrap(), boot.bootstrap);
      queryClient.setQueryData(inkadeQueryKeys.sessionBoot(), boot);
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.spacesPrefix() });
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      setOfflineSnapshot(null);
      return;
    }
    if (!boot.authenticated || boot.authStatus !== "authenticated") {
      const authErr = sessionBootStatusToAuthError(boot.authStatus);
      if (isInPlaceSessionExpiredError(authErr) && queryClient.getQueryData(inkadeQueryKeys.whoami()) !== undefined) {
        const handled = await reportNonRevocationAuthEvent({
          kind: "session_expired",
          status: 401,
          code: authErr.code,
          message: extractAuthReason(authErr).reason,
          identity: capturedIdentity,
          generation: capturedGeneration,
        });
        if (!mountedRef.current || !handled) return;
        seededOfflineRef.current = false;
        clearCachedSessionSnapshot(snapshotOrigin);
        setOfflineSnapshot(null);
        sessionConnectivityStore.setSyncAuthAction({
          kind: "session_expired",
          ...extractAuthReason(authErr),
        });
        queryClient.setQueryData(inkadeQueryKeys.sessionBoot(), boot);
        return;
      }
      if (boot.authStatus === "forbidden") {
        // session/boot itself is an unauthenticated entry denial: reconcile local caches without
        // emitting resource_forbidden -> invalidate(whoami) -> invalidate(sessionBoot) self-loop.
        setActiveWorkspaceId(null);
      } else if (!isCapturedSessionCurrent(capturedGeneration, capturedIdentity)) {
        return;
      }
      seededOfflineRef.current = false;
      reconcileForbiddenAccessLocalState(snapshotOrigin, queryClient);
      queryClient.setQueryData(inkadeQueryKeys.bootstrap(), boot.bootstrap);
      queryClient.setQueryData(inkadeQueryKeys.sessionBoot(), boot);
      setOfflineSnapshot(null);
      return;
    }
    const freshBootstrap = boot.bootstrap;
    const freshWhoami = normalizeSessionBootWhoami(boot);
    seededOfflineRef.current = false;
    writeCachedSessionSnapshot(freshBootstrap, freshWhoami, snapshotOrigin);
    syncWebSessionIdentity(resolveCurrentWebSessionIdentity({ client, whoami: freshWhoami }));
    seedSessionBootCaches(queryClient, boot);
    queryClient.setQueryData(inkadeQueryKeys.sessionBoot(), boot);
    setOfflineSnapshot(null);
    sessionConnectivityStore.resetAfterRelogin();
  } catch (err) {
    if (!mountedRef.current || !isCapturedSessionCurrent(capturedGeneration, capturedIdentity)) return;
    if (isInPlaceSessionExpiredError(err) && queryClient.getQueryData(inkadeQueryKeys.whoami()) !== undefined) {
      const handled = await reportNonRevocationAuthEvent({
        kind: "session_expired",
        status: 401,
        code: isInkadeApiError(err) ? err.code : undefined,
        message: extractAuthReason(err).reason,
        identity: capturedIdentity,
        generation: capturedGeneration,
      });
      if (!mountedRef.current || !handled) return;
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      setOfflineSnapshot(null);
      sessionConnectivityStore.setSyncAuthAction({ kind: "session_expired", ...extractAuthReason(err) });
      refetchRef.current();
      return;
    }
    if (isAuthRejection(err) || !isUnreachableServerError(err)) {
      if (isTokenRevokedError(err)) {
        const handled = await runForcedRevocationCleanup(
          capturedIdentity,
          capturedGeneration,
          err,
          purgeFallbackMessage,
        );
        if (!mountedRef.current || !handled) return;
        sessionConnectivityStore.setSyncAuthAction({ kind: "token_revoked", ...extractAuthReason(err) });
      } else if (isInkadeApiError(err) && err.status === 403) {
        // Stop on entry-point 403 instead of looping invalidate(whoami) -> refetch(sessionBoot).
        seededOfflineRef.current = false;
        reconcileForbiddenAccessLocalState(snapshotOrigin, queryClient);
        setOfflineSnapshot(null);
        return;
      } else if (!isCapturedSessionCurrent(capturedGeneration, capturedIdentity)) {
        return;
      }
      seededOfflineRef.current = false;
      reconcileForbiddenAccessLocalState(snapshotOrigin, queryClient);
      queryClient.removeQueries({ queryKey: inkadeQueryKeys.sessionBoot() });
      setOfflineSnapshot(null);
      refetchRef.current();
    }
  }
}

function useSyncAuthSnapshotEffect(options: {
  readonly client: InkadeClient;
  readonly activeWorkspaceId: string | null;
  readonly snapshotOrigin: string | undefined;
  readonly bootstrapData: BootstrapResponse | undefined;
  readonly bootstrapError: unknown;
  readonly bootstrapIsError: boolean;
  readonly whoamiData: WhoAmIScopeResponse | undefined;
  readonly whoamiError: unknown;
  readonly whoamiIsError: boolean;
  readonly offlineSnapshot: CachedSessionSnapshot | null;
  readonly queryClient: QueryClient;
  readonly seededOfflineRef: React.RefObject<boolean>;
  readonly setOfflineSnapshot: React.Dispatch<React.SetStateAction<CachedSessionSnapshot | null>>;
  readonly purgeFallbackMessage: string;
}): void {
  const {
    client,
    activeWorkspaceId,
    snapshotOrigin,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    queryClient,
    whoamiData,
    whoamiError,
    whoamiIsError,
    offlineSnapshot,
    seededOfflineRef,
    setOfflineSnapshot,
    purgeFallbackMessage,
  } = options;
  const boundSessionRef = useRef<{
    readonly identity: SessionIdentity;
    readonly generation: number;
  } | null>(null);

  useEffect(() => {
    let effectActive = true;
    setWebSessionQueryClient(queryClient);
    if (activeWorkspaceId && offlineSnapshot && offlineSnapshot.whoami.workspaceId !== activeWorkspaceId) {
      seededOfflineRef.current = false;
      setOfflineSnapshot(null);
    }
    if (!seededOfflineRef.current && !bootstrapIsError && bootstrapData && whoamiData && !whoamiIsError) {
      writeCachedSessionSnapshot(bootstrapData, whoamiData, snapshotOrigin);
      const nextIdentity = resolveCurrentWebSessionIdentity({ client, whoami: whoamiData });
      const controller = syncWebSessionIdentity(nextIdentity);
      boundSessionRef.current = { identity: nextIdentity, generation: controller.getGeneration() };
      setOfflineSnapshot(null);
      sessionConnectivityStore.setServerUnreachable(false);
    }
    if (bootstrapIsError && bootstrapError && !isUnreachableServerError(bootstrapError)) {
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot(snapshotOrigin);
      setOfflineSnapshot(null);
    }
    if (whoamiIsError && whoamiError && isAuthRejection(whoamiError)) {
      const priorSnapshot = readCachedSessionSnapshot(snapshotOrigin);
      const fallbackIdentity = resolveCurrentWebSessionIdentity({
        client,
        whoami: whoamiData ?? undefined,
        snapshot: priorSnapshot,
      });
      const eventTarget = boundSessionRef.current ?? {
        identity: fallbackIdentity,
        generation: ensureWebSessionController().getGeneration(),
      };
      if (!isCapturedSessionCurrent(eventTarget.generation, eventTarget.identity)) {
        return () => {
          effectActive = false;
        };
      }

      if (isTokenRevokedError(whoamiError)) {
        void (async () => {
          const handled = await runForcedRevocationCleanup(
            eventTarget.identity,
            eventTarget.generation,
            whoamiError,
            purgeFallbackMessage,
          );
          if (!effectActive || !handled) return;
          seededOfflineRef.current = false;
          setOfflineSnapshot(null);
          clearCachedSessionSnapshot(snapshotOrigin);
          setActiveWorkspaceId(null);
          sessionConnectivityStore.setSyncAuthAction({
            kind: "token_revoked",
            ...extractAuthReason(whoamiError),
          });
        })();
        return () => {
          effectActive = false;
        };
      }

      if (whoamiError instanceof InkadeApiError && whoamiError.status === 403) {
        if (bootstrapIsError && isInkadeApiError(bootstrapError) && bootstrapError.status === 403) {
          // Entry-point /api/v1/session/boot 403 has no established session: reconcile local auth
          // state directly so we never emit resource_forbidden -> invalidate(whoami) loop.
          seededOfflineRef.current = false;
          setOfflineSnapshot(null);
          reconcileForbiddenAccessLocalState(snapshotOrigin, queryClient);
          setActiveWorkspaceId(null);
          return () => {
            effectActive = false;
          };
        }
        void (async () => {
          const handled = await reportNonRevocationAuthEvent({
            kind: "resource_forbidden",
            status: 403,
            code: whoamiError.code,
            message: whoamiError.message,
            resourceType: "workspace",
            ...(activeWorkspaceId ? { resourceId: activeWorkspaceId } : {}),
            identity: eventTarget.identity,
            generation: eventTarget.generation,
          });
          if (!effectActive || !handled) return;
          seededOfflineRef.current = false;
          setOfflineSnapshot(null);
          reconcileForbiddenAccessLocalState(snapshotOrigin, queryClient);
          setActiveWorkspaceId(null);
        })();
        return () => {
          effectActive = false;
        };
      }

      if (isInPlaceSessionExpiredError(whoamiError) && whoamiData !== undefined) {
        void (async () => {
          const handled = await reportNonRevocationAuthEvent({
            kind: "session_expired",
            status: 401,
            ...(isInkadeApiError(whoamiError)
              ? { code: whoamiError.code, message: whoamiError.message }
              : {}),
            identity: eventTarget.identity,
            generation: eventTarget.generation,
          });
          if (!effectActive || !handled) return;
          seededOfflineRef.current = false;
          setOfflineSnapshot(null);
          clearCachedSessionSnapshot(snapshotOrigin);
          sessionConnectivityStore.setSyncAuthAction({
            kind: "session_expired",
            ...extractAuthReason(whoamiError),
          });
        })();
      } else {
        seededOfflineRef.current = false;
        setOfflineSnapshot(null);
        clearCachedSessionSnapshot(snapshotOrigin);
      }
    }
    return () => {
      effectActive = false;
    };
  }, [
    activeWorkspaceId,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    client,
    offlineSnapshot,
    queryClient,
    seededOfflineRef,
    setOfflineSnapshot,
    purgeFallbackMessage,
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
  const { t } = useInkadeTranslation();
  const purgeFallbackMessage = t("auth.revokedSessionPurgeFailed");
  const {
    client,
    queryClient,
    embed,
    activeWorkspaceId,
    snapshotOrigin,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    whoamiData,
    whoamiError,
    whoamiIsError,
    onRefetchQueries,
    offlineSnapshotState,
  } = params;

  useNavigatorOnlineConnectivitySync();
  useEventDrivenWhoamiRevalidation(queryClient, activeWorkspaceId, embed);

  const internalOfflineSnapshotState = useState<CachedSessionSnapshot | null>(null);
  const [offlineSnapshot, setOfflineSnapshot] =
    offlineSnapshotState ?? internalOfflineSnapshotState;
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
    client,
    activeWorkspaceId,
    snapshotOrigin,
    bootstrapData,
    bootstrapError,
    bootstrapIsError,
    whoamiData,
    whoamiError,
    whoamiIsError,
    offlineSnapshot,
    queryClient,
    seededOfflineRef,
    setOfflineSnapshot,
    purgeFallbackMessage,
  });

  const shouldTryOfflineCache =
    (bootstrapIsError && isUnreachableServerError(bootstrapError)) ||
    (whoamiIsError && isUnreachableServerError(whoamiError));

  const synchronousOfflineSnapshot: CachedSessionSnapshot | null =
    !embed && shouldTryOfflineCache
      ? (offlineSnapshot ?? readCachedSessionSnapshot(snapshotOrigin))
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
        purgeFallbackMessage,
      });
    } finally {
      reverifyingRef.current = false;
    }
  }, [client, embed, purgeFallbackMessage, queryClient, setOfflineSnapshot, snapshotOrigin]);

  useOnlineReverifyProbe(effectiveOfflineSnapshot, reverifyOnlineSession);

  return { offlineSnapshot, effectiveOfflineSnapshot, reverifyOnlineSession };
}
