import type { AgentBriefingJobRecord, AgentBriefingRunRecord, AuditBatchId, DocumentId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button } from "@inkade/ui";
import { ExternalLinkIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../shell/dates.ts";
import { formatLocalizedBriefingError, formatLocalizedBriefingSummary } from "./briefings-i18n.ts";
import { BRIEFING_RUN_STATUSES, BRIEFING_TRIGGER_KINDS } from "@inkade/core";

export function BriefingStatusBadge({
  status,
}: {
  readonly status: AgentBriefingRunRecord["status"];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (status === BRIEFING_RUN_STATUSES.byKey.Failed) {
    return <Badge size="sm" variant="destructive">{t("briefings.statusFailed")}</Badge>;
  }
  if (status === BRIEFING_RUN_STATUSES.byKey.Dispatched) {
    return (
      <Badge
        data-briefing-status="dispatched"
        size="sm"
        title={t("settings.briefingStatusDispatchedHint")}
        variant="info"
      >
        {t("briefings.statusDispatched")}
      </Badge>
    );
  }
  return (
    <Badge
      data-briefing-status="written"
      size="sm"
      title={t("settings.briefingStatusWrittenHint")}
      variant="success"
    >
      {t("briefings.statusSucceeded")}
    </Badge>
  );
}

export interface BriefingRunHistoryProps {
  readonly job: AgentBriefingJobRecord;
  readonly runs: readonly AgentBriefingRunRecord[];
  readonly isReadOnly: boolean;
  readonly isRunningThis: boolean;
  readonly undoingBatchId: AuditBatchId | null;
  readonly onRunNow: (job: AgentBriefingJobRecord) => Promise<void>;
  readonly onOpenDoc: (docId: DocumentId) => void;
  readonly onUndoBatch: (batchId: AuditBatchId) => Promise<void>;
}

export function BriefingRunHistory({
  job,
  runs,
  isReadOnly,
  isRunningThis,
  undoingBatchId,
  onRunNow,
  onOpenDoc,
  onUndoBatch,
}: BriefingRunHistoryProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
      <span className="text-[11px] font-medium text-muted-foreground">
        {t("briefings.recentRunsTitle")}
      </span>
      {runs.length === 0 ? (
        <p className="text-[11px] text-muted-foreground/80">
          {t("briefings.recentRunsEmpty")}
        </p>
      ) : (
        <div className="flex flex-col gap-1.5">
          {runs.map((run) => {
            const localizedSummary =
              run.status === BRIEFING_RUN_STATUSES.byKey.Failed
                ? formatLocalizedBriefingError(run.errorMessage, t("inbox.failedSummaryEmpty"), t)
                : formatLocalizedBriefingSummary(run.summary, job.name, t);
            return (
              <div
                className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border/50 bg-muted/20 px-2.5 py-1.5 text-xs"
                key={run.id}
              >
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                  <BriefingStatusBadge status={run.status} />
                  <span className="text-[11px] text-muted-foreground">
                    {run.triggerKind === BRIEFING_TRIGGER_KINDS.byKey.Schedule
                      ? t("briefings.triggerSchedule")
                      : t("briefings.triggerManual")}
                  </span>
                  <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
                    {formatTimestamp(run.startedAt, { variant: "short" })}
                  </span>
                  <span className="min-w-0 truncate text-[11px] text-foreground">
                    {localizedSummary}
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {run.status === BRIEFING_RUN_STATUSES.byKey.Failed && !isReadOnly ? (
                    <Button
                      disabled={isRunningThis}
                      loading={isRunningThis}
                      onClick={() => void onRunNow(job)}
                      size="xs"
                      variant="ghost"
                    >
                      <RotateCcwIcon />
                      <span>{t("briefings.retryNowBtn")}</span>
                    </Button>
                  ) : null}
                  {run.documentId ? (
                    <Button onClick={() => onOpenDoc(run.documentId!)} size="xs" variant="outline">
                      <ExternalLinkIcon />
                      <span>{t("briefings.openTargetDoc")}</span>
                    </Button>
                  ) : null}
                  {!isReadOnly && run.batchId && run.status === BRIEFING_RUN_STATUSES.byKey.Succeeded ? (
                    <Button
                      loading={undoingBatchId === run.batchId}
                      onClick={() => void onUndoBatch(run.batchId!)}
                      size="xs"
                      variant="outline"
                    >
                      <RotateCcwIcon />
                      <span>{t("briefings.undoBatchBtn")}</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
