"use client";

import {
  AUDIT_DECISIONS,
  AUDIT_PRINCIPAL_KINDS,
  AUDIT_TRANSPORTS,
  isCustomEntityType,
  type AuditLogId,
  type AuditLogRecord,
  type AuditTransport,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, StatusDot } from "@inkade/ui";
import { LockIcon, RotateCcwIcon } from "@inkade/ui/icons";
import type * as React from "react";
import { formatIsoFullTimestamp, formatShortId } from "../shared/formatters.ts";

export type AgentLedgerCascadeStatus = "target" | "downstream_review" | "none";

export type IrreversibleReasonI18nKey =
  | "settings.ledgerReasonInitialCreation"
  | "settings.ledgerReasonMetadataOnly"
  | "settings.ledgerReasonMissingSnapshot"
  | "settings.ledgerReasonMovedToTrash"
  | "settings.ledgerReasonRestoredFromTrash"
  | "settings.ledgerReasonHardDeleted"
  | "settings.ledgerReasonExportedExternal"
  | "settings.ledgerReasonThreadMeta"
  | "settings.ledgerReasonApprovalDispatched"
  | "settings.ledgerReasonSteeringQueued"
  | "settings.ledgerReasonAccessDenied"
  | "settings.ledgerReasonToolFailed"
  | "settings.ledgerReasonOperationFailed";

const IRREVERSIBLE_REASON_KEY_MAP: Readonly<Record<string, IrreversibleReasonI18nKey>> = {
  "initial document creation has no prior revision": "settings.ledgerReasonInitialCreation",
  "metadata update did not create a content revision": "settings.ledgerReasonMetadataOnly",
  "missing before/after revision snapshot": "settings.ledgerReasonMissingSnapshot",
  "missing outline before/after revision snapshot": "settings.ledgerReasonMissingSnapshot",
  "document moved to trash (use restore endpoint)": "settings.ledgerReasonMovedToTrash",
  "document restored from trash": "settings.ledgerReasonRestoredFromTrash",
  "permanent hard deletion cannot be undone": "settings.ledgerReasonHardDeleted",
  "exported markdown artifacts leave server control": "settings.ledgerReasonExportedExternal",
  "exported zip archive leaves server control": "settings.ledgerReasonExportedExternal",
  "thread binding metadata update": "settings.ledgerReasonThreadMeta",
  "approval decision dispatched to agent binding": "settings.ledgerReasonApprovalDispatched",
  "steering note queued for external thread": "settings.ledgerReasonSteeringQueued",
  "access denied": "settings.ledgerReasonAccessDenied",
  "tool invocation failed": "settings.ledgerReasonToolFailed",
  "operation failed": "settings.ledgerReasonOperationFailed",
};

function resolveIrreversibleReasonKey(
  reason: string | null | undefined,
): IrreversibleReasonI18nKey | null {
  if (!reason) return null;
  return IRREVERSIBLE_REASON_KEY_MAP[reason.trim().toLowerCase()] ?? null;
}

export interface AgentLedgerRowProps {
  readonly entry: AuditLogRecord;
  readonly cascadeStatus?: AgentLedgerCascadeStatus | undefined;
  readonly documentLabel?: string | undefined;
  readonly onHoverRollback?: ((auditLogId: AuditLogId | null) => void) | undefined;
  readonly onRollback?: ((entry: AuditLogRecord) => void) | undefined;
  readonly rollingBack?: boolean | undefined;
  readonly className?: string | undefined;
}

const TRANSPORT_LABEL_KEYS: Readonly<
  Record<AuditTransport, "common.transportRest" | "common.transportMcp" | "common.transportSystem">
> = {
  [AUDIT_TRANSPORTS.byKey.Rest]: "common.transportRest",
  [AUDIT_TRANSPORTS.byKey.Mcp]: "common.transportMcp",
  [AUDIT_TRANSPORTS.byKey.System]: "common.transportSystem",
};

function resolveLedgerDotClass(options: {
  readonly cascadeStatus: AgentLedgerCascadeStatus;
  readonly canRollback: boolean;
  readonly decision: AuditLogRecord["decision"];
}): string {
  if (options.cascadeStatus === "downstream_review") return "bg-warning";
  if (options.canRollback) return "bg-success";
  if (options.decision === AUDIT_DECISIONS.byKey.Denied) return "bg-destructive";
  if (options.decision === AUDIT_DECISIONS.byKey.Failed) return "bg-warning";
  return "bg-muted-foreground/50";
}

function formatLedgerTimestamp(iso: string): string {
  if (!iso) return "—";
  return formatIsoFullTimestamp(iso);
}

function AgentLedgerDiffPreview({
  diffPreview,
  cascadeStatus,
}: {
  readonly diffPreview: NonNullable<AuditLogRecord["diffPreview"]>;
  readonly cascadeStatus: AgentLedgerCascadeStatus;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex min-h-6 items-center justify-between gap-2 pl-3.5 text-[11px]">
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {diffPreview.oldSnippet ? (
          <code className="max-w-48 truncate rounded-md bg-destructive/10 px-1.5 py-0.5 font-mono text-[11px] text-destructive-text line-through">
            {diffPreview.oldSnippet}
          </code>
        ) : null}
        {diffPreview.oldSnippet && diffPreview.newSnippet ? (
          <span aria-hidden="true" className="shrink-0 text-muted-foreground">
            →
          </span>
        ) : null}
        {diffPreview.newSnippet ? (
          <code className="max-w-48 truncate rounded-md bg-success/10 px-1.5 py-0.5 font-mono text-[11px] text-success-text">
            {diffPreview.newSnippet}
          </code>
        ) : null}
      </div>

      {cascadeStatus === "downstream_review" ? (
        <span className="inline-flex shrink-0 items-center gap-1.5">
          <span className="inline-flex shrink-0" data-slot="agent-ledger-cascade-badge">
            <Badge size="sm" variant="warning">
              {t("settings.ledgerCascadeBadge")}
            </Badge>
          </span>
          <span className="hidden text-[11px] text-muted-foreground xl:inline">
            {t("settings.ledgerCascadeHint")}
          </span>
        </span>
      ) : null}
    </div>
  );
}

function AgentLedgerActionControl({
  entry,
  canRollback,
  cascadeStatus,
  restoreLabel,
  irreversibleLabel,
  rollingBack,
  onHoverRollback,
  onRollback,
}: {
  readonly entry: AuditLogRecord;
  readonly canRollback: boolean;
  readonly cascadeStatus: AgentLedgerCascadeStatus;
  readonly restoreLabel: string;
  readonly irreversibleLabel: string;
  readonly rollingBack: boolean;
  readonly onHoverRollback?: ((auditLogId: AuditLogId | null) => void) | undefined;
  readonly onRollback?: ((entry: AuditLogRecord) => void) | undefined;
}): React.ReactElement {
  if (!canRollback) {
    return (
      <span className="inline-flex shrink-0" data-slot="agent-ledger-irreversible" title={irreversibleLabel}>
        <Badge className="text-muted-foreground" size="sm" variant="secondary">
          <LockIcon className="size-3 shrink-0" />
          <span className="max-w-56 truncate">{irreversibleLabel}</span>
        </Badge>
      </span>
    );
  }
  return (
    <Button
      className={cn(cascadeStatus === "target" && "border-foreground/50")}
      data-slot="agent-ledger-rollback"
      disabled={rollingBack}
      loading={rollingBack}
      onBlur={() => onHoverRollback?.(null)}
      onClick={() => onRollback?.(entry)}
      onFocus={() => onHoverRollback?.(entry.id)}
      onMouseEnter={() => onHoverRollback?.(entry.id)}
      onMouseLeave={() => onHoverRollback?.(null)}
      size="xs"
      variant="outline"
    >
      <RotateCcwIcon className="size-3" />
      <span>{restoreLabel}</span>
    </Button>
  );
}

export function AgentLedgerRow({
  entry,
  cascadeStatus = "none",
  documentLabel,
  onHoverRollback,
  onRollback,
  rollingBack = false,
  className,
}: AgentLedgerRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const canRollback = Boolean(
    entry.reversible && (entry.beforeRevisionId || entry.undoPayload || entry.batchId),
  );
  const actorLabel =
    entry.tokenName ??
    (entry.principalKind === AUDIT_PRINCIPAL_KINDS.byKey.User
      ? t("settings.ledgerPrincipalUser")
      : t(TRANSPORT_LABEL_KEYS[entry.transport]));
  const entityLabel = entry.entityType
    ? t(
        isCustomEntityType(entry.entityType)
          ? "common.customEntityLabel"
          : `entities.${entry.entityType}`,
      )
    : null;
  const contextLabel =
    documentLabel ??
    entry.summary ??
    (entityLabel ? `${entityLabel} · ${entry.entityId ?? entry.resource}` : entry.resource);
  let restoreLabel = t("settings.ledgerRestoreAction");
  if (rollingBack) {
    restoreLabel = t("settings.ledgerRestoring");
  } else if (entry.beforeRevisionId) {
    restoreLabel = t("settings.ledgerRestoreToRev", { rev: formatShortId(entry.beforeRevisionId) });
  } else if (entry.entityVersionBefore != null) {
    restoreLabel = t("settings.ledgerRestoreToRev", { rev: `v${entry.entityVersionBefore}` });
  }
  const reasonKey = resolveIrreversibleReasonKey(entry.irreversibleReason);
  const irreversibleLabel = reasonKey
    ? t(reasonKey)
    : entry.irreversibleReason ??
      (entry.decision === AUDIT_DECISIONS.byKey.Denied
        ? t("settings.decisionDenied")
        : entry.decision === AUDIT_DECISIONS.byKey.Failed
          ? t("settings.decisionFailed")
          : t("settings.ledgerIrreversibleFallback"));
  const diffPreview = entry.diffPreview;
  const hasDiffPreview = Boolean(diffPreview && (diffPreview.oldSnippet || diffPreview.newSnippet));

  return (
    <div
      className={cn(
        "flex flex-col gap-1.5 border-b border-border px-3.5 py-2.5 transition-colors duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] last:border-b-0",
        cascadeStatus === "target" && "bg-muted/55",
        cascadeStatus === "downstream_review" && "bg-warning/[0.06] dark:bg-warning/[0.08]",
        cascadeStatus === "none" && "bg-card hover:bg-muted/30",
        className,
      )}
      data-audit-id={entry.id}
      data-cascade-status={cascadeStatus}
      data-reversible={canRollback ? "true" : "false"}
      data-slot="agent-ledger-row"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <StatusDot
            className={resolveLedgerDotClass({ cascadeStatus, canRollback, decision: entry.decision })}
            size="xs"
          />
          <Badge size="sm" variant="outline">
            {actorLabel}
          </Badge>
          <code className="shrink-0 font-mono text-[11px] text-muted-foreground">{entry.action}</code>
          <span className="min-w-0 max-w-60 truncate text-xs font-medium text-foreground">
            {contextLabel}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2.5">
          {cascadeStatus === "downstream_review" && !hasDiffPreview ? (
            <span className="inline-flex shrink-0" data-slot="agent-ledger-cascade-badge">
              <Badge size="sm" variant="warning">
                {t("settings.ledgerCascadeBadge")}
              </Badge>
            </span>
          ) : null}
          <span className="font-mono text-[11px] text-muted-foreground tabular-nums">
            {formatLedgerTimestamp(entry.createdAt)}
          </span>
          <AgentLedgerActionControl
            canRollback={canRollback}
            cascadeStatus={cascadeStatus}
            entry={entry}
            irreversibleLabel={irreversibleLabel}
            onHoverRollback={onHoverRollback}
            onRollback={onRollback}
            restoreLabel={restoreLabel}
            rollingBack={rollingBack}
          />
        </div>
      </div>

      {hasDiffPreview && diffPreview ? (
        <AgentLedgerDiffPreview cascadeStatus={cascadeStatus} diffPreview={diffPreview} />
      ) : null}
    </div>
  );
}
