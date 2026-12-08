import { useInkadeTranslation } from "@inkade/i18n";
import { Button, CopyButton } from "@inkade/ui";
import { AlertTriangleIcon, RefreshIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { Component, useMemo } from "react";
import {
  getRecentClientErrors,
  recordClientError,
  redactSensitiveErrorText,
} from "../lib/error-telemetry.ts";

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
    <div
      className="flex min-h-svh w-full items-center justify-center bg-background p-6 text-foreground"
      data-testid="app-error-boundary-fallback"
      role="alert"
    >
      <div className="flex w-full max-w-lg flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-10 shrink-0 items-center justify-center rounded-lg border border-destructive/25 bg-destructive/10 text-destructive">
            <AlertTriangleIcon className="size-5" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h1 className="text-base font-semibold text-foreground">
              {t("common.appCrashTitle")}
            </h1>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("common.appCrashDesc")}
            </p>
          </div>
        </div>

        {error.message ? (
          <pre className="max-h-36 overflow-auto rounded-md border border-border/70 bg-muted/40 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap break-words text-muted-foreground">
            {redactSensitiveErrorText(error.message)}
          </pre>
        ) : null}

        <div className="flex flex-wrap items-center justify-end gap-2">
          <CopyButton
            copiedLabel={t("settings.diagnosticsCopied")}
            label={t("common.appCrashCopyDiag")}
            showLabel
            size="sm"
            value={diagnosticsJson}
            variant="outline"
          />
          <Button onClick={onReload} size="sm" type="button" variant="outline">
            <RefreshIcon className="size-3.5" />
            <span>{t("common.appCrashReload")}</span>
          </Button>
          <Button onClick={onRetry} size="sm" type="button" variant="default">
            <RotateCcwIcon className="size-3.5" />
            <span>{t("common.retry")}</span>
          </Button>
        </div>
      </div>
    </div>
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
    if (typeof window !== "undefined") {
      window.location.reload();
    }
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
