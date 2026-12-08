import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { AlertTriangleIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { Component, useState } from "react";
import { recordClientError } from "../../lib/error-telemetry.ts";
import { isStaleChunkError } from "../../router/lazy-named.ts";

interface ViewErrorFallbackProps {
  readonly error: Error;
  readonly onReset: () => void;
  readonly onGoToday?: (() => void) | undefined;
  readonly onReloadApp?: (() => void | Promise<void>) | undefined;
}

export function ViewErrorFallback({
  error,
  onReset,
  onGoToday,
  onReloadApp,
}: ViewErrorFallbackProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [reloading, setReloading] = useState(false);
  const staleChunk = isStaleChunkError(error);

  const handleReload = (): void => {
    if (reloading) return;
    setReloading(true);
    if (onReloadApp) {
      void Promise.resolve(onReloadApp()).catch(() => {
        setReloading(false);
      });
      return;
    }
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  return (
    <div
      className="flex h-full min-h-[20rem] w-full flex-1 items-center justify-center bg-background p-6 text-foreground"
      data-stale-chunk={staleChunk ? "true" : undefined}
      data-testid="view-error-boundary-fallback"
      role="alert"
    >
      <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <span
            className={
              staleChunk
                ? "inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 text-primary"
                : "inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-destructive/25 bg-destructive/10 text-destructive"
            }
          >
            {staleChunk ? (
              <RotateCcwIcon className="size-4" />
            ) : (
              <AlertTriangleIcon className="size-4" />
            )}
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-base font-semibold text-foreground">
              {staleChunk ? t("common.staleChunkTitle") : t("common.errorTitle")}
            </h2>
            <p className="text-xs leading-relaxed text-muted-foreground">
              {staleChunk ? t("common.staleChunkDesc") : t("common.errorDesc")}
            </p>
          </div>
        </div>
        {!staleChunk && error.message ? (
          <pre className="max-h-32 overflow-auto rounded-md border border-border/70 bg-muted/40 px-3 py-2 font-mono text-[11px] whitespace-pre-wrap break-words text-muted-foreground">
            {error.message}
          </pre>
        ) : null}
        <div className="flex flex-wrap items-center justify-end gap-2">
          {onGoToday ? (
            <Button onClick={onGoToday} size="sm" type="button" variant="ghost">
              {t("common.errorBackToday")}
            </Button>
          ) : null}
          {staleChunk ? (
            <Button
              disabled={reloading}
              onClick={handleReload}
              size="sm"
              type="button"
              variant="default"
            >
              <RotateCcwIcon className="size-3.5" />
              {t("common.staleChunkReload")}
            </Button>
          ) : (
            <Button onClick={onReset} size="sm" type="button" variant="default">
              <RotateCcwIcon className="size-3.5" />
              {t("common.retry")}
            </Button>
          )}
        </div>
      </div>
    </div>
  );
}

export interface ViewErrorBoundaryProps {
  readonly resetKey: string;
  readonly onGoToday?: (() => void) | undefined;
  readonly onReloadApp?: (() => void | Promise<void>) | undefined;
  readonly children: React.ReactNode;
}

interface ViewErrorBoundaryState {
  readonly error: Error | null;
}

/**
 * Isolates rendering failures to the active route content pane so the shell sidebar,
 * workspace tab strip, and modal state stay mounted and recoverable.
 */
export class ViewErrorBoundary extends Component<ViewErrorBoundaryProps, ViewErrorBoundaryState> {
  override state: ViewErrorBoundaryState = { error: null };

  static getDerivedStateFromError(error: unknown): ViewErrorBoundaryState {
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

  override componentDidUpdate(prevProps: ViewErrorBoundaryProps): void {
    if (this.state.error !== null && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ error: null });
    }
  }

  private readonly handleReset = (): void => {
    this.setState({ error: null });
  };

  private readonly handleGoToday = (): void => {
    this.setState({ error: null });
    this.props.onGoToday?.();
  };

  override render(): React.ReactNode {
    if (this.state.error !== null) {
      return (
        <ViewErrorFallback
          error={this.state.error}
          onGoToday={this.props.onGoToday ? this.handleGoToday : undefined}
          onReloadApp={this.props.onReloadApp}
          onReset={this.handleReset}
        />
      );
    }
    return this.props.children;
  }
}
