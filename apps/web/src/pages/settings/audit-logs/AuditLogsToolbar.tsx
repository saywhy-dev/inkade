import {
  type ApiTokenId,
  type ApiTokenRecord,
  AUDIT_DECISIONS,
  AUDIT_TRANSPORTS,
  type AuditDecision,
  type AuditLogId,
  type AuditLogRecord,
  type AuditTransport,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  FilterSelect,
  SegmentedControl,
  SegmentedControlItem,
  Switch,
} from "@inkade/ui";
import type React from "react";
import { useId, useMemo } from "react";
import { AgentLedgerRow } from "../../../features/agents/AgentLedgerRow.tsx";
import { WorkspaceSearchInput } from "../../../features/shell/WorkspaceSearchInput.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../SettingsPanelStateShell.tsx";
import {
  SettingsTableSkeleton,
  SettingsTimelineSkeleton,
} from "../SettingsSkeletons.tsx";
import { resolveCascadeStatus } from "./audit-log-helpers.ts";
import { AuditLogsTable } from "./AuditLogsTable.tsx";

export interface AuditLogsFilterToolbarProps {
  readonly viewMode: "timeline" | "table";
  readonly onViewModeChange: (mode: "timeline" | "table") => void;
  readonly decisionFilter: AuditDecision | null;
  readonly onDecisionChange: (next: AuditDecision | null) => void;
  readonly transportFilter: AuditTransport | null;
  readonly onTransportChange: (next: AuditTransport | null) => void;
  readonly tokenFilter: ApiTokenId | null;
  readonly onTokenChange: (next: ApiTokenId | null) => void;
  readonly actionFilter: string;
  readonly onActionChange: (next: string) => void;
  readonly includeReadOnly: boolean;
  readonly onIncludeReadOnlyChange: (next: boolean) => void;
  readonly decisionLabels: Readonly<Record<AuditDecision, string>>;
  readonly tokens: readonly ApiTokenRecord[];
}

export function AuditLogsFilterToolbar({
  viewMode,
  onViewModeChange,
  decisionFilter,
  onDecisionChange,
  transportFilter,
  onTransportChange,
  tokenFilter,
  onTokenChange,
  actionFilter,
  onActionChange,
  includeReadOnly,
  onIncludeReadOnlyChange,
  decisionLabels,
  tokens,
}: AuditLogsFilterToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const readOnlySwitchId = useId();
  const decisionOptions = useMemo(
    () => AUDIT_DECISIONS.values.map((d) => ({ value: d, label: decisionLabels[d] })),
    [decisionLabels],
  );
  const transportOptions = useMemo(
    () => AUDIT_TRANSPORTS.values.map((tr) => ({ value: tr, label: tr.toUpperCase() })),
    [],
  );
  const tokenOptions = useMemo(
    () => tokens.map((tok) => ({ value: tok.id, label: tok.name })),
    [tokens],
  );

  return (
    <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <SegmentedControl size="sm">
          <SegmentedControlItem
            data-audit-view="timeline"
            onClick={() => onViewModeChange("timeline")}
            pressed={viewMode === "timeline"}
          >
            {t("settings.auditViewTimeline")}
          </SegmentedControlItem>
          <SegmentedControlItem
            data-audit-view="table"
            onClick={() => onViewModeChange("table")}
            pressed={viewMode === "table"}
          >
            {t("settings.auditViewTable")}
          </SegmentedControlItem>
        </SegmentedControl>

        <div className="flex items-center gap-2">
          <Switch
            checked={includeReadOnly}
            id={readOnlySwitchId}
            onCheckedChange={(checked) => onIncludeReadOnlyChange(Boolean(checked))}
          />
          <label
            className="cursor-pointer select-none text-xs text-muted-foreground"
            htmlFor={readOnlySwitchId}
          >
            {t("settings.includeReadOnlyAudit")}
          </label>
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <FilterSelect<AuditDecision>
          allLabel={`${t("settings.filterDecision")}: ${t("common.all")}`}
          onValueChange={onDecisionChange}
          options={decisionOptions}
          size="sm"
          value={decisionFilter}
        />
        <FilterSelect<AuditTransport>
          allLabel={`${t("settings.filterTransport")}: ${t("common.all")}`}
          onValueChange={onTransportChange}
          options={transportOptions}
          size="sm"
          value={transportFilter}
        />
        <FilterSelect<ApiTokenId>
          allLabel={`${t("settings.filterToken")}: ${t("common.all")}`}
          onValueChange={onTokenChange}
          options={tokenOptions}
          size="sm"
          value={tokenFilter}
        />
        <WorkspaceSearchInput
          ariaLabel={t("settings.filterActionPlaceholder")}
          className="min-w-56 flex-1 sm:min-w-64"
          onChange={onActionChange}
          placeholder={t("settings.filterActionPlaceholder")}
          size="sm"
          testId="audit-logs-search-input"
          value={actionFilter}
        />
      </div>

      {viewMode === "timeline" ? (
        <p className="text-[11px] text-muted-foreground">{t("settings.auditLedgerHint")}</p>
      ) : null}
    </div>
  );
}

export function AuditLogsListBody({
  isPending,
  isError = false,
  error,
  onRetry,
  canRollback = true,
  viewMode,
  logs,
  decisionLabels,
  docTitleById,
  hoveredAuditId,
  affectedCascadeIdSet,
  rollingBackId,
  onHoverRollback,
  onRollback,
}: {
  readonly isPending: boolean;
  readonly isError?: boolean | undefined;
  readonly error?: unknown;
  readonly onRetry?: (() => void) | undefined;
  readonly canRollback?: boolean | undefined;
  readonly viewMode: "timeline" | "table";
  readonly logs: readonly AuditLogRecord[];
  readonly decisionLabels: Readonly<Record<AuditDecision, string>>;
  readonly docTitleById: ReadonlyMap<string, string>;
  readonly hoveredAuditId: AuditLogId | null;
  readonly affectedCascadeIdSet: ReadonlySet<string>;
  readonly rollingBackId: AuditLogId | null;
  readonly onHoverRollback: (id: AuditLogId | null) => void;
  readonly onRollback: (id: AuditLogId) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const emptyText =
    viewMode === "timeline" ? t("settings.ledgerNoTargetEntries") : t("settings.noAuditLogs");

  return (
    <>
      {!canRollback && !isPending && !isError ? (
        <SettingsReadOnlyNotice
          message={t("settings.panelAdminRequiredHint")}
          testId="audit-logs-panel-readonly-hint"
        />
      ) : null}
      <SettingsPanelStateShell
        emptyContent={
          <div
            className="px-4 py-6 text-center text-xs text-muted-foreground sm:px-5"
            data-testid="audit-logs-panel-empty"
          >
            {emptyText}
          </div>
        }
        error={error}
        errorTestId="audit-logs-panel-error"
        isEmpty={logs.length === 0}
        isError={isError}
        isPending={isPending}
        onRetry={onRetry ?? (() => undefined)}
        skeleton={
          viewMode === "timeline" ? (
            <SettingsTimelineSkeleton rows={4} />
          ) : (
            <SettingsTableSkeleton columns={5} rows={5} />
          )
        }
      >
        {viewMode === "table" ? (
          <AuditLogsTable decisionLabels={decisionLabels} logs={logs} />
        ) : (
          <div
            className={
              canRollback
                ? "divide-y divide-border/70"
                : "divide-y divide-border/70 [&_[data-slot=agent-ledger-rollback]]:hidden"
            }
            data-slot="audit-ledger-timeline"
          >
            {logs.map((entry: AuditLogRecord) => (
              <AgentLedgerRow
                cascadeStatus={resolveCascadeStatus(entry.id, hoveredAuditId, affectedCascadeIdSet)}
                documentLabel={entry.documentId ? docTitleById.get(entry.documentId) : undefined}
                entry={entry}
                key={entry.id}
                onHoverRollback={canRollback ? onHoverRollback : undefined}
                onRollback={canRollback ? (targetEntry) => onRollback(targetEntry.id) : undefined}
                rollingBack={rollingBackId === entry.id}
              />
            ))}
          </div>
        )}
      </SettingsPanelStateShell>
    </>
  );
}
