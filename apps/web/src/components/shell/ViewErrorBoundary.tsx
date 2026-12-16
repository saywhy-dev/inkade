import { useInkadeTranslation } from "@inkade/i18n";
import { RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { Component, useState } from "react";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";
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
    <ViewLoadErrorCard
      description={staleChunk ? t("common.staleChunkDesc") : t("common.errorDesc")}
      detail={!staleChunk && error.message ? error.message : undefined}
      detailAsPre
      icon={staleChunk ? <RotateCcwIcon className="text-primary" /> : undefined}
      primaryAction={
        staleChunk
          ? {
              disabled: reloading,
              icon: <RotateCcwIcon className="size-3.5" />,
              label: t("common.staleChunkReload"),
              onClick: handleReload,
            }
          : {
              icon: <RotateCcwIcon className="size-3.5" />,
              label: t("common.retry"),
              onClick: onReset,
            }
      }
      secondaryAction={
        onGoToday
          ? { label: t("common.errorBackToday"), onClick: onGoToday, variant: "ghost" }
          : undefined
      }
      staleChunk={staleChunk}
      surface="default"
      testId="view-error-boundary-fallback"
      title={staleChunk ? t("common.staleChunkTitle") : t("common.errorTitle")}
      wrapperClassName="h-full min-h-[20rem] w-full bg-background text-foreground"
    />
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
