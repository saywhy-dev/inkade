import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, isLikelyNetworkError } from "@inkade/sdk";
import {
  Badge,
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
} from "@inkade/ui";
import type React from "react";
import { Suspense } from "react";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import {
  applyRemoteDesktopConnection,
  readDesktopDataDirPreference,
  readDesktopModePreference,
  type DesktopWorkspaceMode,
} from "../../lib/desktop-runtime.ts";
import type { CachedSessionSnapshot } from "../../lib/session-snapshot.ts";
import { lazyNamed } from "../../router/lazy-named.ts";

const LazyDesktopModeOnboarding = lazyNamed(
  () => import("../../features/desktop/DesktopModeOnboarding.tsx"),
  "DesktopModeOnboarding",
);

export type DesktopGateState =
  | { readonly kind: "checking" }
  | { readonly kind: "ready" }
  | {
      readonly kind: "needs_onboarding";
      readonly initialMode: DesktopWorkspaceMode;
      readonly error?: string | undefined;
    };

/**
 * True only for a genuinely unreachable server (network error, offline, 5xx/0 status).
 * A real `401`/`403` is an authoritative rejection and must never fall back to the cache.
 */
export function isUnreachableServerError(error: unknown): boolean {
  if (error instanceof InkadeApiError) {
    return error.status === 0 || error.status >= 500;
  }
  return isLikelyNetworkError(error);
}

export function isAuthRejection(error: unknown): boolean {
  return error instanceof InkadeApiError && (error.status === 401 || error.status === 403);
}

export function readNativeBootstrapOfflineSnapshot(origin?: string): CachedSessionSnapshot | null {
  if (typeof window === "undefined") return null;
  const boot = window.__INKADE_MOBILE_SHELL__;
  if (!boot?.cachedWhoami || typeof boot.cachedWhoami !== "object") return null;
  const whoami = boot.cachedWhoami as CachedSessionSnapshot["whoami"];
  if (typeof whoami.workspaceId !== "string") return null;
  const rawBootstrap =
    boot.cachedBootstrap && typeof boot.cachedBootstrap === "object"
      ? (boot.cachedBootstrap as CachedSessionSnapshot["bootstrap"])
      : ({
          initialized: true,
          authMode: boot.authMode === "token" ? "better-auth" : "local-auto",
        } as CachedSessionSnapshot["bootstrap"]);
  if (rawBootstrap.initialized !== true) return null;
  return {
    version: 1,
    identity: origin ?? window.location.origin ?? "http://localhost",
    savedAt: new Date().toISOString(),
    bootstrap: rawBootstrap,
    whoami,
  };
}

export function AuthOfflineWorkspaceShell({
  embed,
  showOfflineBanner,
  onRetryOnline,
  children,
}: {
  readonly embed: boolean;
  readonly showOfflineBanner: boolean;
  readonly onRetryOnline: () => void;
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (embed) return <>{children}</>;
  return (
    <div className="flex h-svh flex-col overflow-hidden bg-background">
      {showOfflineBanner ? (
        <div
          className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-border/70 bg-warning/10 px-4 py-1.5 text-xs text-warning-text"
          data-testid="auth-offline-banner"
          role="status"
        >
          <Badge size="sm" variant="warning">
            {t("auth.offlineModeBadge")}
          </Badge>
          <span>{t("auth.offlineModeDescription")}</span>
          <Button onClick={onRetryOnline} size="xs" variant="ghost">
            {t("auth.retryConnect")}
          </Button>
        </div>
      ) : null}
      <div className="min-h-0 flex-1 overflow-hidden [&>*]:h-full">{children}</div>
    </div>
  );
}

export function AuthDesktopOnboardingShell({
  initialMode,
  initialError,
  onReady,
}: {
  readonly initialMode: DesktopWorkspaceMode;
  readonly initialError?: string | undefined;
  readonly onReady: () => Promise<void>;
}): React.ReactElement {
  const existingBaseUrl = getEffectiveServerBaseUrl();
  const initialRemoteUrl = /^https?:\/\//i.test(existingBaseUrl) ? existingBaseUrl : "";
  return (
    <div
      className="flex min-h-svh items-center justify-center bg-background p-4"
      data-testid="desktop-auth-onboarding-shell"
    >
      <div className="w-full max-w-xl">
        <Suspense fallback={null}>
          <LazyDesktopModeOnboarding
            initialDataDir={readDesktopDataDirPreference() ?? ""}
            initialError={initialError}
            initialMode={initialMode}
            initialRemoteUrl={initialRemoteUrl}
            onConnectedRemote={async (remoteUrl) => {
              applyRemoteDesktopConnection(remoteUrl);
              await onReady();
            }}
            onLocalStarted={onReady}
          />
        </Suspense>
      </div>
    </div>
  );
}

export function AuthBootstrapErrorShell({
  error,
  isTauriDesktop,
  onRetry,
  onRemoteConnected,
}: {
  readonly error: unknown;
  readonly isTauriDesktop: boolean;
  readonly onRetry: () => void;
  readonly onRemoteConnected: () => Promise<void>;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const existingBaseUrl = getEffectiveServerBaseUrl();
  const initialRemoteUrl = /^https?:\/\//i.test(existingBaseUrl) ? existingBaseUrl : "";
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-xl space-y-4">
        <Card className="mx-auto w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("auth.cannotConnectTitle")}</CardTitle>
            <CardDescription>
              {error instanceof Error ? error.message : t("auth.cannotConnectFallback")}
            </CardDescription>
          </CardHeader>
          <CardPanel>
            <Button onClick={onRetry}>{t("auth.retryConnect")}</Button>
          </CardPanel>
        </Card>
        {isTauriDesktop ? (
          <Suspense fallback={null}>
            <LazyDesktopModeOnboarding
              initialDataDir={readDesktopDataDirPreference() ?? ""}
              initialMode={readDesktopModePreference() ?? "local"}
              initialRemoteUrl={initialRemoteUrl}
              onConnectedRemote={async (remoteUrl) => {
                applyRemoteDesktopConnection(remoteUrl);
                await onRemoteConnected();
              }}
              onLocalStarted={onRemoteConnected}
            />
          </Suspense>
        ) : null}
      </div>
    </div>
  );
}
