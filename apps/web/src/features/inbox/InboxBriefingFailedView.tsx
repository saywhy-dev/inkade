import {
  formatRelativeTime,
  type BriefingJobId,
  type BriefingRunId,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Menu, MenuItem, MenuPopup, MenuTrigger } from "@inkade/ui";
import { ArchiveIcon } from "@solar-icons/react/linear/archive";
import { ArrowLeftIcon } from "@solar-icons/react/linear/arrow-left";
import { DangerTriangleIcon } from "@solar-icons/react/linear/danger-triangle";
import { MenuDotsIcon } from "@solar-icons/react/linear/menu-dots";
import { RotateAnticlockwiseIcon } from "@solar-icons/react/linear/rotate-anticlockwise";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import { InboxDetailShell } from "./InboxDetailShell.tsx";
import type { UnifiedInboxItem } from "./types.ts";

export function InboxBriefingFailedView({
  item,
  targetDoc,
  metaControls,
  retryBriefingPending,
  dismissBriefingPending,
  onBackToQueue,
  onOpenDocument,
  onOpenThreads,
  onRetryBriefing,
  onDismissBriefing,
}: {
  readonly item: Extract<UnifiedInboxItem, { kind: "briefing_failed" }>;
  readonly targetDoc: DocumentSummary | undefined;
  readonly metaControls: React.ReactNode;
  readonly retryBriefingPending: boolean;
  readonly dismissBriefingPending: boolean;
  readonly onBackToQueue: () => void;
  readonly onOpenDocument: (docId: DocumentId) => void;
  readonly onOpenThreads: (conflictMode?: boolean) => void;
  readonly onRetryBriefing?: ((jobId: BriefingJobId, itemId: string) => void) | undefined;
  readonly onDismissBriefing?: ((runId: BriefingRunId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const run = item.briefingRun;

  return (
    <InboxDetailShell
      headerLeft={
        <>
          <Button
            aria-label={t("inbox.backToQueue")}
            className="md:hidden"
            onClick={onBackToQueue}
            size="icon-xs"
            variant="ghost"
          >
            <ArrowLeftIcon />
          </Button>
          <DangerTriangleIcon className="size-4 shrink-0 text-destructive" />
          <Badge size="sm" variant="destructive">
            {t("inbox.kindBriefingFailed")}
          </Badge>
          <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
        </>
      }
      headerRight={
        <>
          {metaControls}
          <span aria-hidden="true" className="mx-0.5 hidden h-3.5 w-px bg-border/70 sm:inline-block" />
          {onRetryBriefing ? (
            <Button
              loading={retryBriefingPending}
              onClick={() => onRetryBriefing(run.jobId, item.id)}
              size="xs"
              variant="secondary"
            >
              <RotateAnticlockwiseIcon />
              <span>{t("inbox.retryBriefing")}</span>
            </Button>
          ) : null}
          <Menu>
            <MenuTrigger
              render={
                <Button aria-label={t("document.moreActionsAria")} size="icon-xs" variant="ghost" />
              }
            >
              <MenuDotsIcon />
            </MenuTrigger>
            <MenuPopup align="end">
              {onDismissBriefing ? (
                <MenuItem
                  disabled={dismissBriefingPending}
                  onClick={() => onDismissBriefing(run.id)}
                >
                  <ArchiveIcon />
                  <span>{t("inbox.dismissBriefing")}</span>
                </MenuItem>
              ) : null}
              {targetDoc ? (
                <MenuItem onClick={() => onOpenDocument(targetDoc.id)}>
                  <SquareTopDownIcon />
                  <span>{t("inbox.openDocForConflict")}</span>
                </MenuItem>
              ) : null}
              <MenuItem onClick={() => onOpenThreads(false)}>
                <SquareTopDownIcon />
                <span>{t("inbox.openThreadsConsole")}</span>
              </MenuItem>
            </MenuPopup>
          </Menu>
        </>
      }
    >
      <div className="flex flex-col gap-2.5 rounded-lg border border-destructive/30 bg-destructive/5 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">
            {t("inbox.briefingSourceSummary", { jobName: run.jobName })}
          </span>
          <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
            <span>
              {t("inbox.briefingTriggerLabel", {
                trigger:
                  run.triggerKind === "schedule"
                    ? t("briefings.triggerSchedule")
                    : t("briefings.triggerManual"),
              })}
            </span>
            {run.durationMs !== null ? (
              <>
                <span aria-hidden="true" className="text-muted-foreground/60">
                  ·
                </span>
                <span>{t("inbox.briefingDurationLabel", { ms: run.durationMs })}</span>
              </>
            ) : null}
            <span aria-hidden="true" className="text-muted-foreground/60">
              ·
            </span>
            <span>{formatRelativeTime(run.startedAt, { locale })}</span>
          </div>
        </div>
        <p className="text-sm font-medium text-destructive">{t("inbox.briefingFailedTitle")}</p>
        <p className="whitespace-pre-wrap rounded-md border border-destructive/20 bg-background/70 px-3 py-2 font-mono text-xs text-foreground">
          {run.errorMessage || t("inbox.failedSummaryEmpty")}
        </p>
      </div>

      <div className="flex flex-col gap-3 rounded-lg border border-border bg-card/60 p-4">
        <div className="flex flex-col gap-1">
          <span className="text-xs font-semibold text-foreground">
            {t("inbox.briefingFailureGuidanceTitle")}
          </span>
          <p className="text-xs leading-relaxed text-muted-foreground">
            {t("inbox.briefingFailureGuidanceDesc")}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {onRetryBriefing ? (
            <Button
              loading={retryBriefingPending}
              onClick={() => onRetryBriefing(run.jobId, item.id)}
              size="xs"
              variant="default"
            >
              <RotateAnticlockwiseIcon />
              <span>{t("inbox.retryBriefing")}</span>
            </Button>
          ) : null}
          {onDismissBriefing ? (
            <Button
              loading={dismissBriefingPending}
              onClick={() => onDismissBriefing(run.id)}
              size="xs"
              variant="outline"
            >
              <ArchiveIcon />
              <span>{t("inbox.dismissBriefing")}</span>
            </Button>
          ) : null}
        </div>
      </div>
    </InboxDetailShell>
  );
}
