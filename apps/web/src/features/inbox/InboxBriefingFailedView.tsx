import {
  BRIEFING_TRIGGER_KINDS,
  formatRelativeTime,
  type BriefingJobId,
  type BriefingRunId,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, InlineCallout } from "@inkade/ui";
import {
  AlertTriangleIcon,
  ArchiveIcon,
  ArrowLeftIcon,
  ExternalLinkIcon,
  RotateCcwIcon,
} from "@inkade/ui/icons";
import type React from "react";
import type { EntityActionSpec } from "../shell/entity-actions.ts";
import { EntityMoreActionsMenu } from "../shell/EntityContextMenu.tsx";
import { formatLocalizedBriefingError } from "./briefings-i18n.ts";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import type { UnifiedInboxItem } from "./types.ts";

interface InboxBriefingFailedViewProps {
  readonly item: Extract<UnifiedInboxItem, { kind: "briefing_failed" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly isReadOnly?: boolean | undefined;
  readonly retryBriefingPending: boolean;
  readonly dismissBriefingPending: boolean;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onRetryBriefing?: ((jobId: BriefingJobId, itemId: string) => void) | undefined;
  readonly onDismissBriefing?: ((runId: BriefingRunId) => void) | undefined;
}

function InboxBriefingFailedHeaderActions(props: InboxBriefingFailedViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const run = props.item.briefingRun;
  const isReadOnly = props.isReadOnly === true;
  const canDismiss = !isReadOnly && Boolean(props.onDismissBriefing);
  const canRetry = !isReadOnly && Boolean(props.onRetryBriefing);
  const targetDocId = props.targetDoc?.id ?? run.documentId;
  const overflowItems: EntityActionSpec[] = [
    ...(canDismiss
      ? [
          {
            kind: "item" as const,
            id: "dismiss-briefing",
            label: t("inbox.dismissBriefing"),
            icon: <ArchiveIcon className="size-3.5" />,
            disabled: props.dismissBriefingPending,
            onSelect: () => props.onDismissBriefing?.(run.id),
          },
        ]
      : []),
    ...(targetDocId
      ? [
          {
            kind: "item" as const,
            id: "open-doc",
            label: t("inbox.openDocForConflict"),
            icon: <ExternalLinkIcon className="size-3.5" />,
            onSelect: () => props.onOpenDocument(targetDocId),
          },
        ]
      : []),
  ];
  return (
    <>
      {props.metaControls}
      {props.metaControls && (canRetry || overflowItems.length > 0) ? (
        <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
      ) : null}
      {canRetry ? (
        <Button
          aria-label={t("inbox.retryBriefing")}
          loading={props.retryBriefingPending}
          onClick={() => props.onRetryBriefing?.(run.jobId, props.item.id)}
          size="xs"
          title={t("inbox.retryBriefing")}
          variant="secondary"
        >
          <RotateCcwIcon />
          <span>{t("inbox.retryBriefing")}</span>
        </Button>
      ) : null}
      {overflowItems.length > 0 ? (
        <EntityMoreActionsMenu
          items={overflowItems}
          label={t("document.moreActionsAria")}
          size="icon-xs"
        />
      ) : null}
    </>
  );
}

export function InboxBriefingFailedView(props: InboxBriefingFailedViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const run = props.item.briefingRun;

  return (
    <InboxDetailShell
      headerLeft={
        <>
          <Button
            aria-label={t("inbox.backToQueue")}
            className="md:hidden"
            onClick={props.onBackToQueue}
            size="icon-xs"
            variant="ghost"
          >
            <ArrowLeftIcon />
          </Button>
          <AlertTriangleIcon className="size-4 shrink-0 text-destructive-text" />
          <Badge size="sm" variant="destructive">
            {t("inbox.kindBriefingFailed")}
          </Badge>
          <span className="truncate text-sm font-medium text-foreground">{props.item.title}</span>
        </>
      }
      headerRight={<InboxBriefingFailedHeaderActions {...props} />}
    >
      <InlineCallout
        className="flex-col items-stretch gap-2.5 p-4"
        role="alert"
        tone="danger"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            {t("inbox.briefingSourceSummary", { jobName: run.jobName })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
            <span>
              {t("inbox.briefingTriggerLabel", {
                trigger:
                  run.triggerKind === BRIEFING_TRIGGER_KINDS.byKey.Schedule
                    ? t("briefings.triggerSchedule")
                    : t("briefings.triggerManual"),
              })}
            </span>
            {run.durationMs !== null ? (
              <>
                <span aria-hidden="true" className="text-muted-foreground/60">·</span>
                <span>{t("inbox.briefingDurationLabel", { ms: run.durationMs })}</span>
              </>
            ) : null}
            <span aria-hidden="true" className="text-muted-foreground/60">·</span>
            <span>{formatRelativeTime(run.startedAt, { locale })}</span>
          </div>
        </div>
        <p className="text-sm font-medium text-destructive-text">{t("inbox.briefingFailedTitle")}</p>
        <p className="rounded-md border border-destructive-border bg-background/70 px-3 py-2 text-xs leading-relaxed text-foreground">
          {formatLocalizedBriefingError(run.errorMessage, t("inbox.failedSummaryEmpty"), t)}
        </p>
      </InlineCallout>

      {!props.isReadOnly && (props.onRetryBriefing || props.onDismissBriefing) ? (
        <div className="flex flex-col gap-3 border-t border-[var(--inkade-divider)] pt-4">
          <div className="flex flex-col gap-1">
            <span className="text-xs font-semibold text-foreground">{t("inbox.briefingFailureGuidanceTitle")}</span>
            <p className="text-xs leading-relaxed text-muted-foreground">{t("inbox.briefingFailureGuidanceDesc")}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {props.onRetryBriefing ? (
              <Button
                aria-label={t("inbox.retryBriefing")}
                loading={props.retryBriefingPending}
                onClick={() => props.onRetryBriefing?.(run.jobId, props.item.id)}
                size="xs"
                title={t("inbox.retryBriefing")}
                variant="default"
              >
                <RotateCcwIcon />
                <span>{t("inbox.retryBriefing")}</span>
              </Button>
            ) : null}
            {props.onDismissBriefing ? (
              <Button
                loading={props.dismissBriefingPending}
                onClick={() => props.onDismissBriefing?.(run.id)}
                size="xs"
                variant="outline"
              >
                <ArchiveIcon />
                <span>{t("inbox.dismissBriefing")}</span>
              </Button>
            ) : null}
          </div>
        </div>
      ) : null}
    </InboxDetailShell>
  );
}
