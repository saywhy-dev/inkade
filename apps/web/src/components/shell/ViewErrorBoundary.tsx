import { useInkadeTranslation } from "@inkade/i18n";
import { Button, resolveUserFacingError } from "@inkade/ui";
import { RefreshIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { Component, useEffect, useState, useSyncExternalStore } from "react";
import { ViewLoadErrorCard } from "../../features/shell/ViewLoadErrorCard.tsx";
import { recordClientError } from "../../lib/error-telemetry.ts";
import {
  checkForWaitingSwUpdate,
  getPwaUpdateSnapshot,
  subscribePwaUpdate,
} from "../../lib/pwa-update.ts";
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
  const pwaUpdate = useSyncExternalStore(
    subscribePwaUpdate,
    getPwaUpdateSnapshot,
    getPwaUpdateSnapshot,
  );
  const staleChunk = isStaleChunkError(error);
  const hasWaitingUpdate = !staleChunk && pwaUpdate.updateAvailable;
  const isUpdating = reloading || pwaUpdate.updating;
  const resolvedError = resolveUserFacingError(error, {
    fallbackDescription: t("common.errorDesc"),
  });
  let description = t("common.errorDesc");
  if (staleChunk) {
    description = t("common.staleChunkDesc");
  } else if (hasWaitingUpdate) {
    description = t("common.errorDescWithUpdate");
  } else if (resolvedError.isUnknownWriteOutcome) {
    description = resolvedError.description;
  }

  useEffect(() => {
    void checkForWaitingSwUpdate();
  }, []);

  const handleReload = (): void => {
    if (isUpdating) return;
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
      description={description}
      detail={!staleChunk ? resolvedError.technicalDetail : undefined}
      detailAsPre
      icon={staleChunk ? <RotateCcwIcon className="text-primary" /> : undefined}
      leadingActions={
        hasWaitingUpdate ? (
          <Button onClick={onReset} size="sm" type="button" variant="outline">
            <RotateCcwIcon className="size-3.5" />
            <span>{t("common.retry")}</span>
          </Button>
        ) : undefined
      }
      primaryAction={
        staleChunk
          ? {
              disabled: isUpdating,
              icon: <RotateCcwIcon className="size-3.5" />,
              label: t("common.staleChunkReload"),
              onClick: handleReload,
            }
          : hasWaitingUpdate
            ? {
                disabled: isUpdating,
                icon: <RefreshIcon className="size-3.5" />,
                label: t("common.errorActivateUpdate"),
                onClick: handleReload,
                testId: "view-error-activate-update",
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
