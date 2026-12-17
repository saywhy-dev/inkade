import { useInkadeTranslation } from "@inkade/i18n";
import { Button, CopyButton } from "@inkade/ui";
import { RefreshIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { Component, useEffect, useMemo, useSyncExternalStore } from "react";
import { ViewLoadErrorCard } from "../features/shell/ViewLoadErrorCard.tsx";
import {
  getRecentClientErrors,
  recordClientError,
  redactSensitiveErrorText,
} from "../lib/error-telemetry.ts";
import {
  activateWaitingSwAndReload,
  checkForWaitingSwUpdate,
  getPwaUpdateSnapshot,
  subscribePwaUpdate,
} from "../lib/pwa-update.ts";

interface AppErrorFallbackProps {
  readonly error: Error;
  readonly onRetry: () => void;
  readonly onReload: () => void;
}

function AppErrorFallback({
  error,
  onRetry,
  onReload,
}: AppErrorFallbackProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const pwaUpdate = useSyncExternalStore(
    subscribePwaUpdate,
    getPwaUpdateSnapshot,
    getPwaUpdateSnapshot,
  );
  const hasWaitingUpdate = pwaUpdate.updateAvailable;

  useEffect(() => {
    void checkForWaitingSwUpdate();
  }, []);

  const diagnosticsJson = useMemo(
    () =>
      JSON.stringify(
        {
          timestamp: new Date().toISOString(),
          route:
            typeof window !== "undefined" && window.location
              ? redactSensitiveErrorText(window.location.pathname)
              : null,
          error: {
            name: redactSensitiveErrorText(error.name || "Error"),
            message: redactSensitiveErrorText(error.message || t("common.unknownError")),
          },
          recentClientErrors: getRecentClientErrors(),
        },
        null,
        2,
      ),
    [error, t],
  );

  return (
    <ViewLoadErrorCard
      className="max-w-lg"
      description={hasWaitingUpdate ? t("common.errorDescWithUpdate") : t("common.appCrashDesc")}
      detail={error.message ? redactSensitiveErrorText(error.message) : undefined}
      detailAsPre
      leadingActions={
        <>
          <CopyButton
            copiedLabel={t("settings.diagnosticsCopied")}
            label={t("common.appCrashCopyDiag")}
            showLabel
            size="sm"
            value={diagnosticsJson}
            variant="outline"
          />
          {hasWaitingUpdate ? (
            <Button onClick={onRetry} size="sm" type="button" variant="outline">
              <RotateCcwIcon className="size-3.5" />
              <span>{t("common.retry")}</span>
            </Button>
          ) : (
            <Button onClick={onReload} size="sm" type="button" variant="outline">
              <RefreshIcon className="size-3.5" />
              <span>{t("common.appCrashReload")}</span>
            </Button>
          )}
        </>
      }
      primaryAction={
        hasWaitingUpdate
          ? {
              disabled: pwaUpdate.updating,
              icon: <RefreshIcon className="size-3.5" />,
              label: t("common.errorActivateUpdate"),
              onClick: onReload,
              testId: "app-error-activate-update",
            }
          : {
              icon: <RotateCcwIcon className="size-3.5" />,
              label: t("common.retry"),
              onClick: onRetry,
            }
      }
      surface="default"
      testId="app-error-boundary-fallback"
      title={t("common.appCrashTitle")}
      wrapperClassName="min-h-svh w-full bg-background text-foreground"
    />
  );
}

export interface AppErrorBoundaryProps {
  readonly children: React.ReactNode;
  readonly onReload?: (() => void) | undefined;
}

interface AppErrorBoundaryState {
  readonly error: Error | null;
}

/**
 * Top-level React error boundary preventing white-screen crashes outside route views
 * (e.g. AuthGate, QueryClient, or RouterProvider failures).
 */
export class AppErrorBoundary extends Component<AppErrorBoundaryProps, AppErrorBoundaryState> {
  override state: AppErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): AppErrorBoundaryState {
    return {
      error: error instanceof Error ? error : new Error(String(error)),
    };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    recordClientError(error, {
      kind: "react-boundary",
      componentStack: info.componentStack ?? undefined,
    });
  }

  private readonly handleRetry = (): void => {
    this.setState({ error: null });
  };

  private readonly handleReload = (): void => {
    if (this.props.onReload) {
      this.props.onReload();
      return;
    }
    void activateWaitingSwAndReload().catch(() => {
      if (typeof window !== "undefined") {
        window.location.reload();
      }
    });
  };

  override render(): React.ReactNode {
    if (this.state.error !== null) {
      return (
        <AppErrorFallback
          error={this.state.error}
          onReload={this.handleReload}
          onRetry={this.handleRetry}
        />
      );
    }
    return this.props.children;
  }
}
