import { ignoreExpectedError } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys, type WhoAmIScopeResponse } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  resolveUserFacingError,
} from "@inkade/ui";
import { skipToken, useQuery, useQueryClient, type QueryKey } from "@tanstack/react-query";
import type React from "react";
import { Suspense, useCallback, useEffect, useRef, useState } from "react";
import { invalidateAllWorkspaceCaches, invalidateQueryKey, invalidateSessionCaches } from "../lib/query-invalidation.ts";
import { useEmbedConfig } from "../lib/embed-config.ts";
import { sessionConnectivityStore } from "../lib/session-connectivity-store.ts";
import type { CachedSessionSnapshot } from "../lib/session-snapshot.ts";
import { formatSyncLifecycleError } from "../lib/sync-runtime/web-session-fence.ts";
import { reconcileWebPersistedFenceOnBoot } from "../lib/sync-runtime/web-session-lifecycle.ts";
import {
  AuthBootstrapErrorShell,
  AuthDesktopOnboardingShell,
  AuthOfflineWorkspaceShell,
  isAuthRejection,
} from "./auth/AuthGateSupport.tsx";
// The auth forms pull `zod` + `react-hook-form`; keep them off the authenticated boot path.
const LazySignInView = lazyNamed(() => import("./auth/SignInView.tsx"), "SignInView");
const LazyFirstRunSetupView = lazyNamed(
  () => import("./auth/FirstRunSetupView.tsx"),
  "FirstRunSetupView",
);
import { AuthLoadingSkeleton } from "./auth/AuthLoadingSkeleton.tsx";
import { lazyNamed } from "../router/lazy-named.ts";
import {
  isTokenRevokedError,
  normalizeSessionBootWhoami,
  seedSessionBootCaches,
  sessionBootStatusToAuthError,
} from "./auth/auth-offline-helpers.ts";
import { useDesktopSidecarGate, useEmbedTicketExchange } from "./auth/useAuthBootstrapEffects.ts";
import {
  isInPlaceSessionExpiredError,
  useAuthOfflineFallback,
} from "./auth/useAuthOfflineFallback.ts";

function WhoamiErrorCard({
  error,
  onRetry,
  onSwitchAccount,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
  readonly onSwitchAccount?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isForbidden = error instanceof InkadeApiError && error.status === 403;
  const message = resolveUserFacingError(error).description;
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <Card
        className="w-full max-w-md"
        data-testid={isForbidden ? "auth-forbidden-card" : "auth-verify-error-card"}
      >
        <CardHeader>
          <CardTitle>{isForbidden ? t("auth.forbiddenTitle") : t("auth.sessionVerifyFailed")}</CardTitle>
          <CardDescription>{isForbidden ? t("auth.forbiddenDesc") : message}</CardDescription>
        </CardHeader>
        <CardPanel className="flex flex-wrap gap-2">
          <Button onClick={onRetry} size="sm" variant={isForbidden ? "outline" : "default"}>
            {t("common.retry")}
          </Button>
          {onSwitchAccount ? (
            <Button onClick={onSwitchAccount} size="sm" variant={isForbidden ? "default" : "outline"}>
              {t("invite.switchAccountAction")}
            </Button>
          ) : null}
        </CardPanel>
      </Card>
    </div>
  );
}

function AuthWhoamiFailureView({
  error,
  authMode,
  allowSignup,
  embed,
  ticketError,
  onAuthenticated,
  onRetry,
}: {
  readonly error: unknown;
  readonly authMode: string | undefined;
  readonly allowSignup: boolean;
  readonly embed: boolean;
  readonly ticketError: unknown;
  readonly onAuthenticated: () => void;
  readonly onRetry: () => void;
}): React.ReactElement {
  const [forceSignIn, setForceSignIn] = useState(false);
  const isForbidden = error instanceof InkadeApiError && error.status === 403;
  const isUnauthorized = error instanceof InkadeApiError && error.status === 401;
  if (isForbidden && !forceSignIn) {
    return (
      <WhoamiErrorCard
        error={error}
        onRetry={onRetry}
        onSwitchAccount={() => setForceSignIn(true)}
      />
    );
  }
  if (forceSignIn || isUnauthorized || authMode === "better-auth") {
    return (
      <Suspense fallback={<AuthLoadingSkeleton />}>
        <LazySignInView
          allowSignup={allowSignup}
          compact={embed}
          initialError={ticketError}
          onAuthenticated={onAuthenticated}
          preserveSessionOnRelogin={forceSignIn}
        />
      </Suspense>
    );
  }
  return (
    <WhoamiErrorCard
      error={error}
      onRetry={onRetry}
      onSwitchAccount={() => setForceSignIn(true)}
    />
  );
}

function isSameQueryKey(a: QueryKey, b: QueryKey): boolean {
  return a.length === b.length && a.every((part, idx) => part === b[idx]);
}

function useAuthGateState(
  isTauriDesktop: boolean,
  desktopReady: boolean,
  embed: boolean,
  exchangingTicket: boolean,
) {
  const queryClient = useQueryClient();
  const client = useInkadeClient();
  const connectionConfig = client.getConnectionConfig();
  const configuredBaseUrl = connectionConfig.baseUrl.trim();
  const snapshotOrigin =
    isTauriDesktop && configuredBaseUrl.length > 0 ? configuredBaseUrl : undefined;

  const isNavigatorOffline = typeof navigator !== "undefined" && navigator.onLine === false;
  const offlineSnapshotState = useState<CachedSessionSnapshot | null>(null);
  const offlineEnabledBlock = offlineSnapshotState[0] !== null;

  const sessionBootQuery = useQuery({
    queryKey: inkadeQueryKeys.sessionBoot(),
    queryFn: async () => {
      const boot = await client.bootstrap.sessionBoot();
      seedSessionBootCaches(queryClient, boot);
      return boot;
    },
    enabled: desktopReady && !exchangingTicket && !offlineEnabledBlock,
    retry: (failureCount, error) => {
      if (isNavigatorOffline) return false;
      if (error instanceof InkadeApiError && error.status === 403) return false;
      return failureCount < 1;
    },
  });

  const cachedWhoamiQuery = useQuery<WhoAmIScopeResponse>({
    queryKey: inkadeQueryKeys.whoami(),
    queryFn: skipToken,
  });

  useEffect(() => {
    const whoamiKey = inkadeQueryKeys.whoami();
    const bootstrapKey = inkadeQueryKeys.bootstrap();
    const sessionBootKey = inkadeQueryKeys.sessionBoot();
    return queryClient.getQueryCache().subscribe((event) => {
      if (event.type !== "updated" || event.action?.type !== "invalidate") return;
      const key = event.query.queryKey as QueryKey;
      if (!isSameQueryKey(key, whoamiKey) && !isSameQueryKey(key, bootstrapKey)) return;
      const bootQuery = queryClient.getQueryCache().find({ queryKey: sessionBootKey });
      if (bootQuery && bootQuery.state.fetchStatus !== "fetching") {
        // Cut /api/v1/session/boot 403 -> resource_forbidden -> invalidate(whoami) -> invalidate(sessionBoot) loop.
        const isBootHttp403 =
          bootQuery.state.status === "error" &&
          bootQuery.state.error instanceof InkadeApiError &&
          bootQuery.state.error.status === 403;
        const isBootForbidden =
          bootQuery.state.data !== undefined &&
          typeof bootQuery.state.data === "object" &&
          bootQuery.state.data !== null &&
          "authenticated" in bootQuery.state.data &&
          (bootQuery.state.data as { readonly authenticated?: unknown; readonly authStatus?: unknown }).authenticated === false &&
          (bootQuery.state.data as { readonly authenticated?: unknown; readonly authStatus?: unknown }).authStatus === "forbidden";
        if (isBootHttp403 || isBootForbidden) return;
        void invalidateQueryKey(queryClient, sessionBootKey);
      }
    });
  }, [queryClient]);

  const refetchQueries = useCallback(() => {
    void sessionBootQuery.refetch();
  }, [sessionBootQuery]);

  const bootData = sessionBootQuery.data;
  const priorCachedWhoami =
    cachedWhoamiQuery.data ?? queryClient.getQueryData<WhoAmIScopeResponse>(inkadeQueryKeys.whoami());
  const sessionBootHttpAuthRejection =
    sessionBootQuery.isError && isAuthRejection(sessionBootQuery.error);
  const derivedBootAuthError =
    bootData && !bootData.authenticated
      ? sessionBootStatusToAuthError(bootData.authStatus)
      : sessionBootHttpAuthRejection
        ? sessionBootQuery.error
        : undefined;
  const resolvedWhoamiData =
    bootData?.authenticated === true
      ? normalizeSessionBootWhoami(bootData)
      : bootData &&
          !bootData.authenticated &&
          bootData.authStatus === "session_expired" &&
          priorCachedWhoami !== undefined
        ? priorCachedWhoami
        : sessionBootHttpAuthRejection &&
            isInPlaceSessionExpiredError(sessionBootQuery.error) &&
            priorCachedWhoami !== undefined
          ? priorCachedWhoami
          : undefined;

  const { effectiveOfflineSnapshot, reverifyOnlineSession } =
    useAuthOfflineFallback({
      client,
      queryClient,
      embed,
      activeWorkspaceId: connectionConfig.workspaceId ?? null,
      snapshotOrigin,
      bootstrapData: bootData?.bootstrap,
      bootstrapError: sessionBootQuery.error,
      bootstrapIsError: sessionBootQuery.isError,
      whoamiData: resolvedWhoamiData,
      whoamiError: derivedBootAuthError,
      whoamiIsError: derivedBootAuthError !== undefined,
      onRefetchQueries: refetchQueries,
      offlineSnapshotState,
    });

  return {
    sessionBootQuery,
    derivedBootAuthError,
    resolvedWhoamiData,
    effectiveOfflineSnapshot,
    reverifyOnlineSession,
    isNavigatorOffline,
  };
}

function useSyncSqliteWorkerPrewarm(params: {
  readonly desktopReady: boolean;
  readonly embed: boolean;
  readonly exchangingTicket: boolean;
  readonly isNavigatorOffline: boolean;
  readonly fetchStatus: "fetching" | "paused" | "idle";
  readonly shouldDispose: boolean;
}): void {
  const { desktopReady, embed, exchangingTicket, isNavigatorOffline, fetchStatus, shouldDispose } =
    params;
  const prewarmRequestedRef = useRef(false);
  const prewarmEpochRef = useRef(0);
  const prewarmModuleRef = useRef<typeof import("../lib/sync-runtime/worker-prewarm.ts") | null>(
    null,
  );

  useEffect(() => {
    if (embed || shouldDispose) {
      prewarmEpochRef.current += 1;
      prewarmRequestedRef.current = false;
      prewarmModuleRef.current?.disposePrewarmedSyncSqliteWorker();
      return;
    }
    const shouldPrewarm =
      desktopReady && !exchangingTicket && !isNavigatorOffline && fetchStatus === "fetching";
    if (!shouldPrewarm || prewarmRequestedRef.current) {
      return;
    }
    prewarmRequestedRef.current = true;
    const epoch = ++prewarmEpochRef.current;
    void import("../lib/sync-runtime/worker-prewarm.ts")
      .then((mod) => {
        prewarmModuleRef.current = mod;
        if (prewarmEpochRef.current !== epoch) {
          if (!prewarmRequestedRef.current) {
            mod.disposePrewarmedSyncSqliteWorker();
          }
          return;
        }
        mod.prewarmSyncSqliteWorker();
      })
      .catch((err: unknown) => {
        ignoreExpectedError(err, "network_offline");
        if (prewarmEpochRef.current === epoch) {
          prewarmRequestedRef.current = false;
        }
      });
  }, [desktopReady, embed, exchangingTicket, fetchStatus, isNavigatorOffline, shouldDispose]);

  useEffect(() => {
    return () => {
      prewarmEpochRef.current += 1;
      prewarmRequestedRef.current = false;
      prewarmModuleRef.current?.disposePrewarmedSyncSqliteWorker();
    };
  }, []);
}

export function AuthGate({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const queryClient = useQueryClient();
  const embedConfig = useEmbedConfig();
  useEffect(() => {
    if (embedConfig.embed) return;
    void reconcileWebPersistedFenceOnBoot().catch((error: unknown) => {
      sessionConnectivityStore.setSyncPurgeError(formatSyncLifecycleError(error));
    });
  }, [embedConfig.embed]);
  const { isTauriDesktop, desktopGate, markReady } = useDesktopSidecarGate();
  const { exchangingTicket, ticketError, clearTicketError } = useEmbedTicketExchange(
    embedConfig.embedTicket ?? null,
    queryClient,
  );
  const {
    sessionBootQuery,
    derivedBootAuthError,
    resolvedWhoamiData,
    effectiveOfflineSnapshot,
    reverifyOnlineSession,
    isNavigatorOffline,
  } = useAuthGateState(
    isTauriDesktop,
    desktopGate.kind === "ready",
    embedConfig.embed,
    exchangingTicket,
  );
  const prewarmBootData = sessionBootQuery.data;
  useSyncSqliteWorkerPrewarm({
    desktopReady: desktopGate.kind === "ready",
    embed: embedConfig.embed,
    exchangingTicket,
    isNavigatorOffline,
    fetchStatus: sessionBootQuery.fetchStatus,
    shouldDispose:
      embedConfig.embed ||
      desktopGate.kind === "needs_onboarding" ||
      sessionBootQuery.isError ||
      derivedBootAuthError !== undefined ||
      (prewarmBootData !== undefined &&
        (!prewarmBootData.authenticated || !prewarmBootData.bootstrap.initialized)),
  });

  if (desktopGate.kind === "checking") return <AuthLoadingSkeleton />;
  if (desktopGate.kind === "needs_onboarding") {
    return (
      <AuthDesktopOnboardingShell
        initialError={desktopGate.error}
        initialMode={desktopGate.initialMode}
        onReady={async () => {
          markReady();
          await invalidateAllWorkspaceCaches(queryClient);
        }}
      />
    );
  }
  if ((sessionBootQuery.isPending || exchangingTicket) && !effectiveOfflineSnapshot) {
    return <AuthLoadingSkeleton />;
  }
  if (effectiveOfflineSnapshot) {
    if (queryClient.getQueryData(inkadeQueryKeys.whoami()) === undefined) {
      return <AuthLoadingSkeleton />;
    }
    return (
      <AuthOfflineWorkspaceShell
        embed={embedConfig.embed}
        onRetryOnline={reverifyOnlineSession}
      >
        {children}
      </AuthOfflineWorkspaceShell>
    );
  }
  if (sessionBootQuery.isError || !sessionBootQuery.data) {
    if (sessionBootQuery.isError && isAuthRejection(sessionBootQuery.error)) {
      if (
        resolvedWhoamiData !== undefined &&
        isInPlaceSessionExpiredError(sessionBootQuery.error)
      ) {
        return (
          <AuthOfflineWorkspaceShell
            embed={embedConfig.embed}
            onRetryOnline={reverifyOnlineSession}
          >
            {children}
          </AuthOfflineWorkspaceShell>
        );
      }
      return (
        <AuthWhoamiFailureView
          allowSignup={true}
          authMode={undefined}
          embed={embedConfig.embed}
          error={sessionBootQuery.error}
          onAuthenticated={() => {
            clearTicketError();
            sessionConnectivityStore.resetAfterRelogin();
            void invalidateSessionCaches(queryClient, { boot: true, whoami: true });
          }}
          onRetry={() => void sessionBootQuery.refetch()}
          ticketError={ticketError}
        />
      );
    }
    return (
      <AuthBootstrapErrorShell
        error={sessionBootQuery.error}
        isTauriDesktop={isTauriDesktop}
        onRemoteConnected={() => invalidateAllWorkspaceCaches(queryClient)}
        onRetry={() => void sessionBootQuery.refetch()}
      />
    );
  }

  const bootData = sessionBootQuery.data;
  if (!bootData.authenticated && derivedBootAuthError !== undefined) {
    if (!bootData.bootstrap.initialized && !isTokenRevokedError(derivedBootAuthError)) {
      return (
        <Suspense fallback={<AuthLoadingSkeleton />}>
          <LazyFirstRunSetupView
            onComplete={() => {
              void invalidateSessionCaches(queryClient, { boot: true, bootstrap: true, whoami: true });
            }}
          />
        </Suspense>
      );
    }
    if (
      resolvedWhoamiData !== undefined &&
      isInPlaceSessionExpiredError(derivedBootAuthError)
    ) {
      return (
        <AuthOfflineWorkspaceShell
          embed={embedConfig.embed}
          onRetryOnline={reverifyOnlineSession}
        >
          {children}
        </AuthOfflineWorkspaceShell>
      );
    }
    return (
      <AuthWhoamiFailureView
        allowSignup={bootData.bootstrap.allowSignup ?? true}
        authMode={bootData.bootstrap.authMode}
        embed={embedConfig.embed}
        error={derivedBootAuthError}
        onAuthenticated={() => {
          clearTicketError();
          sessionConnectivityStore.resetAfterRelogin();
          void invalidateSessionCaches(queryClient, { boot: true, whoami: true });
        }}
        onRetry={() => void sessionBootQuery.refetch()}
        ticketError={ticketError}
      />
    );
  }

  return (
    <AuthOfflineWorkspaceShell
      embed={embedConfig.embed}
      onRetryOnline={reverifyOnlineSession}
    >
      {children}
    </AuthOfflineWorkspaceShell>
  );
}
