import { useInkadeTranslation } from "@inkade/i18n";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { InkadeApiError, inkadeQueryKeys, isLikelyNetworkError } from "@inkade/sdk";
import { inkadeQueries, useInkadeClient } from "@inkade/sdk/react";
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@inkade/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { DesktopModeOnboarding } from "../features/desktop/DesktopModeOnboarding.tsx";
import {
  getEffectiveServerBaseUrl,
  getInkadeClient,
  setEmbedAccessToken,
  setEmbedSessionId,
} from "../lib/api.ts";
import {
  applyRemoteDesktopConnection,
  bootstrapDesktopSidecarIfNeeded,
  readDesktopDataDirPreference,
  readDesktopModePreference,
  type DesktopWorkspaceMode,
} from "../lib/desktop-runtime.ts";
import { consumeEmbedTicketFromUrl, useEmbedConfig } from "../lib/embed-config.ts";
import { isNativeMobileShell, postToNativeShell } from "../lib/mobile-shell.ts";
import {
  clearCachedSessionSnapshot,
  readCachedSessionSnapshot,
  writeCachedSessionSnapshot,
  type CachedSessionSnapshot,
} from "../lib/session-snapshot.ts";
import { AuthLoadingSkeleton } from "./auth/AuthLoadingSkeleton.tsx";
import { FirstRunSetupView } from "./auth/FirstRunSetupView.tsx";
import { SignInView } from "./auth/SignInView.tsx";

/**
 * True only for a genuinely unreachable server (network error, offline, 5xx/0 status).
 * A real `401`/`403` is an authoritative rejection and must never fall back to the cache.
 */
function isUnreachableServerError(error: unknown): boolean {
  if (error instanceof InkadeApiError) {
    return error.status === 0 || error.status >= 500;
  }
  return isLikelyNetworkError(error);
}

function isAuthRejection(error: unknown): boolean {
  return error instanceof InkadeApiError && (error.status === 401 || error.status === 403);
}

type DesktopGateState =
  | { readonly kind: "checking" }
  | { readonly kind: "ready" }
  | {
      readonly kind: "needs_onboarding";
      readonly initialMode: DesktopWorkspaceMode;
      readonly error?: string | undefined;
    };

export function AuthGate({
  children,
}: {
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const embedConfig = useEmbedConfig();
  const [isTauriDesktop] = useState(() => detectTauriRuntime() !== null);
  const [desktopGate, setDesktopGate] = useState<DesktopGateState>(() =>
    detectTauriRuntime() !== null ? { kind: "checking" } : { kind: "ready" },
  );
  const [exchangingTicket, setExchangingTicket] = useState(() =>
    Boolean(embedConfig.embedTicket),
  );
  const [ticketError, setTicketError] = useState<string | null>(null);
  const [offlineSnapshot, setOfflineSnapshot] = useState<CachedSessionSnapshot | null>(null);
  const consumedTicketRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const seededOfflineRef = useRef(false);
  const reverifyingRef = useRef(false);
  const refetchQueriesRef = useRef<() => void>(() => {});

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (desktopGate.kind !== "checking") return;
    let cancelled = false;
    void bootstrapDesktopSidecarIfNeeded()
      .then((result) => {
        if (cancelled || !mountedRef.current) return;
        if (result.kind === "needs_onboarding") {
          setDesktopGate({
            kind: "needs_onboarding",
            initialMode: result.initialMode,
            ...(result.error ? { error: result.error } : {}),
          });
          return;
        }
        setDesktopGate({ kind: "ready" });
      })
      .catch((error: unknown) => {
        if (cancelled || !mountedRef.current) return;
        setDesktopGate({
          kind: "needs_onboarding",
          initialMode: readDesktopModePreference() ?? "local",
          error: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [desktopGate.kind]);

  useEffect(() => {
    const ticket = embedConfig.embedTicket;
    if (!ticket || consumedTicketRef.current === ticket) {
      return;
    }
    consumedTicketRef.current = ticket;
    setExchangingTicket(true);
    setTicketError(null);

    void getInkadeClient()
      .auth.exchangeEmbedTicket(ticket)
      .then((res) => {
        if (!mountedRef.current) return;
        setEmbedSessionId(res.embedSessionId ?? null);
        setEmbedAccessToken(res.accessToken);
        // Clear exchanging state before stripping ?embedTicket= so re-renders never orphan loading UI
        setExchangingTicket(false);
        consumeEmbedTicketFromUrl();
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
      })
      .catch((err: unknown) => {
        if (!mountedRef.current) return;
        setTicketError(err instanceof Error ? err.message : t("auth.authFailed"));
        setExchangingTicket(false);
        consumeEmbedTicketFromUrl();
      });
  }, [embedConfig.embedTicket, queryClient, t]);

  const client = useInkadeClient();
  const isNavigatorOffline = typeof navigator !== "undefined" && navigator.onLine === false;

  const bootstrapQuery = useQuery({
    ...inkadeQueries.bootstrap(client),
    enabled: desktopGate.kind === "ready",
    retry: isNavigatorOffline ? 0 : 1,
  });

  const isInitialized = bootstrapQuery.data?.initialized ?? false;

  const whoamiQuery = useQuery({
    ...inkadeQueries.whoami(client),
    enabled:
      desktopGate.kind === "ready" &&
      isInitialized &&
      !exchangingTicket &&
      offlineSnapshot === null,
    retry: false,
  });

  useEffect(() => {
    refetchQueriesRef.current = () => {
      void bootstrapQuery.refetch();
      void whoamiQuery.refetch();
    };
  }, [bootstrapQuery, whoamiQuery]);

  // Persist the last verified session so an offline cold start (server unreachable, Service
  // Worker serving the shell from cache) can still open the local replica instead of dead-ending.
  useEffect(() => {
    if (seededOfflineRef.current || !bootstrapQuery.data || !whoamiQuery.data) return;
    writeCachedSessionSnapshot(bootstrapQuery.data, whoamiQuery.data);
    setOfflineSnapshot(null);
  }, [bootstrapQuery.data, whoamiQuery.data]);

  useEffect(() => {
    if (bootstrapQuery.isError && bootstrapQuery.error && !isUnreachableServerError(bootstrapQuery.error)) {
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot();
      setOfflineSnapshot(null);
    }
  }, [bootstrapQuery.error, bootstrapQuery.isError]);

  useEffect(() => {
    if (whoamiQuery.isError && whoamiQuery.error && isAuthRejection(whoamiQuery.error)) {
      seededOfflineRef.current = false;
      clearCachedSessionSnapshot();
      setOfflineSnapshot(null);
    }
  }, [whoamiQuery.error, whoamiQuery.isError]);

  const bootstrapUnreachable =
    bootstrapQuery.isError && isUnreachableServerError(bootstrapQuery.error);
  const whoamiUnreachable = whoamiQuery.isError && isUnreachableServerError(whoamiQuery.error);
  const shouldTryOfflineCache = bootstrapUnreachable || whoamiUnreachable;

  useEffect(() => {
    if (embedConfig.embed) {
      seededOfflineRef.current = false;
      setOfflineSnapshot(null);
      return;
    }
    if (!shouldTryOfflineCache) return;
    const snapshot = readCachedSessionSnapshot();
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
  }, [embedConfig.embed, queryClient, shouldTryOfflineCache]);

  const reverifyOnlineSession = useCallback(async (): Promise<void> => {
    if (reverifyingRef.current || embedConfig.embed) return;
    reverifyingRef.current = true;
    try {
      const freshBootstrap = await client.bootstrap.status();
      if (!mountedRef.current) return;
      if (!freshBootstrap.initialized) {
        seededOfflineRef.current = false;
        clearCachedSessionSnapshot();
        queryClient.setQueryData(inkadeQueryKeys.bootstrap(), freshBootstrap);
        queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
        setOfflineSnapshot(null);
        return;
      }
      const freshWhoami = await client.auth.whoami();
      if (!mountedRef.current) return;
      seededOfflineRef.current = false;
      writeCachedSessionSnapshot(freshBootstrap, freshWhoami);
      queryClient.setQueryData(inkadeQueryKeys.bootstrap(), freshBootstrap);
      queryClient.setQueryData(inkadeQueryKeys.whoami(), freshWhoami);
      setOfflineSnapshot(null);
    } catch (err) {
      if (!mountedRef.current) return;
      if (isAuthRejection(err) || !isUnreachableServerError(err)) {
        seededOfflineRef.current = false;
        clearCachedSessionSnapshot();
        queryClient.removeQueries({ queryKey: inkadeQueryKeys.bootstrap() });
        queryClient.removeQueries({ queryKey: inkadeQueryKeys.whoami() });
        setOfflineSnapshot(null);
        refetchQueriesRef.current();
      }
    } finally {
      reverifyingRef.current = false;
    }
  }, [client, embedConfig.embed, queryClient]);

  // Re-verify in the background once the network returns, without tearing down the offline shell.
  useEffect(() => {
    if (!offlineSnapshot || typeof window === "undefined") return;
    const onOnline = (): void => {
      void reverifyOnlineSession();
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [offlineSnapshot, reverifyOnlineSession]);

  useEffect(() => {
    if (!isNativeMobileShell()) return;
    if (bootstrapQuery.isError) {
      postToNativeShell({
        kind: "server_unreachable",
        message:
          bootstrapQuery.error instanceof Error ? bootstrapQuery.error.message : undefined,
      });
      return;
    }
    if (bootstrapQuery.isSuccess) {
      postToNativeShell({
        kind: "ready",
        path: window.location.pathname || "/daily",
      });
    }
  }, [bootstrapQuery.isError, bootstrapQuery.isSuccess, bootstrapQuery.error]);

  if (desktopGate.kind === "checking") {
    return <AuthLoadingSkeleton />;
  }

  if (desktopGate.kind === "needs_onboarding") {
    const existingBaseUrl = getEffectiveServerBaseUrl();
    const initialRemoteUrl = /^https?:\/\//i.test(existingBaseUrl) ? existingBaseUrl : "";
    return (
      <div
        className="flex min-h-svh items-center justify-center bg-background p-4"
        data-testid="desktop-auth-onboarding-shell"
      >
        <div className="w-full max-w-xl">
          <DesktopModeOnboarding
            initialDataDir={readDesktopDataDirPreference() ?? ""}
            initialError={desktopGate.error}
            initialMode={desktopGate.initialMode}
            initialRemoteUrl={initialRemoteUrl}
            onConnectedRemote={async (remoteUrl) => {
              applyRemoteDesktopConnection(remoteUrl);
              setDesktopGate({ kind: "ready" });
              await queryClient.invalidateQueries();
            }}
            onLocalStarted={async () => {
              setDesktopGate({ kind: "ready" });
              await queryClient.invalidateQueries();
            }}
          />
        </div>
      </div>
    );
  }

  if ((bootstrapQuery.isPending || exchangingTicket) && !offlineSnapshot) {
    return <AuthLoadingSkeleton />;
  }

  if (offlineSnapshot) {
    return (
      <div className="flex h-svh flex-col overflow-hidden bg-background">
        <div
          className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-border/70 bg-warning/10 px-4 py-1.5 text-xs text-warning-text"
          data-testid="auth-offline-banner"
          role="status"
        >
          <Badge size="sm" variant="warning">
            {t("auth.offlineModeBadge")}
          </Badge>
          <span>{t("auth.offlineModeDescription")}</span>
          <Button
            onClick={() => void reverifyOnlineSession()}
            size="xs"
            variant="ghost"
          >
            {t("auth.retryConnect")}
          </Button>
        </div>
        <div className="min-h-0 flex-1 overflow-hidden [&>*]:h-full">{children}</div>
      </div>
    );
  }

  if (bootstrapQuery.isError || !bootstrapQuery.data) {
    const existingBaseUrl = getEffectiveServerBaseUrl();
    const initialRemoteUrl = /^https?:\/\//i.test(existingBaseUrl) ? existingBaseUrl : "";
    return (
      <div className="flex min-h-svh items-center justify-center bg-background p-4">
        <div className="w-full max-w-xl space-y-4">
          <Card className="mx-auto w-full max-w-md">
            <CardHeader>
              <CardTitle>{t("auth.cannotConnectTitle")}</CardTitle>
              <CardDescription>
                {bootstrapQuery.error instanceof Error
                  ? bootstrapQuery.error.message
                  : t("auth.cannotConnectFallback")}
              </CardDescription>
            </CardHeader>
            <CardPanel>
              <Button onClick={() => void bootstrapQuery.refetch()}>
                {t("auth.retryConnect")}
              </Button>
            </CardPanel>
          </Card>
          {isTauriDesktop ? (
            <DesktopModeOnboarding
              initialDataDir={readDesktopDataDirPreference() ?? ""}
              initialMode={readDesktopModePreference() ?? "local"}
              initialRemoteUrl={initialRemoteUrl}
              onConnectedRemote={async (remoteUrl) => {
                applyRemoteDesktopConnection(remoteUrl);
                await queryClient.invalidateQueries();
              }}
              onLocalStarted={async () => {
                await queryClient.invalidateQueries();
              }}
            />
          ) : null}
        </div>
      </div>
    );
  }

  if (!bootstrapQuery.data.initialized) {
    return (
      <FirstRunSetupView
        onComplete={() => {
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.bootstrap() });
          void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
        }}
      />
    );
  }

  if (whoamiQuery.isPending) {
    return <AuthLoadingSkeleton />;
  }

  if (whoamiQuery.isError) {
    const err = whoamiQuery.error;
    const isUnauthorized = err instanceof InkadeApiError && err.status === 401;
    if (isUnauthorized || bootstrapQuery.data.authMode === "better-auth") {
      return (
        <SignInView
          allowSignup={bootstrapQuery.data.allowSignup ?? true}
          compact={embedConfig.embed}
          initialError={ticketError}
          onAuthenticated={() => {
            setTicketError(null);
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.whoami() });
          }}
        />
      );
    }

    return (
      <div className="flex min-h-svh items-center justify-center bg-background p-4">
        <Card className="w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("auth.sessionVerifyFailed")}</CardTitle>
            <CardDescription>
              {err instanceof Error ? err.message : t("common.unknownError")}
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <Button onClick={() => void whoamiQuery.refetch()}>{t("common.retry")}</Button>
          </CardPanel>
        </Card>
      </div>
    );
  }

  return <>{children}</>;
}
