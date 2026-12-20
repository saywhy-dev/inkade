import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  CopyButton,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  type EmptySurface,
  EmptyTitle,
  redactTechnicalDetail,
  resolveUserFacingError,
} from "@inkade/ui";
import { AlertTriangleIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";

/**
 * One card for every "this view could not show you anything" state (J-01 / J-02).
 *
 * Before this primitive the app shipped two competing looks for the same situation —
 * a grey dashed box on document views and a red solid box on Tasks/Trash — and both
 * offered a bare `Retry` even for a 404, which can never succeed. Here `kind` picks the
 * only two things that legitimately differ:
 *
 * - `error` (default): transient failure — retry is the primary action, `role="alert"`.
 * - `not-found`: the entity does not exist — the primary action is an exit
 *   (`primaryAction`, e.g. "Back to Library") and retry is demoted to secondary.
 */
export type ViewLoadErrorKind = "error" | "not-found";

export interface ViewLoadErrorAction {
  readonly label: string;
  readonly onClick: () => void;
  readonly testId?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly variant?: "default" | "outline" | "ghost" | undefined;
  readonly icon?: React.ReactNode;
}

export interface ViewLoadErrorCardProps {
  readonly title: string;
  readonly description: string;
  /** Raw error message or the requested id — rendered subordinate, never as the headline. */
  readonly detail?: string | undefined;
  readonly kind?: ViewLoadErrorKind | undefined;
  readonly surface?: EmptySurface | undefined;
  readonly icon?: React.ReactNode;
  readonly detailAsPre?: boolean | undefined;
  readonly staleChunk?: boolean | undefined;
  /** Retry handler; rendered as the primary action for `error`, secondary for `not-found`. */
  readonly onRetry?: (() => void) | undefined;
  readonly retryLabel?: string | undefined;
  readonly primaryAction?: ViewLoadErrorAction | undefined;
  readonly secondaryAction?: ViewLoadErrorAction | undefined;
  readonly leadingActions?: React.ReactNode;
  readonly wrapperClassName?: string | undefined;
  readonly testId?: string | undefined;
  readonly className?: string | undefined;
}

function resolveRetryAction(
  onRetry: (() => void) | undefined,
  label: string,
): ViewLoadErrorAction | undefined {
  return onRetry ? { label, onClick: onRetry } : undefined;
}

function renderActionButton(
  action: ViewLoadErrorAction,
  defaultVariant: "default" | "outline",
): React.ReactElement {
  return (
    <Button
      data-testid={action.testId}
      disabled={action.disabled}
      onClick={action.onClick}
      size="sm"
      type="button"
      variant={action.variant ?? defaultVariant}
    >
      {action.icon}
      <span>{action.label}</span>
    </Button>
  );
}

export function ViewLoadErrorCard({
  title,
  description,
  detail,
  kind = "error",
  surface = "dashed",
  icon,
  detailAsPre = false,
  staleChunk = false,
  onRetry,
  retryLabel,
  primaryAction,
  secondaryAction,
  leadingActions,
  wrapperClassName,
  testId,
  className,
}: ViewLoadErrorCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isNotFound = kind === "not-found";
  const Icon = isNotFound ? SearchIcon : AlertTriangleIcon;
  const resolvedDetail = detail && !isNotFound ? resolveUserFacingError(detail) : null;
  const detailHint =
    resolvedDetail && resolvedDetail.code !== "UNKNOWN" && resolvedDetail.description !== description
      ? resolvedDetail.description
      : null;
  const isSafeEntityId =
    typeof detail === "string" &&
    /^[A-Za-z0-9_:/.-]{1,120}$/.test(detail) &&
    !/\/(?:Users|home|var|tmp|opt)\//.test(detail);
  const collapsedDetail = isNotFound
    ? (detail && isSafeEntityId ? detail : (detail ? redactTechnicalDetail(detail) : undefined))
    : resolvedDetail?.technicalDetail;
  const retryAction = resolveRetryAction(onRetry, retryLabel ?? t("common.retry"));
  const resolvedPrimary = primaryAction ?? (isNotFound ? undefined : retryAction);
  const resolvedSecondary = secondaryAction ?? (isNotFound ? retryAction : undefined);
  const hasActions = Boolean(leadingActions || resolvedSecondary || resolvedPrimary);

  return (
    <div className={cn("flex min-h-0 flex-1 items-center justify-center p-6", wrapperClassName)}>
      <Empty
        className={cn(
          "w-full max-w-md",
          surface === "dashed"
            ? "rounded-xl bg-card/40"
            : "rounded-xl border border-border bg-card shadow-sm",
          className,
        )}
        data-stale-chunk={staleChunk ? "true" : undefined}
        data-testid={testId}
        surface={surface}
        {...(isNotFound ? {} : { role: "alert" })}
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            {icon ?? (
              <Icon className={isNotFound ? "text-muted-foreground" : "text-destructive-text"} />
            )}
          </EmptyMedia>
          <EmptyTitle render={<h2 />}>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
          {detailHint ? (
            <p className="max-w-full break-words text-center text-xs text-muted-foreground">
              {detailHint}
            </p>
          ) : null}
          {collapsedDetail && !isNotFound ? (
            <details className="w-full text-left" data-slot="view-load-error-details">
              <summary className="cursor-pointer select-none text-center text-xs text-muted-foreground hover:text-foreground">
                {t("common.errorTechnicalDetails")}
              </summary>
              <div className="mt-1.5 flex justify-end">
                <CopyButton
                  copiedLabel={t("errors.technicalDetailsCopied")}
                  label={t("errors.copyTechnicalDetails")}
                  showLabel
                  size="xs"
                  value={collapsedDetail}
                  variant="outline"
                />
              </div>
              {detailAsPre ? (
                <pre
                  className="mt-1.5 max-h-36 w-full overflow-auto rounded-md border border-border/70 bg-muted/40 px-3 py-2 text-left font-mono text-[11px] whitespace-pre-wrap break-words text-muted-foreground"
                  data-slot="view-load-error-detail"
                >
                  {collapsedDetail}
                </pre>
              ) : (
                <p
                  className="mt-1.5 max-w-full break-words text-center font-mono text-xs text-muted-foreground"
                  data-slot="view-load-error-detail"
                >
                  {collapsedDetail}
                </p>
              )}
            </details>
          ) : null}
          {collapsedDetail && isNotFound ? (
            <p
              className="max-w-full break-words text-center font-mono text-xs text-muted-foreground"
              data-slot="view-load-error-detail"
            >
              {collapsedDetail}
            </p>
          ) : null}
        </EmptyHeader>
        {hasActions ? (
          <EmptyContent>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {leadingActions}
              {resolvedPrimary ? renderActionButton(resolvedPrimary, "default") : null}
              {resolvedSecondary ? renderActionButton(resolvedSecondary, "outline") : null}
            </div>
          </EmptyContent>
        ) : null}
      </Empty>
    </div>
  );
}
