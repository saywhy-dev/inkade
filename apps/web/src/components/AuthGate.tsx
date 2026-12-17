import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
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
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { Suspense, useCallback, useEffect, useState } from "react";
import { useEmbedConfig } from "../lib/embed-config.ts";
import { sessionConnectivityStore } from "../lib/session-connectivity-store.ts";
import { formatSyncLifecycleError } from "../lib/sync-runtime/web-session-fence.ts";
import { reconcileWebPersistedFenceOnBoot } from "../lib/sync-runtime/web-session-lifecycle.ts";
import {
  AuthBootstrapErrorShell,
  AuthDesktopOnboardingShell,
  AuthOfflineWorkspaceShell,
} from "./auth/AuthGateSupport.tsx";
// The auth forms pull `zod` + `react-hook-form`; keep them off the authenticated boot path.
const LazySignInView = lazyNamed(() => import("./auth/SignInView.tsx"), "SignInView");
const LazyFirstRunSetupView = lazyNamed(
  () => import("./auth/FirstRunSetupView.tsx"),
  "FirstRunSetupView",
);
import { AuthLoadingSkeleton } from "./auth/AuthLoadingSkeleton.tsx";
import { lazyNamed } from "../router/lazy-named.ts";
import { useDesktopSidecarGate, useEmbedTicketExchange } from "./auth/useAuthBootstrapEffects.ts";
import {
  isInPlaceSessionExpiredError,
  useAuthOfflineFallback,
} from "./auth/useAuthOfflineFallback.ts";

function WhoamiErrorCard({
  error,
  onRetry,
}: {
  readonly error: unknown;
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const message = resolveUserFacingError(error).description;
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <Card className="w-full max-w-md">
        <CardHeader>
          <CardTitle>{t("auth.sessionVerifyFailed")}</CardTitle>
          <CardDescription>{message}</CardDescription>
        </CardHeader>
        <CardPanel>
          <Button onClick={onRetry}>{t("common.retry")}</Button>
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
  readonly ticketError: string | null;
  readonly onAuthenticated: () => void;
  readonly onRetry: () => void;
}): React.ReactElement {
  const isUnauthorized = error instanceof InkadeApiError && error.status === 401;
  if (isUnauthorized || authMode === "better-auth") {
    return (
      <Suspense fallback={<AuthLoadingSkeleton />}>
        <LazySignInView
          allowSignup={allowSignup}
          compact={embed}
          initialError={ticketError}
          onAuthenticated={onAuthenticated}
        />
      </Suspense>
    );
  }
  return <WhoamiErrorCard error={error} onRetry={onRetry} />;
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

  const bootstrapQuery = useQuery({
    queryKey: inkadeQueryKeys.bootstrap(),
    queryFn: () => client.bootstrap.status(),
    enabled: desktopReady,
    retry: isNavigatorOffline ? 0 : 1,
  });

  const [offlineEnabledBlock, setOfflineEnabledBlock] = useState(false);

  const whoamiQuery = useQuery({
    queryKey: inkadeQueryKeys.whoami(),
    queryFn: () => client.auth.whoami(),
    enabled:
      desktopReady &&
      Boolean(bootstrapQuery.data?.initialized) &&
      !exchangingTicket &&
      !offlineEnabledBlock,
    retry: false,
  });

  const refetchQueries = useCallback(() => {
    void bootstrapQuery.refetch();
    void whoamiQuery.refetch();
  }, [bootstrapQuery, whoamiQuery]);

  const { offlineSnapshot, effectiveOfflineSnapshot, reverifyOnlineSession } =
    useAuthOfflineFallback({
      client,
      queryClient,
      embed,
      activeWorkspaceId: connectionConfig.workspaceId ?? null,
      snapshotOrigin,
      bootstrapData: bootstrapQuery.data,
      bootstrapError: bootstrapQuery.error,
      bootstrapIsError: bootstrapQuery.isError,
      whoamiData: whoamiQuery.data,
      whoamiError: whoamiQuery.error,
      whoamiIsError: whoamiQuery.isError,
      onRefetchQueries: refetchQueries,
    });

  useEffect(() => {
    setOfflineEnabledBlock(offlineSnapshot !== null);
  }, [offlineSnapshot]);

  return { bootstrapQuery, whoamiQuery, effectiveOfflineSnapshot, reverifyOnlineSession };
}

export function AuthGate({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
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
    t("auth.authFailed"),
  );
  const { bootstrapQuery, whoamiQuery, effectiveOfflineSnapshot, reverifyOnlineSession } =
    useAuthGateState(
      isTauriDesktop,
      desktopGate.kind === "ready",
      embedConfig.embed,
      exchangingTicket,
    );

  if (desktopGate.kind === "checking") return <AuthLoadingSkeleton />;
  if (desktopGate.kind === "needs_onboarding") {
    return (
      <AuthDesktopOnboardingShell
        initialError={desktopGate.error}
        initialMode={desktopGate.initialMode}
        onReady={async () => {
          markReady();
          await queryClient.invalidateQueries();
        }}
      />
    );
  }
  if ((bootstrapQuery.isPending || exchangingTicket) && !effectiveOfflineSnapshot) {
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
  if (bootstrapQuery.isError || !bootstrapQuery.data) {
    return (
      <AuthBootstrapErrorShell
        error={bootstrapQuery.error}
        isTauriDesktop={isTauriDesktop}
        onRemoteConnected={() => queryClient.invalidateQueries()}
        onRetry={() => void bootstrapQuery.refetch()}
      />
    );
  }
  if (!bootstrapQuery.data.initialized) {
    return (
      <Suspense fallback={<AuthLoadingSkeleton />}>
        <LazyFirstRunSetupView
          onComplete={() => {
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.bootstrap() });
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
          }}
        />
      </Suspense>
    );
  }
  if (whoamiQuery.isPending) return <AuthLoadingSkeleton />;
  if (whoamiQuery.isError) {
    if (whoamiQuery.data !== undefined && isInPlaceSessionExpiredError(whoamiQuery.error)) {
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
        allowSignup={bootstrapQuery.data.allowSignup ?? true}
        authMode={bootstrapQuery.data.authMode}
        embed={embedConfig.embed}
        error={whoamiQuery.error}
        onAuthenticated={() => {
          clearTicketError();
          sessionConnectivityStore.resetAfterRelogin();
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
        }}
        onRetry={() => void whoamiQuery.refetch()}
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
