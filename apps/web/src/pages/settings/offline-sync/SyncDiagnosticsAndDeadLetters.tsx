import { useInkadeTranslation } from "@inkade/i18n";
import type {
  DeadLetterRecord,
  DiscardDependentAction,
  DiscardMutationPreview,
  SyncDiagnosticEntry,
  SyncEngineState,
} from "@inkade/sync-engine";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Badge,
  Button,
  CopyButton,
  InlineCallout,
  resolveUserFacingError,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { AlertTriangleIcon, RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import {
  formatSyncMutationLabel,
  formatSyncPhaseLabel,
  runSyncCallback,
  type OfflineSyncControlProps,
} from "../../../features/sync/index.ts";

interface DiscardDialogState {
  readonly mutationId: string;
  readonly preview: DiscardMutationPreview | null;
  readonly dependentAction: DiscardDependentAction;
  readonly stale: boolean;
  readonly submitting: boolean;
  readonly errorMessage: string | null;
}

function readDiscardPreviewStaleFromError(error: unknown): {
  readonly isStale: boolean;
  readonly latestPreview: DiscardMutationPreview | null;
} {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    (error as { readonly code?: unknown }).code !== "DISCARD_PREVIEW_STALE"
  ) {
    return { isStale: false, latestPreview: null };
  }
  const details = (error as { readonly details?: { readonly latestPreview?: unknown } }).details;
  const candidate = details?.latestPreview;
  if (
    typeof candidate === "object" &&
    candidate !== null &&
    "affectedMutationIds" in candidate &&
    "targetMutationId" in candidate
  ) {
    return { isStale: true, latestPreview: candidate as DiscardMutationPreview };
  }
  return { isStale: true, latestPreview: null };
}

function DeadLetterDiscardDialog({
  dialog,
  pending,
  onSelectAction,
  onConfirm,
  onOpenChange,
}: {
  readonly dialog: DiscardDialogState | null;
  readonly pending: boolean;
  readonly onSelectAction: (action: DiscardDependentAction) => void;
  readonly onConfirm: () => void;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const preview = dialog?.preview ?? null;
  const hasDependents = Boolean(preview?.hasDependents);
  const canDetach = Boolean(preview?.hasDependents && !preview.isAtomicGroup);
  const confirmLabel =
    hasDependents && preview
      ? dialog?.dependentAction === "keep_detached"
        ? t("sync.settingsDeadLetterDiscardConfirmDetach")
        : t("sync.settingsDeadLetterDiscardConfirmAll", { count: preview.totalCount })
      : t("sync.settingsDeadLetterDiscard");

  return (
    <AlertDialog
      onOpenChange={(nextOpen) => {
        if (!nextOpen && pending) return;
        onOpenChange(nextOpen);
      }}
      open={dialog !== null}
    >
      <AlertDialogPopup data-testid="sync-dead-letter-discard-confirm">
        <AlertDialogHeader>
          <AlertDialogTitle>{t("sync.settingsDeadLetterDiscardConfirmTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("sync.settingsDeadLetterDiscardConfirmDesc")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {dialog?.stale ? (
          <InlineCallout
            icon={<AlertTriangleIcon />}
            title={t("sync.settingsDeadLetterDiscardStaleWarning")}
            tone="warning"
          />
        ) : null}
        {hasDependents && preview ? (
          <div className="flex flex-col gap-3 text-xs text-foreground">
            <p className="rounded-md border border-border/70 bg-muted/40 p-2.5 leading-relaxed">
              {t("sync.settingsDeadLetterDiscardAffectedSummary", {
                total: preview.totalCount,
                sameGroup: preview.sameGroupCount,
                transitive: preview.transitiveDependentCount,
              })}
            </p>
            {preview.isAtomicGroup ? (
              <InlineCallout
                icon={<AlertTriangleIcon />}
                title={t("sync.settingsDeadLetterDiscardAtomicNotice")}
                tone="warning"
              />
            ) : null}
            {canDetach ? (
              <div className="flex flex-col gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">
                  {t("sync.settingsDeadLetterDiscardActionLabel")}
                </span>
                <SegmentedControl
                  aria-label={t("sync.settingsDeadLetterDiscardActionLabel")}
                  className="w-full"
                  size="sm"
                >
                  <SegmentedControlItem
                    className="flex-1"
                    data-testid="dead-letter-action-drop"
                    onClick={() => onSelectAction("drop")}
                    pressed={dialog?.dependentAction === "drop"}
                  >
                    {t("sync.settingsDeadLetterDiscardActionDrop")}
                  </SegmentedControlItem>
                  <SegmentedControlItem
                    className="flex-1"
                    data-testid="dead-letter-action-keep-detached"
                    onClick={() => onSelectAction("keep_detached")}
                    pressed={dialog?.dependentAction === "keep_detached"}
                  >
                    {t("sync.settingsDeadLetterDiscardActionDetach")}
                  </SegmentedControlItem>
                </SegmentedControl>
              </div>
            ) : null}
          </div>
        ) : null}
        {dialog?.errorMessage ? (
          <InlineCallout
            icon={<AlertTriangleIcon />}
            title={dialog.errorMessage}
            tone="danger"
          />
        ) : null}
        <AlertDialogFooter>
          <AlertDialogClose render={<Button disabled={pending} variant="outline" />}>
            {t("common.cancel")}
          </AlertDialogClose>
          <Button disabled={pending} loading={pending} onClick={onConfirm} variant="destructive">
            {confirmLabel}
          </Button>
        </AlertDialogFooter>
      </AlertDialogPopup>
    </AlertDialog>
  );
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
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DiscardDialogState | null>(null);
  if (deadLetters.length === 0 && conflictCount === 0) return null;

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
        errorMessage: resolveUserFacingError(error).description,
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
          (dialog?.mutationId === item.mutationId && dialog.submitting);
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
        );
      })}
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
