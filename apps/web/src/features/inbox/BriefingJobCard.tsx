import type { AgentBriefingJobRecord, AgentBriefingRunRecord, AuditBatchId, DocumentId } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, Card, ConfirmActionDialog, InlineCallout, Switch } from "@inkade/ui";
import { PencilIcon, PlayIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { usePendingConfirm } from "../../lib/use-pending-confirm.ts";
import { formatTimestamp } from "../shell/dates.ts";
import { BriefingRunHistory, BriefingStatusBadge } from "./BriefingRunHistory.tsx";
import { formatLocalizedBriefingError } from "./briefings-i18n.ts";
import { formatCronHumanReadable } from "./cron-format.ts";
import { BRIEFING_EXECUTION_PATHS, BRIEFING_RUN_STATUSES, BRIEFING_TARGET_MODES } from "@inkade/core";

export interface BriefingJobCardProps {
  readonly job: AgentBriefingJobRecord;
  readonly runs: readonly AgentBriefingRunRecord[];
  readonly isReadOnly: boolean;
  readonly isRunningThis: boolean;
  readonly isTogglingThis?: boolean | undefined;
  readonly surface?: "standalone" | "embedded" | undefined;
  readonly deletingPending: boolean;
  readonly undoingBatchId: AuditBatchId | null;
  readonly onToggleEnabled: (job: AgentBriefingJobRecord, enabled: boolean) => Promise<void>;
  readonly onRunNow: (job: AgentBriefingJobRecord) => Promise<void>;
  readonly onEdit: (job: AgentBriefingJobRecord) => void;
  readonly onDelete: (job: AgentBriefingJobRecord) => Promise<void>;
  readonly onOpenDoc: (docId: DocumentId) => void;
  readonly onUndoBatch: (batchId: AuditBatchId) => Promise<void>;
}

export function BriefingJobCard({
  job,
  runs,
  isReadOnly,
  isRunningThis,
  isTogglingThis = false,
  surface = "standalone",
  deletingPending,
  undoingBatchId,
  onToggleEnabled,
  onRunNow,
  onEdit,
  onDelete,
  onOpenDoc,
  onUndoBatch,
}: BriefingJobCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const deleteConfirm = usePendingConfirm<AgentBriefingJobRecord>(onDelete, {
    externalPending: deletingPending,
  });
  const scheduleLabel = formatCronHumanReadable(job.cronExpr, t, locale);
  const nextRunFormatted = job.nextRunAt ? formatTimestamp(job.nextRunAt, { variant: "short" }) : null;
  const lastRunFormatted = job.lastRunAt ? formatTimestamp(job.lastRunAt, { variant: "short" }) : null;
  const failedRun = runs.find((run) => run.status === BRIEFING_RUN_STATUSES.byKey.Failed && run.dismissedAt === null);

  return (
    <Card
      className="gap-2.5 bg-background p-3.5"
      data-briefing-job-id={job.id}
      surface={surface}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-sm font-medium text-foreground">{job.name}</span>
            <Badge size="sm" variant="secondary">
              {job.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde
                ? t("briefings.pathExternalAde")
                : t("briefings.pathBuiltinRag")}
            </Badge>
            <Badge size="sm" variant="outline">
              {job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection
                ? t("briefings.modeDailySection")
                : t("briefings.modeSpaceArticle")}
            </Badge>
            {job.lastStatus ? <BriefingStatusBadge status={job.lastStatus} /> : null}
          </div>
          {job.description ? (
            <p className="mt-1 text-xs text-muted-foreground">{job.description}</p>
          ) : null}
          {failedRun ? (
            <InlineCallout
              actions={
                !isReadOnly ? (
                  <Button onClick={() => onEdit(job)} size="xs" type="button" variant="outline">
                    {t("briefings.failureFixBtn")}
                  </Button>
                ) : null
              }
              className="mt-2 px-2 py-1.5"
              role="alert"
              testId="briefing-failure-banner"
              title={t("briefings.failureTitle")}
              tone="danger"
            >
              <span className="break-words">
                {formatLocalizedBriefingError(failedRun.errorMessage, t("briefings.failureUnknown"), t)}
              </span>
            </InlineCallout>
          ) : null}
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span title={job.cronExpr}>
              {t("briefings.cronLabel")}: {scheduleLabel} · {job.timezone}
            </span>
            <span>
              {t("briefings.nextRunLabel")}:{" "}
              {job.enabled ? (nextRunFormatted ?? t("briefings.neverRunLabel")) : t("briefings.pausedLabel")}
            </span>
            <span>
              {t("briefings.lastRunLabel")}: {lastRunFormatted ?? t("briefings.neverRunLabel")}
            </span>
          </div>
        </div>

        {!isReadOnly ? (
          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Switch
              aria-label={t("briefings.fieldEnabled")}
              checked={job.enabled}
              disabled={isTogglingThis}
              onCheckedChange={(checked) => void onToggleEnabled(job, Boolean(checked))}
            />
            <Button
              loading={isRunningThis}
              onClick={() => void onRunNow(job)}
              size="xs"
              variant="outline"
            >
              <PlayIcon />
              <span>{isRunningThis ? t("briefings.runningBtn") : t("briefings.runNowBtn")}</span>
            </Button>
            <Button onClick={() => onEdit(job)} size="xs" variant="ghost">
              <PencilIcon />
              <span>{t("briefings.editBtn")}</span>
            </Button>
            <Button
              disabled={deleteConfirm.pending}
              onClick={() => deleteConfirm.requestOpen(job)}
              size="xs"
              variant="ghost"
            >
              <TrashIcon />
              <span>{t("briefings.deleteBtn")}</span>
            </Button>
          </div>
        ) : null}
      </div>

      <BriefingRunHistory
        isReadOnly={isReadOnly}
        isRunningThis={isRunningThis}
        job={job}
        onOpenDoc={onOpenDoc}
        onRunNow={onRunNow}
        onUndoBatch={onUndoBatch}
        runs={runs}
        undoingBatchId={undoingBatchId}
      />
      <ConfirmActionDialog
        confirmLabel={t("briefings.deleteBtn")}
        description={
          <span className="flex flex-col gap-2">
            <span>{t("briefings.deleteConfirmDesc", { name: job.name })}</span>
            <span className="rounded-md border border-warning-border bg-warning-subtle px-2.5 py-1.5 text-xs text-warning-text">
              {t("settings.briefingDeleteHistoryWarning")}
            </span>
            {job.enabled ? (
              <span>
                <Button
                  data-testid="briefing-pause-instead-btn"
                  onClick={() => {
                    deleteConfirm.handleOpenChange(false);
                    void onToggleEnabled(job, false);
                  }}
                  size="xs"
                  type="button"
                  variant="outline"
                >
                  {t("settings.briefingPauseInsteadBtn")}
                </Button>
              </span>
            ) : null}
          </span>
        }
        destructive
        onConfirm={deleteConfirm.confirm}
        onOpenChange={deleteConfirm.handleOpenChange}
        open={deleteConfirm.open}
        pending={deleteConfirm.pending}
        testId="briefing-job-delete-confirm"
        title={t("briefings.deleteConfirmTitle")}
      />
    </Card>
  );
}
