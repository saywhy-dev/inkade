import { useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  cn,
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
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
}

export interface ViewLoadErrorCardProps {
  readonly title: string;
  readonly description: string;
  /** Raw error message or the requested id — rendered subordinate, never as the headline. */
  readonly detail?: string | undefined;
  readonly kind?: ViewLoadErrorKind | undefined;
  /** Retry handler; rendered as the primary action for `error`, secondary for `not-found`. */
  readonly onRetry?: (() => void) | undefined;
  readonly retryLabel?: string | undefined;
  readonly primaryAction?: ViewLoadErrorAction | undefined;
  readonly secondaryAction?: ViewLoadErrorAction | undefined;
  readonly testId?: string | undefined;
  readonly className?: string | undefined;
}

function resolveRetryAction(
  onRetry: (() => void) | undefined,
  label: string,
): ViewLoadErrorAction | undefined {
  return onRetry ? { label, onClick: onRetry } : undefined;
}

export function ViewLoadErrorCard({
  title,
  description,
  detail,
  kind = "error",
  onRetry,
  retryLabel,
  primaryAction,
  secondaryAction,
  testId,
  className,
}: ViewLoadErrorCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isNotFound = kind === "not-found";
  const Icon = isNotFound ? SearchIcon : AlertTriangleIcon;
  const retryAction = resolveRetryAction(onRetry, retryLabel ?? t("common.retry"));
  const resolvedPrimary = primaryAction ?? (isNotFound ? undefined : retryAction);
  const resolvedSecondary = secondaryAction ?? (isNotFound ? retryAction : undefined);

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <Empty
        className={cn(
          "w-full max-w-md rounded-xl border border-dashed border-border bg-card/40",
          className,
        )}
        data-testid={testId}
        {...(isNotFound ? {} : { role: "alert" })}
      >
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <Icon className={isNotFound ? "text-muted-foreground" : "text-destructive-text"} />
          </EmptyMedia>
          <EmptyTitle>{title}</EmptyTitle>
          <EmptyDescription>{description}</EmptyDescription>
          {detail ? (
            <p
              className="max-w-full break-words text-center font-mono text-xs text-muted-foreground"
              data-slot="view-load-error-detail"
            >
              {detail}
            </p>
          ) : null}
        </EmptyHeader>
        {resolvedPrimary || resolvedSecondary ? (
          <EmptyContent>
            <div className="flex flex-wrap items-center justify-center gap-2">
              {resolvedPrimary ? (
                <Button
                  data-testid={resolvedPrimary.testId}
                  onClick={resolvedPrimary.onClick}
                  size="sm"
                >
                  {resolvedPrimary.label}
                </Button>
              ) : null}
              {resolvedSecondary ? (
                <Button
                  data-testid={resolvedSecondary.testId}
                  onClick={resolvedSecondary.onClick}
                  size="sm"
                  variant="outline"
                >
                  {resolvedSecondary.label}
                </Button>
              ) : null}
            </div>
          </EmptyContent>
        ) : null}
      </Empty>
    </div>
  );
}
