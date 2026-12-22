import {
  BATCH_ROLLBACK_COMPENSATION_MODES,
  BATCH_ROLLBACK_IRREVERSIBLE_REASONS,
  type AuditBatchId,
  type BatchRollbackCompensationMode,
  type BatchRollbackConflict,
  type BatchRollbackIrreversibleReason,
  type BatchRollbackPreviewItem,
  type BatchRollbackPreviewResult,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Checkbox,
  CopyButton,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  InlineCallout,
  Skeleton,
} from "@inkade/ui";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  InfoCircleIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";

export interface AuditBatchRollbackPreviewDialogProps {
  readonly batchId: AuditBatchId | null;
  readonly preview: BatchRollbackPreviewResult | undefined;
  readonly conflicts?: readonly BatchRollbackConflict[] | undefined;
  readonly isPending: boolean;
  readonly isError: boolean;
  readonly rollingBack: boolean;
  readonly onRetry: () => void;
  readonly onClose: () => void;
  readonly onConfirmRollback: (batchId: AuditBatchId, options: { readonly force: boolean }) => void;
}

function getCompensationLabel(
  mode: BatchRollbackCompensationMode | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string | null {
  switch (mode) {
    case BATCH_ROLLBACK_COMPENSATION_MODES.byKey.RestoreRevision:
      return t("settings.auditPreviewCompRestore");
    case BATCH_ROLLBACK_COMPENSATION_MODES.byKey.MoveToTrash:
      return t("settings.auditPreviewCompTrash");
    case BATCH_ROLLBACK_COMPENSATION_MODES.byKey.PurgeCreated:
      return t("settings.auditPreviewCompPurge");
    case BATCH_ROLLBACK_COMPENSATION_MODES.byKey.UndoEntity:
      return t("settings.auditPreviewCompUndoEntity");
    case BATCH_ROLLBACK_COMPENSATION_MODES.byKey.DeleteEmptySpace:
      return t("settings.auditPreviewCompDeleteSpace");
    default:
      return null;
  }
}

function getIrreversibleReasonLabel(
  code: BatchRollbackIrreversibleReason | null,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  switch (code) {
    case BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.PermissionNarrowed:
      return t("settings.auditPreviewReasonPermission");
    case BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.RevisionMissing:
      return t("settings.auditPreviewReasonRevisionMissing");
    case BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.AlreadyReversed:
      return t("settings.auditPreviewReasonAlreadyReversed");
    case BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.EntityTrashed:
      return t("settings.auditPreviewReasonTrashed");
    case BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.EntityNotFound:
      return t("settings.auditPreviewReasonNotFound");
    case BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.NonEmptySpace:
      return t("settings.auditPreviewReasonNonEmptySpace");
    default:
      return t("settings.auditPreviewReasonUnsupported");
  }
}

function buildRedactedDiagnostics(preview: BatchRollbackPreviewResult): string {
  const summarize = (items: readonly BatchRollbackPreviewItem[]) =>
    items.map((item) => ({
      auditLogId: item.auditLogId,
      objectType: item.objectType,
      operationType: item.operationType,
      bucket: item.bucket,
      compensation: item.compensation,
      reasonCode: item.reasonCode,
      revisionEvidenceComplete: item.revisionEvidenceComplete,
      alreadyReversed: item.alreadyReversed,
      // Explicitly omit target titles, space IDs, conflict details, and stack traces when redacted.
      redacted: item.reasonCode === BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.PermissionNarrowed,
    }));

  return JSON.stringify(
    {
      batchId: preview.batchId,
      callerPermission: preview.callerPermission,
      callerDenyHardDelete: preview.callerDenyHardDelete,
      totalEntries: preview.totalEntries,
      redactedCount: preview.redactedCount,
      skippedAlreadyReversedCount: preview.skippedAlreadyReversedCount,
      createdDocumentCompensation: preview.createdDocumentCompensation,
      generatedAt: preview.generatedAt,
      items: [
        ...summarize(preview.reversible),
        ...summarize(preview.needsComparison),
        ...summarize(preview.irreversible),
      ],
    },
    null,
    2,
  );
}

function PreviewItemRow({
  item,
  badge,
  detail,
}: {
  readonly item: BatchRollbackPreviewItem;
  readonly badge: React.ReactNode;
  readonly detail?: React.ReactNode | undefined;
}): React.ReactElement {
  const isRedacted = item.reasonCode === BATCH_ROLLBACK_IRREVERSIBLE_REASONS.byKey.PermissionNarrowed;
  const displayTitle = isRedacted
    ? item.action
    : (item.targetTitle ?? item.target?.entityId ?? item.action);
  return (
    <div
      className="flex flex-col gap-1 rounded-lg border border-border/70 bg-muted/20 px-3 py-2 text-xs"
      data-testid={`preview-item-${item.auditLogId}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
          <Badge size="sm" variant="outline">
            {item.objectType ?? item.operationType}
          </Badge>
          <span className="truncate font-medium text-foreground">{displayTitle}</span>
        </div>
        {badge}
      </div>
      {detail ? <div className="text-[11px] text-muted-foreground">{detail}</div> : null}
    </div>
  );
}

export function AuditBatchRollbackPreviewDialog({
  batchId,
  preview,
  conflicts = [],
  isPending,
  isError,
  rollingBack,
  onRetry,
  onClose,
  onConfirmRollback,
}: AuditBatchRollbackPreviewDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [forceConfirmed, setForceConfirmed] = useState(false);

  useEffect(() => {
    setForceConfirmed(false);
  }, [batchId]);

  const diagnosticsJson = useMemo(
    () => (preview ? buildRedactedDiagnostics(preview) : ""),
    [preview],
  );
  const needsForceConfirmation = Boolean(
    preview?.canExecuteBatch && preview.needsComparison.length > 0,
  );
  const canExecuteRollback = Boolean(
    batchId &&
      preview &&
      !isPending &&
      !isError &&
      preview.canExecuteBatch &&
      (!needsForceConfirmation || forceConfirmed),
  );

  return (
    <Dialog
      onOpenChange={(open) => {
        if (!open && !rollingBack) onClose();
      }}
      open={Boolean(batchId)}
    >
      <DialogPopup className="max-w-2xl" data-testid="audit-batch-preview-dialog">
        <DialogHeader>
          <DialogTitle>{t("settings.auditPreviewDialogTitle")}</DialogTitle>
          <DialogDescription>
            {t("settings.auditPreviewDialogDesc", { batchId: batchId ?? "" })}
          </DialogDescription>
        </DialogHeader>

        <DialogPanel className="flex max-h-[65vh] flex-col gap-3 overflow-y-auto">
          {isPending ? (
            <div className="flex flex-col gap-2" data-testid="audit-preview-loading">
              <p className="text-xs text-muted-foreground">{t("settings.auditPreviewLoading")}</p>
              <Skeleton className="h-14 w-full rounded-lg" />
              <Skeleton className="h-14 w-full rounded-lg" />
            </div>
          ) : isError || !preview ? (
            <div className="flex flex-col gap-3" data-testid="audit-preview-error">
              <InlineCallout icon={<AlertTriangleIcon />} tone="danger">
                {t("settings.auditPreviewLoadFailed")}
              </InlineCallout>
              <Button className="w-fit" onClick={onRetry} size="xs" type="button" variant="outline">
                {t("common.retry")}
              </Button>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
                <span>
                  {t("settings.auditPreviewActorSummary", {
                    actors:
                      preview.actorNames.length > 0
                        ? preview.actorNames.join(", ")
                        : preview.actorKinds.join(", "),
                    permission: preview.callerPermission,
                  })}
                </span>
                <div className="flex items-center gap-1.5">
                  {preview.callerDenyHardDelete ? (
                    <Badge size="sm" variant="success">
                      <ShieldCheckIcon className="size-3" />
                      {t("settings.auditPreviewDenyHardDeleteBadge")}
                    </Badge>
                  ) : null}
                  <CopyButton
                    copiedLabel={t("settings.auditPreviewDiagnosticsCopied")}
                    data-testid="audit-preview-copy-diagnostics"
                    label={t("settings.auditPreviewCopyDiagnostics")}
                    showLabel
                    size="xs"
                    value={diagnosticsJson}
                    variant="outline"
                  />
                </div>
              </div>

              {preview.hasCreatedDocuments ? (
                <InlineCallout
                  icon={<InfoCircleIcon />}
                  testId="audit-preview-soft-delete-notice"
                  tone="info"
                >
                  {t("settings.auditPreviewSoftDeleteNotice")}
                </InlineCallout>
              ) : null}

              {preview.redactedCount > 0 ? (
                <InlineCallout
                  icon={<AlertTriangleIcon />}
                  testId="audit-preview-redacted-notice"
                  tone="warning"
                >
                  {t("settings.auditPreviewRedactedNotice", { count: preview.redactedCount })}
                </InlineCallout>
              ) : null}

              <section className="flex flex-col gap-1.5" data-testid="audit-preview-reversible">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <CheckCircleIcon className="size-3.5 text-success-text" />
                  <span>
                    {t("settings.auditPreviewBucketReversible", { count: preview.reversible.length })}
                  </span>
                </div>
                {preview.reversible.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    {t("settings.auditPreviewEmptyBucket")}
                  </p>
                ) : (
                  preview.reversible.map((item) => (
                    <PreviewItemRow
                      badge={
                        <Badge size="sm" variant="success">
                          {getCompensationLabel(item.compensation, t) ?? item.operationType}
                        </Badge>
                      }
                      item={item}
                      key={item.auditLogId}
                    />
                  ))
                )}
              </section>

              <section className="flex flex-col gap-1.5" data-testid="audit-preview-needs-comparison">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                    <AlertTriangleIcon className="size-3.5 text-warning-text" />
                    <span>
                      {t("settings.auditPreviewBucketNeedsComparison", {
                        count: preview.needsComparison.length,
                      })}
                    </span>
                  </div>
                  {preview.needsComparison.length > 0 ? (
                    <span className="text-[11px] text-warning-text">
                      {t("settings.auditPreviewSkipConflictsNote")}
                    </span>
                  ) : null}
                </div>
                {preview.needsComparison.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    {t("settings.auditPreviewEmptyBucket")}
                  </p>
                ) : (
                  preview.needsComparison.map((item) => (
                    <PreviewItemRow
                      badge={
                        <Badge size="sm" variant="warning">
                          {getCompensationLabel(item.compensation, t) ?? item.operationType}
                        </Badge>
                      }
                      detail={
                        <div className="flex flex-col gap-0.5">
                          {item.conflictReason ? <span>{item.conflictReason}</span> : null}
                          {item.latestHumanEditAt ? (
                            <span>
                              {t("settings.auditPreviewHumanEditAt", {
                                time: formatTimestamp(item.latestHumanEditAt, {
                                  variant: "local-short",
                                }),
                              })}
                            </span>
                          ) : null}
                        </div>
                      }
                      item={item}
                      key={item.auditLogId}
                    />
                  ))
                )}
              </section>

              <section className="flex flex-col gap-1.5" data-testid="audit-preview-irreversible">
                <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                  <InfoCircleIcon className="size-3.5 text-muted-foreground" />
                  <span>
                    {t("settings.auditPreviewBucketIrreversible", {
                      count: preview.irreversible.length,
                    })}
                  </span>
                </div>
                {preview.irreversible.length === 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    {t("settings.auditPreviewEmptyBucket")}
                  </p>
                ) : (
                  preview.irreversible.map((item) => (
                    <PreviewItemRow
                      badge={
                        <Badge size="sm" variant="secondary">
                          {item.reasonCode ?? t("settings.auditPreviewReasonUnsupported")}
                        </Badge>
                      }
                      detail={getIrreversibleReasonLabel(item.reasonCode, t)}
                      item={item}
                      key={item.auditLogId}
                    />
                  ))
                )}
              </section>

              {conflicts.length > 0 ? (
                <InlineCallout
                  icon={<AlertTriangleIcon />}
                  testId="audit-preview-returned-conflicts"
                  title={t("settings.auditPreviewConflictsReturnedTitle", {
                    count: conflicts.length,
                  })}
                  tone="danger"
                >
                  <div className="flex flex-col gap-1">
                    <span>{t("settings.auditPreviewConflictsReturnedDesc")}</span>
                    {conflicts.map((conflict) => (
                      <span
                        className="font-mono text-[11px]"
                        key={`${conflict.target.entityType}:${conflict.target.entityId}`}
                      >
                        {conflict.targetTitle}: {conflict.conflictReason}
                      </span>
                    ))}
                  </div>
                </InlineCallout>
              ) : null}

              {!preview.canExecuteBatch && preview.blockingReasonCode ? (
                <InlineCallout
                  icon={<AlertTriangleIcon />}
                  testId="audit-preview-blocked-banner"
                  tone="danger"
                >
                  {t("settings.auditPreviewBlockedBanner", {
                    reason: getIrreversibleReasonLabel(preview.blockingReasonCode, t),
                  })}
                </InlineCallout>
              ) : null}

              {needsForceConfirmation ? (
                <div className="flex flex-col gap-2 rounded-lg border border-warning-border bg-warning-subtle/60 p-3">
                  <p className="text-xs text-warning-text">
                    {t("settings.auditPreviewSkipConflictsNote")}
                  </p>
                  <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                    <Checkbox
                      checked={forceConfirmed}
                      data-testid="audit-preview-force-confirm"
                      onCheckedChange={(checked) => setForceConfirmed(Boolean(checked))}
                    />
                    <span>{t("settings.auditPreviewForceConfirmCheckbox")}</span>
                  </label>
                </div>
              ) : null}

              {preview.reversible.length === 0 && preview.needsComparison.length === 0 ? (
                <InlineCallout icon={<InfoCircleIcon />} tone="warning">
                  {t("settings.auditPreviewNoReversibleWarning")}
                </InlineCallout>
              ) : null}
            </>
          )}
        </DialogPanel>

        <DialogFooter>
          <Button disabled={rollingBack} onClick={onClose} type="button" variant="outline">
            {t("common.cancel")}
          </Button>
          <Button
            data-testid="audit-preview-confirm-rollback"
            disabled={!canExecuteRollback}
            loading={rollingBack}
            onClick={() => {
              if (batchId && canExecuteRollback) {
                onConfirmRollback(batchId, { force: needsForceConfirmation && forceConfirmed });
              }
            }}
            type="button"
          >
            <RotateCcwIcon className="size-3.5" />
            <span>{t("settings.auditPreviewConfirmRollbackBtn")}</span>
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
