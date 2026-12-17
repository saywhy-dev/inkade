import { useInkadeTranslation } from "@inkade/i18n";
import { InkadeApiError, isLikelyNetworkError } from "@inkade/sdk";
import {
  Button,
  Card,
  CardDescription,
  CardHeader,
  CardPanel,
  CardTitle,
  resolveUserFacingError,
} from "@inkade/ui";
import type React from "react";
import { createContext, Suspense, useContext } from "react";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import {
  applyRemoteDesktopConnection,
  readDesktopDataDirPreference,
  readDesktopModePreference,
  type DesktopWorkspaceMode,
} from "../../lib/desktop-runtime.ts";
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

const AuthOnlineRetryContext = createContext<(() => void | Promise<void>) | undefined>(
  undefined,
);

export function useOptionalAuthRetryOnline(): (() => void | Promise<void>) | undefined {
  return useContext(AuthOnlineRetryContext);
}

export function AuthOfflineWorkspaceShell({
  embed,
  onRetryOnline,
  children,
}: {
  readonly embed: boolean;
  readonly onRetryOnline: () => void | Promise<void>;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <AuthOnlineRetryContext.Provider value={onRetryOnline}>
      {embed ? (
        children
      ) : (
        <div className="flex h-svh flex-col overflow-hidden bg-background">
          <div className="min-h-0 flex-1 overflow-hidden [&>*]:h-full">{children}</div>
        </div>
      )}
    </AuthOnlineRetryContext.Provider>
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
  const errorDescription = resolveUserFacingError(error).description;
  return (
    <div className="flex min-h-svh items-center justify-center bg-background p-4">
      <div className="w-full max-w-xl space-y-4">
        <Card className="mx-auto w-full max-w-md">
          <CardHeader>
            <CardTitle>{t("auth.cannotConnectTitle")}</CardTitle>
            <CardDescription>{errorDescription}</CardDescription>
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
