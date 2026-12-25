import { useOptionalSyncEngine } from "@inkade/client-runtime";
import { SYNC_PUSH_ERROR_CODES, type SyncMutationOp } from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  formatSyncMutationLabel,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  readDiscardPreviewStaleFromError,
  type DeadLetterRecord,
  type SyncDiagnosticEntry,
  type SyncEngineState,
} from "@inkade/sync-engine";
import {
  Badge,
  Button,
  CopyButton,
  ERROR_CATEGORY_KEY_MAP,
  InlineCallout,
  resolveUserFacingError,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { AlertTriangleIcon, DownloadIcon, RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import {
  formatSyncPhaseLabel,
  runSyncCallback,
  type OfflineSyncControlProps,
} from "../../../features/sync/index.ts";
import { triggerBrowserDownload } from "../../../lib/escape-export.ts";
import {
  DeadLetterDiscardDialog,
  type DiscardDialogState,
} from "./DeadLetterDiscardDialog.tsx";

interface ExportedDeadLetterState {
  readonly mutationId: string;
  readonly json: string;
}

function isTrashConflictDeadLetter(item: DeadLetterRecord): boolean {
  return (
    item.errorCode === SYNC_PUSH_ERROR_CODES.byKey.Conflict &&
    /in trash|must be restored/i.test(item.errorMessage)
  );
}

function extractTrashConflictDocumentId(op: SyncMutationOp): string | null {
  if (op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
    return op.documentId;
  }
  if (
    (op.op === SYNC_OP_NAMES.byKey.ObjectPatch ||
      op.op === SYNC_OP_NAMES.byKey.ObjectUpsert ||
      op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) &&
    op.entityType === CORE_ENTITY_TYPES.byKey.Document
  ) {
    return op.entityId;
  }
  return null;
}

function buildSyncReplicaVersionKey(state: SyncEngineState): string {
  return `${state.lastSeq}:${state.pendingCount}:${state.inFlightCount}:${state.deadLetterCount}:${state.conflictCount}`;
}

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
  const syncCtx = useOptionalSyncEngine();
  const replicaStore = syncCtx?.replicaStore ?? null;
  const syncEngine = syncCtx?.engine ?? null;
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [exportingId, setExportingId] = useState<string | null>(null);
  const [exported, setExported] = useState<ExportedDeadLetterState | null>(null);
  const [dialog, setDialog] = useState<DiscardDialogState | null>(null);
  const [replicaVersionKey, setReplicaVersionKey] = useState<string>(() =>
    syncEngine ? buildSyncReplicaVersionKey(syncEngine.getState()) : "none",
  );
  const [restoredDocIds, setRestoredDocIds] = useState<ReadonlySet<string>>(() => new Set());

  const trashConflictDocIdsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const item of deadLetters) {
      if (!isTrashConflictDeadLetter(item)) continue;
      const docId = extractTrashConflictDocumentId(item.op);
      if (docId) ids.add(docId);
    }
    return [...ids].sort().join(",");
  }, [deadLetters]);

  useEffect(() => {
    if (!syncEngine || !trashConflictDocIdsKey) return;
    setReplicaVersionKey(buildSyncReplicaVersionKey(syncEngine.getState()));
    return syncEngine.subscribe((nextState) => {
      const nextKey = buildSyncReplicaVersionKey(nextState);
      setReplicaVersionKey((prev) => (prev === nextKey ? prev : nextKey));
    });
  }, [syncEngine, trashConflictDocIdsKey]);

  useEffect(() => {
    if (!replicaStore || !trashConflictDocIdsKey) {
      setRestoredDocIds((prev) => (prev.size === 0 ? prev : new Set()));
      return;
    }
    let cancelled = false;
    const docIds = trashConflictDocIdsKey.split(",");
    void (async () => {
      const nextRestored = new Set<string>();
      for (const docId of docIds) {
        try {
          const entity = await replicaStore.getEntity<{ readonly trashedAt?: string | null }>(
            CORE_ENTITY_TYPES.byKey.Document,
            docId,
          );
          if (entity !== null && entity.data.trashedAt === null) {
            nextRestored.add(docId);
          }
        } catch (error) {
          console.warn("[sync-dead-letters] replica trash check skipped", error);
        }
      }
      if (!cancelled) {
        setRestoredDocIds(nextRestored);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [replicaStore, replicaVersionKey, trashConflictDocIdsKey]);

  if (deadLetters.length === 0 && conflictCount === 0) return null;

  const requestExport = async (mutationId: string): Promise<void> => {
    if (exportingId !== null || !syncProps?.onExportDeadLetter) return;
    setExportingId(mutationId);
    try {
      const payload = await syncProps.onExportDeadLetter(mutationId);
      const json = JSON.stringify(payload, null, 2);
      setExported({ mutationId, json });
      inkadeNotifier.success(t("sync.settingsDeadLetterExportSuccess"));
    } catch (error) {
      inkadeNotifier.error(t("sync.settingsDeadLetterExportFailed"), error);
    } finally {
      setExportingId(null);
    }
  };

  const requestDiscard = async (mutationId: string): Promise<void> => {
    if (previewingId !== null || dialog?.submitting) return;
    if (!syncProps?.onPreviewDiscardDeadLetter) {
      setDialog({
        mutationId,
        preview: null,
        dependentAction: "drop",
        stale: false,
        submitting: false,
        errorMessage: null,
      });
      return;
    }
    setPreviewingId(mutationId);
    try {
      const preview = await syncProps.onPreviewDiscardDeadLetter(mutationId);
      setDialog({
        mutationId,
        preview,
        dependentAction: "drop",
        stale: false,
        submitting: false,
        errorMessage: null,
      });
    } catch (error) {
      inkadeNotifier.error(t("sync.settingsDeadLetterDiscardPreviewFailed"), error);
    } finally {
      setPreviewingId(null);
    }
  };

  const confirmDiscard = async (): Promise<void> => {
    if (!dialog || dialog.submitting || !syncProps?.onDiscardDeadLetter) return;
    setDialog({ ...dialog, submitting: true, errorMessage: null });
    try {
      const options = dialog.preview
        ? {
            dependentAction: dialog.preview.isAtomicGroup ? "drop" : dialog.dependentAction,
            expectedAffectedIds: dialog.preview.affectedMutationIds,
          }
        : undefined;
      await syncProps.onDiscardDeadLetter(dialog.mutationId, options);
      setDialog(null);
    } catch (error) {
      const staleInfo = readDiscardPreviewStaleFromError(error);
      if (staleInfo.isStale) {
        let refreshedPreview = staleInfo.latestPreview;
        if (!refreshedPreview && syncProps.onPreviewDiscardDeadLetter) {
          try {
            refreshedPreview = await syncProps.onPreviewDiscardDeadLetter(dialog.mutationId);
          } catch (refreshError) {
            setDialog({
              ...dialog,
              submitting: false,
              stale: true,
              errorMessage: resolveUserFacingError(refreshError).description,
            });
            return;
          }
        }
        if (refreshedPreview) {
          setDialog({
            mutationId: dialog.mutationId,
            preview: refreshedPreview,
            dependentAction: refreshedPreview.isAtomicGroup ? "drop" : dialog.dependentAction,
            stale: true,
            submitting: false,
            errorMessage: null,
          });
          return;
        }
      }
      setDialog({
        ...dialog,
        submitting: false,
        errorMessage: resolveUserFacingError(error, { isWriteOperation: true }).description,
      });
    }
  };

  const discardPending = Boolean(
    dialog?.submitting || (dialog !== null && syncProps?.busyDeadLetterId === dialog.mutationId),
  );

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
          previewingId === item.mutationId ||
          exportingId === item.mutationId ||
          (dialog?.mutationId === item.mutationId && dialog.submitting);
        const isOversized = item.errorCode === SYNC_PUSH_ERROR_CODES.byKey.PayloadTooLarge;
        const isNonRetryable = item.retryable === false;
        const isTrashConflict = isTrashConflictDeadLetter(item);
        const trashConflictDocId = isTrashConflict
          ? extractTrashConflictDocumentId(item.op)
          : null;
        const isRestoredTrashConflict =
          isTrashConflict && trashConflictDocId !== null && restoredDocIds.has(trashConflictDocId);
        const resolved = resolveUserFacingError(
          {
            code: item.errorCode,
            message: item.errorMessage,
          },
          { isWriteOperation: true },
        );
        const blindRetryBlocked =
          isOversized ||
          resolved.isUnknownWriteOutcome ||
          (isNonRetryable && !isRestoredTrashConflict);
        let deadLetterHint: React.ReactNode = null;
        if (isOversized) {
          deadLetterHint = (
            <span
              className="text-warning-text"
              data-testid={`dead-letter-oversized-hint-${item.mutationId}`}
            >
              {t("sync.settingsDeadLetterOversizedHint")}
            </span>
          );
        } else if (isTrashConflict) {
          deadLetterHint = (
            <span
              className="text-warning-text"
              data-testid={`dead-letter-trash-hint-${item.mutationId}`}
            >
              {t("sync.settingsDeadLetterTrashRestoreHint")}
            </span>
          );
        }
        return (
          <div key={item.mutationId}>
            <SettingRow
              badge={
                <div className="flex items-center gap-1.5">
                  {resolved.category !== "unknown" ? (
                    <Badge size="sm" variant="outline">
                      {t(ERROR_CATEGORY_KEY_MAP[resolved.category])}
                    </Badge>
                  ) : null}
                  <Badge size="sm" variant="destructive">
                    {isOversized
                      ? t("sync.settingsDeadLetterOversizedBadge")
                      : t("sync.deadLetterFailedBadge")}
                  </Badge>
                </div>
              }
              description={
                <span className="flex flex-col gap-1">
                  <span className="break-words">{resolved.description}</span>
                  {deadLetterHint}
                  <span className="text-[11px] text-muted-foreground">
                    {formatTimestamp(item.failedAt, { variant: "short" })}
                  </span>
                </span>
              }
              title={
                <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                  <AlertTriangleIcon className="size-3.5 text-destructive-text" />
                  <span>{formatSyncMutationLabel(item.op)}</span>
                </span>
              }
            >
              <div className="flex shrink-0 items-center gap-1.5">
                {syncProps?.onExportDeadLetter ? (
                  <Button
                    data-testid={`dead-letter-export-btn-${item.mutationId}`}
                    disabled={itemBusy}
                    onClick={() => {
                      void requestExport(item.mutationId);
                    }}
                    size="xs"
                    variant="outline"
                  >
                    <DownloadIcon className="size-3.5" />
                    <span>{t("sync.settingsDeadLetterExport")}</span>
                  </Button>
                ) : null}
                {syncProps?.onRetryDeadLetter ? (
                  <Button
                    data-allow-blind-retry={blindRetryBlocked ? "false" : "true"}
                    data-testid={`dead-letter-retry-btn-${item.mutationId}`}
                    data-unknown-write-outcome={resolved.isUnknownWriteOutcome ? "true" : "false"}
                    disabled={itemBusy || blindRetryBlocked}
                    loading={itemBusy && exportingId !== item.mutationId}
                    onClick={() =>
                      runSyncCallback(
                        () => syncProps.onRetryDeadLetter?.(item.mutationId),
                        t("common.unknownError"),
                      )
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
                    onClick={() => {
                      void requestDiscard(item.mutationId);
                    }}
                    size="xs"
                    variant="ghost"
                  >
                    <TrashIcon className="size-3.5" />
                    <span>{t("sync.settingsDeadLetterDiscard")}</span>
                  </Button>
                ) : null}
              </div>
            </SettingRow>
            {resolved.technicalDetail ? (
              <details className="px-4 pb-3 text-[11px] text-muted-foreground sm:px-5">
                <summary className="cursor-pointer select-none">
                  {t("common.errorTechnicalDetails")}
                </summary>
                <div className="mt-1 flex flex-col gap-1.5">
                  <pre className="max-h-24 overflow-auto whitespace-pre-wrap break-words font-mono">
                    {resolved.technicalDetail}
                  </pre>
                  <div className="flex justify-end">
                    <CopyButton
                      copiedLabel={t("errors.technicalDetailsCopied")}
                      label={t("errors.copyTechnicalDetails")}
                      showLabel
                      size="xs"
                      value={resolved.technicalDetail}
                      variant="outline"
                    />
                  </div>
                </div>
              </details>
            ) : null}
          </div>
        );
      })}
      {exported ? (
        <div
          className="flex flex-col gap-2 border-t border-border/60 px-4 py-3 sm:px-5"
          data-testid="dead-letter-export-preview"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-medium text-foreground">
              {t("sync.settingsDeadLetterExportPreviewTitle", { id: exported.mutationId })}
            </span>
            <div className="flex items-center gap-1.5">
              <CopyButton
                copiedLabel={t("common.copied")}
                label={t("settings.copyDiagnosticsBtn")}
                showLabel
                size="xs"
                value={exported.json}
                variant="outline"
              />
              <Button
                onClick={() =>
                  triggerBrowserDownload(
                    exported.json,
                    `dead-letter-${exported.mutationId}.json`,
                    "application/json",
                  )
                }
                size="xs"
                variant="outline"
              >
                <DownloadIcon className="size-3.5" />
                <span>{t("sync.settingsDeadLetterExportDownload")}</span>
              </Button>
            </div>
          </div>
          <pre className="max-h-48 overflow-auto rounded-md border border-border/70 bg-background p-2.5 font-mono text-[11px] leading-relaxed text-foreground">
            {exported.json}
          </pre>
        </div>
      ) : null}
    </SettingsGroup>
    <DeadLetterDiscardDialog
      dialog={dialog}
      onConfirm={() => {
        void confirmDiscard();
      }}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) setDialog(null);
      }}
      onSelectAction={(action) => {
        if (dialog) setDialog({ ...dialog, dependentAction: action });
      }}
      pending={discardPending}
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
