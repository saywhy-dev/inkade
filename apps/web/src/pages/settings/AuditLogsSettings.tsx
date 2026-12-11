import {
  type ApiTokenId,
  type ApiTokenRecord,
  AUDIT_DECISIONS,
  AUDIT_TRANSPORTS,
  type AuditDecision,
  type AuditLogId,
  type AuditLogRecord,
  type AuditTransport,
  computeLedgerCascade,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useInkadeAuditLogs,
  useInkadeDocuments,
  useInkadeMutation,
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
import { RefreshIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import {
  type AgentLedgerCascadeStatus,
  AgentLedgerRow,
} from "../../features/agents/AgentLedgerRow.tsx";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { AuditLogsTable } from "./audit-logs/AuditLogsTable.tsx";
import {
  SettingsTableSkeleton,
  SettingsTimelineSkeleton,
} from "./SettingsSkeletons.tsx";

interface AuditLogsFilterBarProps {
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
  readonly decisionLabels: Readonly<Record<AuditDecision, string>>;
  readonly tokens: readonly ApiTokenRecord[];
}

function AuditLogsFilterBar({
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
  decisionLabels,
  tokens,
}: AuditLogsFilterBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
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
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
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
        {viewMode === "timeline" ? (
          <p className="text-xs text-muted-foreground">{t("settings.auditLedgerHint")}</p>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-[1fr_1fr_1fr_1.55fr]">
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
        <Input
          aria-label={t("settings.filterActionPlaceholder")}
          onChange={(e) => onActionChange(e.target.value)}
          placeholder={t("settings.filterActionPlaceholder")}
          size="sm"
          startAddon={<SearchIcon />}
          value={actionFilter}
        />
      </div>
    </>
  );
}

interface AuditLogsListBodyProps {
  readonly isPending: boolean;
  readonly viewMode: "timeline" | "table";
  readonly logs: readonly AuditLogRecord[];
  readonly decisionLabels: Readonly<Record<AuditDecision, string>>;
  readonly docTitleById: ReadonlyMap<string, string>;
  readonly hoveredAuditId: AuditLogId | null;
  readonly affectedCascadeIdSet: ReadonlySet<string>;
  readonly rollingBackId: AuditLogId | null;
  readonly onHoverRollback: (id: AuditLogId | null) => void;
  readonly onRollback: (id: AuditLogId) => void;
}

function resolveCascadeStatus(
  entryId: AuditLogId,
  hoveredAuditId: AuditLogId | null,
  affectedCascadeIdSet: ReadonlySet<string>,
): AgentLedgerCascadeStatus {
  if (hoveredAuditId === entryId) return "target";
  if (affectedCascadeIdSet.has(entryId)) return "downstream_review";
  return "none";
}

function AuditLogsListBody({
  isPending,
  viewMode,
  logs,
  decisionLabels,
  docTitleById,
  hoveredAuditId,
  affectedCascadeIdSet,
  rollingBackId,
  onHoverRollback,
  onRollback,
}: AuditLogsListBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (isPending) {
    return viewMode === "timeline" ? (
      <SettingsTimelineSkeleton rows={4} />
    ) : (
      <SettingsTableSkeleton columns={5} rows={5} />
    );
  }
  if (logs.length === 0) {
    return <SettingsEmptyCard title={t("settings.noAuditLogs")} />;
  }
  if (viewMode === "table") {
    return <AuditLogsTable decisionLabels={decisionLabels} logs={logs} />;
  }
  return (
    <div className="overflow-hidden rounded-xl border border-border bg-card" data-slot="audit-ledger-timeline">
      {logs.map((entry: AuditLogRecord) => (
        <AgentLedgerRow
          cascadeStatus={resolveCascadeStatus(entry.id, hoveredAuditId, affectedCascadeIdSet)}
          documentLabel={entry.documentId ? docTitleById.get(entry.documentId) : undefined}
          entry={entry}
          key={entry.id}
          onHoverRollback={onHoverRollback}
          onRollback={(targetEntry) => onRollback(targetEntry.id)}
          rollingBack={rollingBackId === entry.id}
        />
      ))}
    </div>
  );
}

function formatAuditLedgerSummary(logs: readonly AuditLogRecord[]): string {
  return logs
    .slice(0, 20)
    .map(
      (entry) =>
        `${entry.createdAt} | ${entry.tokenName ?? entry.principalKind} | ${entry.action} | ${entry.resource} | ${entry.decision}`,
    )
    .join("\n");
}

function useAuditRollbackMutation(onSettledHoverReset: () => void) {
  const { t } = useInkadeTranslation();
  return useInkadeMutation(
    {
      mutationFn: (client, auditLogId: AuditLogId) => client.auditLogs.rollback(auditLogId),
      onSuccessInvalidate: ({ queryClient }) => [
        ...inkadeInvalidations.auditChanged(queryClient),
        ...inkadeInvalidations.documentChanged(queryClient),
      ],
    },
    {
      onSuccess: (result) => {
        onSettledHoverReset();
        inkadeNotifier.success(
          t("settings.ledgerRollbackSuccessTitle", { rev: result.restoredRevisionId.slice(0, 8) }),
          t("settings.ledgerRollbackSuccessDesc", { count: result.affectedAuditIds.length }),
        );
      },
      onError: (err) => inkadeNotifier.error(t("settings.ledgerRollbackFailedToast"), err),
    },
  );
}

export interface AuditLogsSettingsProps {
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

export function AuditLogsSettings({ embedded = false }: AuditLogsSettingsProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();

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

  const rollbackMutation = useAuditRollbackMutation(() => setHoveredAuditId(null));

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
  const ledgerSummaryText = useMemo(() => formatAuditLedgerSummary(logs), [logs]);
  const decisionLabels: Readonly<Record<AuditDecision, string>> = useMemo(
    () => ({ allowed: t("settings.decisionAllowed"), denied: t("settings.decisionDenied") }),
    [t],
  );

  const headerActions = (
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
  );

  const content = (
    <>
      <AuditLogsFilterBar
        actionFilter={actionFilter}
        decisionFilter={decisionFilter}
        decisionLabels={decisionLabels}
        onActionChange={setActionFilter}
        onDecisionChange={setDecisionFilter}
        onTokenChange={setTokenFilter}
        onTransportChange={setTransportFilter}
        onViewModeChange={setViewMode}
        tokenFilter={tokenFilter}
        tokens={tokens}
        transportFilter={transportFilter}
        viewMode={viewMode}
      />

      <AuditLogsListBody
        affectedCascadeIdSet={affectedCascadeIdSet}
        decisionLabels={decisionLabels}
        docTitleById={docTitleById}
        hoveredAuditId={hoveredAuditId}
        isPending={logsQuery.isPending}
        logs={logs}
        onHoverRollback={setHoveredAuditId}
        onRollback={(id) => rollbackMutation.mutate(id)}
        rollingBackId={rollbackMutation.isPending ? (rollbackMutation.variables ?? null) : null}
        viewMode={viewMode}
      />
    </>
  );

  if (embedded) {
    return (
      <div className="flex flex-col gap-4 rounded-xl p-1.5 -m-1.5" data-setting-id="security-audit-logs">
        <div className="flex justify-end">{headerActions}</div>
        {content}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6 rounded-xl p-1.5 -m-1.5" data-setting-id="security-audit-logs">
      <SettingsSectionHeader
        actions={headerActions}
        description={t("settings.auditLogsDesc")}
        title={t("settings.auditLogsTitle")}
      />
      {content}
    </div>
  );
}
