import { useInkadeTranslation } from "@inkade/i18n";
import type { DeadLetterRecord, SyncDiagnosticEntry, SyncEngineState } from "@inkade/sync-engine";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  CopyButton,
  InlineCallout,
  resolveUserFacingError,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { AlertTriangleIcon, RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { usePendingConfirm } from "../../../lib/use-pending-confirm.ts";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import {
  formatSyncMutationLabel,
  formatSyncPhaseLabel,
  runSyncCallback,
  type OfflineSyncControlProps,
} from "../../../features/sync/index.ts";

export function SyncDeadLettersCard({
  deadLetters,
  conflictCount = 0,
  syncProps,
}: {
  readonly deadLetters: readonly DeadLetterRecord[];
  readonly conflictCount?: number | undefined;
  readonly syncProps: OfflineSyncControlProps | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const discardConfirm = usePendingConfirm<string>((mutationId) =>
    syncProps?.onDiscardDeadLetter?.(mutationId),
  );
  if (deadLetters.length === 0 && conflictCount === 0) return null;

  const discardPendingForTarget =
    discardConfirm.target !== null && syncProps?.busyDeadLetterId === discardConfirm.target;

  return (
    <>
    <SettingsGroup
      description={deadLetters.length > 0 ? t("sync.settingsDeadLettersDesc") : undefined}
      title={
        deadLetters.length > 0
          ? t("sync.settingsDeadLettersTitle", { count: deadLetters.length })
          : t("sync.statusConflict", { count: conflictCount })
      }
    >
      {conflictCount > 0 ? (
        <div className="px-4 py-3 sm:px-5">
          <InlineCallout
            icon={<AlertTriangleIcon />}
            title={t("sync.statusConflict", { count: conflictCount })}
            tone="warning"
          />
        </div>
      ) : null}

      {deadLetters.map((item) => {
        const itemBusy =
          syncProps?.busyDeadLetterId === item.mutationId ||
          (discardConfirm.target === item.mutationId && discardConfirm.pending);
        const resolved = resolveUserFacingError({
          code: item.errorCode,
          message: item.errorMessage,
        });
        return (
          <SettingRow
            badge={<Badge size="sm" variant="destructive">{t("sync.deadLetterFailedBadge")}</Badge>}
            description={
              <span className="flex flex-col gap-1">
                <span className="break-words">{resolved.description}</span>
                <span className="text-[11px] text-muted-foreground">
                  {formatTimestamp(item.failedAt, { variant: "short" })}
                </span>
                {resolved.technicalDetail ? (
                  <details className="text-[11px] text-muted-foreground">
                    <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                    <pre className="mt-1 max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                      {resolved.technicalDetail}
                    </pre>
                  </details>
                ) : null}
              </span>
            }
            key={item.mutationId}
            title={
              <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                <AlertTriangleIcon className="size-3.5 text-destructive-text" />
                <span>{formatSyncMutationLabel(item.op)}</span>
              </span>
            }
          >
            <div className="flex shrink-0 items-center gap-1.5">
              {syncProps?.onRetryDeadLetter ? (
                <Button
                  disabled={itemBusy}
                  loading={itemBusy}
                  onClick={() =>
                    runSyncCallback(() => syncProps.onRetryDeadLetter?.(item.mutationId), t("common.unknownError"))
                  }
                  size="xs"
                  variant="outline"
                >
                  <RotateCcwIcon className="size-3.5" />
                  <span>{t("sync.settingsDeadLetterRetry")}</span>
                </Button>
              ) : null}
              {syncProps?.onDiscardDeadLetter ? (
                <Button
                  disabled={itemBusy}
                  onClick={() => discardConfirm.requestOpen(item.mutationId)}
                  size="xs"
                  variant="ghost"
                >
                  <TrashIcon className="size-3.5" />
                  <span>{t("sync.settingsDeadLetterDiscard")}</span>
                </Button>
              ) : null}
            </div>
          </SettingRow>
        );
      })}
    </SettingsGroup>
    <ConfirmActionDialog
      confirmLabel={t("sync.settingsDeadLetterDiscard")}
      description={t("sync.settingsDeadLetterDiscardConfirmDesc")}
      destructive
      onConfirm={discardConfirm.confirm}
      onOpenChange={discardConfirm.handleOpenChange}
      open={discardConfirm.open}
      pending={discardConfirm.pending || discardPendingForTarget}
      testId="sync-dead-letter-discard-confirm"
      title={t("sync.settingsDeadLetterDiscardConfirmTitle")}
    />
    </>
  );
}

export function SyncDiagnosticsCard({
  engineState,
  latestDiagnostics,
  diagnosticsPlainText,
  syncDiagnosticsJson,
}: {
  readonly engineState: SyncEngineState;
  readonly latestDiagnostics: readonly SyncDiagnosticEntry[];
  readonly diagnosticsPlainText: string;
  readonly syncDiagnosticsJson: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const epochSeqSummary = t("sync.settingsEpochSeqValue", {
    epoch: engineState.syncEpoch ?? "—",
    seq: engineState.lastSeq,
  });

  return (
    <>
      <SettingRow layout="vertical" title={t("sync.settingsPhaseLabel")}>
        <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-background/60 p-3 text-xs sm:grid-cols-4">
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.settingsPhaseLabel")}</div>
            <div className="truncate font-medium text-foreground" data-testid="sync-engine-phase">
              {formatSyncPhaseLabel(engineState.phase, t)}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.settingsNamespaceLabel")}</div>
            <div className="truncate font-mono text-foreground" data-testid="sync-engine-namespace">
              {engineState.namespace}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.settingsEpochSeqLabel")}</div>
            <div className="truncate font-mono text-foreground" data-testid="sync-engine-seq">
              {epochSeqSummary}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.metricLastSync")}</div>
            <div className="truncate text-foreground">
              {engineState.lastSyncAt
                ? formatTimestamp(engineState.lastSyncAt, { variant: "short" })
                : t("sync.neverSynced")}
            </div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.metricPendingOutbox")}</div>
            <div className="font-medium tabular-nums text-foreground">{engineState.pendingCount}</div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.metricConflicts")}</div>
            <div className="font-medium tabular-nums text-foreground">{engineState.conflictCount}</div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.metricDeadLetters")}</div>
            <div className="font-medium tabular-nums text-foreground">{engineState.deadLetterCount}</div>
          </div>
          <div className="min-w-0">
            <div className="text-[11px] text-muted-foreground">{t("sync.metricPendingBlobs")}</div>
            <div className="font-medium tabular-nums text-foreground">{engineState.pendingBlobCount}</div>
          </div>
        </div>
      </SettingRow>

      <SettingRow
        description={t("sync.settingsDiagnosticsDesc")}
        layout="vertical"
        title={
          <div className="flex w-full items-center justify-between gap-2">
            <span>{t("sync.settingsDiagnosticsTitle")}</span>
            <CopyButton
              copiedLabel={t("settings.diagnosticsCopied")}
              label={t("settings.copyDiagnosticsBtn")}
              showLabel
              size="xs"
              value={syncDiagnosticsJson}
              variant="outline"
            />
          </div>
        }
      >
        {latestDiagnostics.length === 0 ? (
          <p className="text-xs text-muted-foreground">{t("sync.settingsDiagnosticsEmpty")}</p>
        ) : (
          <pre
            aria-label={t("sync.settingsDiagnosticsTitle")}
            className="max-h-64 overflow-y-auto overflow-x-auto rounded-lg border border-border/70 bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground"
            data-testid="sync-diagnostics-log"
            tabIndex={0}
          >
            {diagnosticsPlainText}
          </pre>
        )}
      </SettingRow>
    </>
  );
}
