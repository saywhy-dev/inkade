import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import type React from "react";
import { Component } from "react";

interface ViewErrorFallbackProps {
  readonly error: Error;
  readonly onReset: () => void;
  readonly onGoToday?: (() => void) | undefined;
}

function ViewErrorFallback({
  error,
  onReset,
  onGoToday,
}: ViewErrorFallbackProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div
      className="flex h-full min-h-[20rem] w-full flex-1 items-center justify-center bg-background p-6 text-foreground"
      data-testid="view-error-boundary-fallback"
      role="alert"
    >
      <div className="flex w-full max-w-md flex-col gap-4 rounded-xl border border-border bg-card p-6 shadow-sm">
        <div className="flex items-start gap-3">
          <span className="inline-flex size-9 shrink-0 items-center justify-center rounded-lg border border-destructive/25 bg-destructive/10 text-destructive">
            <DangerTriangleIcon className="size-4" />
          </span>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 className="text-base font-semibold text-foreground">{t("common.errorTitle")}</h2>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("common.errorDesc")}</p>
          </div>
        </div>
        {error.message ? (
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
          <Button onClick={onReset} size="sm" type="button" variant="default">
            <RotateAnticlockwiseIcon className="size-3.5" />
            {t("common.retry")}
          </Button>
        </div>
      </div>
    </div>
  );
}

export interface ViewErrorBoundaryProps {
  readonly resetKey: string;
  readonly onGoToday?: (() => void) | undefined;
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
          onReset={this.handleReset}
        />
      );
    }
    return this.props.children;
  }
}
