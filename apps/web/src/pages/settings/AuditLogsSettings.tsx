import {
  type ApiTokenId,
  AUDIT_DECISIONS,
  AUDIT_TRANSPORTS,
  type AuditDecision,
  type AuditLogId,
  type AuditLogRecord,
  type AuditTransport,
  computeLedgerCascade,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAuditLogs,
  useInkadeDocuments,
  useInkadeTokens,
} from "@inkade/sdk/react";
import {
  Button,
  CopyButton,
  FilterSelect,
  Input,
  SegmentedControl,
  SegmentedControlItem,
  SettingsEmptyCard,
  SettingsSectionHeader,
} from "@inkade/ui";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import {
  type AgentLedgerCascadeStatus,
  AgentLedgerRow,
} from "../../features/agents/AgentLedgerRow.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { AuditLogsTable } from "./audit-logs/AuditLogsTable.tsx";
import {
  SettingsTableSkeleton,
  SettingsTimelineSkeleton,
} from "./SettingsSkeletons.tsx";

export function AuditLogsSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  const [viewMode, setViewMode] = useState<"timeline" | "table">("timeline");
  const [hoveredAuditId, setHoveredAuditId] = useState<AuditLogId | null>(null);
  const [transportFilter, setTransportFilter] = useState<AuditTransport | null>(null);
  const [decisionFilter, setDecisionFilter] = useState<AuditDecision | null>(null);
  const [tokenFilter, setTokenFilter] = useState<ApiTokenId | null>(null);
  const [actionFilter, setActionFilter] = useState("");

  const tokensQuery = useInkadeTokens();
  const docsQuery = useInkadeDocuments({ limit: 300 });

  const filterParams = useMemo(
    () => ({
      ...(transportFilter ? { transport: transportFilter } : {}),
      ...(decisionFilter ? { decision: decisionFilter } : {}),
      ...(tokenFilter ? { tokenId: tokenFilter } : {}),
      ...(actionFilter.trim() ? { action: actionFilter.trim() } : {}),
      limit: 100,
    }),
    [actionFilter, decisionFilter, tokenFilter, transportFilter],
  );

  const logsQuery = useInkadeAuditLogs(filterParams);

  const rollbackMutation = useMutation({
    mutationFn: (auditLogId: AuditLogId) => getInkadeClient().auditLogs.rollback(auditLogId),
    onSuccess: (result) => {
      setHoveredAuditId(null);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "audit-logs"] });
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.storageBuckets() });
      inkadeNotifier.success(
        t("settings.ledgerRollbackSuccessTitle", {
          rev: result.restoredRevisionId.slice(0, 8),
        }),
        t("settings.ledgerRollbackSuccessDesc", {
          count: result.affectedAuditIds.length,
        }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("settings.ledgerRollbackFailedToast"), err),
  });

  const tokens = useMemo(() => tokensQuery.data ?? [], [tokensQuery.data]);
  const logs = useMemo(() => logsQuery.data ?? [], [logsQuery.data]);
  const docTitleById = useMemo(
    () => new Map((docsQuery.data ?? []).map((doc) => [doc.id, doc.title])),
    [docsQuery.data],
  );
  const cascadePreview = useMemo(
    () => (hoveredAuditId ? computeLedgerCascade(logs, hoveredAuditId) : null),
    [hoveredAuditId, logs],
  );
  const affectedCascadeIdSet = useMemo(
    () => new Set(cascadePreview?.affectedAuditIds ?? []),
    [cascadePreview],
  );

  const ledgerSummaryText = useMemo(
    () =>
      logs
        .slice(0, 20)
        .map(
          (entry) =>
            `${entry.createdAt} | ${entry.tokenName ?? entry.principalKind} | ${entry.action} | ${entry.resource} | ${entry.decision}`,
        )
        .join("\n"),
    [logs],
  );

  const decisionLabels: Readonly<Record<AuditDecision, string>> = useMemo(
    () => ({
      allowed: t("settings.decisionAllowed"),
      denied: t("settings.decisionDenied"),
    }),
    [t],
  );

  const decisionOptions = useMemo(
    () => AUDIT_DECISIONS.map((d) => ({ value: d, label: decisionLabels[d] })),
    [decisionLabels],
  );
  const transportOptions = useMemo(
    () => AUDIT_TRANSPORTS.map((tr) => ({ value: tr, label: tr.toUpperCase() })),
    [],
  );
  const tokenOptions = useMemo(
    () => tokens.map((tok) => ({ value: tok.id, label: tok.name })),
    [tokens],
  );

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {logs.length > 0 ? (
              <CopyButton
                copiedLabel={t("settings.diagnosticsCopied")}
                label={t("settings.auditCopyLedger")}
                showLabel
                size="sm"
                value={ledgerSummaryText}
                variant="outline"
              />
            ) : null}
            <Button loading={logsQuery.isFetching} onClick={() => void logsQuery.refetch()} size="sm" variant="outline">
              <RefreshIcon />
              {t("common.refresh")}
            </Button>
          </div>
        }
        description={t("settings.auditLogsDesc")}
        title={t("settings.auditLogsTitle")}
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedControl size="sm">
          <SegmentedControlItem
            data-audit-view="timeline"
            onClick={() => setViewMode("timeline")}
            pressed={viewMode === "timeline"}
          >
            {t("settings.auditViewTimeline")}
          </SegmentedControlItem>
          <SegmentedControlItem
            data-audit-view="table"
            onClick={() => setViewMode("table")}
            pressed={viewMode === "table"}
          >
            {t("settings.auditViewTable")}
          </SegmentedControlItem>
        </SegmentedControl>

        {viewMode === "timeline" ? (
          <p className="text-xs text-muted-foreground">{t("settings.auditLedgerHint")}</p>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-[1fr_1fr_1fr_1.45fr]">
        <FilterSelect<AuditDecision>
          allLabel={`${t("settings.filterDecision")}: ${t("common.all")}`}
          onValueChange={setDecisionFilter}
          options={decisionOptions}
          size="sm"
          value={decisionFilter}
        />

        <FilterSelect<AuditTransport>
          allLabel={`${t("settings.filterTransport")}: ${t("common.all")}`}
          onValueChange={setTransportFilter}
          options={transportOptions}
          size="sm"
          value={transportFilter}
        />

        <FilterSelect<ApiTokenId>
          allLabel={`${t("settings.filterToken")}: ${t("common.all")}`}
          onValueChange={setTokenFilter}
          options={tokenOptions}
          size="sm"
          value={tokenFilter}
        />

        <Input
          aria-label={t("settings.filterActionPlaceholder")}
          onChange={(e) => setActionFilter(e.target.value)}
          placeholder={t("settings.filterActionPlaceholder")}
          size="sm"
          startAddon={<MagnifierIcon />}
          value={actionFilter}
        />
      </div>

      {logsQuery.isPending ? (
        viewMode === "timeline" ? (
          <SettingsTimelineSkeleton rows={4} />
        ) : (
          <SettingsTableSkeleton columns={5} rows={5} />
        )
      ) : logs.length === 0 ? (
        <SettingsEmptyCard title={t("settings.noAuditLogs")} />
      ) : viewMode === "timeline" ? (
        <div className="overflow-hidden rounded-xl border border-border bg-card" data-slot="audit-ledger-timeline">
          {logs.map((entry: AuditLogRecord) => {
            const cascadeStatus: AgentLedgerCascadeStatus =
              hoveredAuditId === entry.id
                ? "target"
                : affectedCascadeIdSet.has(entry.id)
                  ? "downstream_review"
                  : "none";
            return (
              <AgentLedgerRow
                cascadeStatus={cascadeStatus}
                documentLabel={entry.documentId ? docTitleById.get(entry.documentId) : undefined}
                entry={entry}
                key={entry.id}
                onHoverRollback={(id) => setHoveredAuditId(id)}
                onRollback={(targetEntry) => rollbackMutation.mutate(targetEntry.id)}
                rollingBack={rollbackMutation.isPending && rollbackMutation.variables === entry.id}
              />
            );
          })}
        </div>
      ) : (
        <AuditLogsTable decisionLabels={decisionLabels} logs={logs} />
      )}
    </div>
  );
}
