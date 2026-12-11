import {
  type ApiTokenId,
  type AuditDecision,
  type AuditLogId,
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
  SettingsGroup,
  SettingsSectionHeader,
  cn,
} from "@inkade/ui";
import { RefreshIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  formatAuditLedgerSummary,
  isReadOnlyAuditPollingEntry,
} from "./audit-logs/audit-log-helpers.ts";
import {
  AuditLogsFilterToolbar,
  AuditLogsListBody,
} from "./audit-logs/AuditLogsToolbar.tsx";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "./settings-search-context.tsx";

export { isReadOnlyAuditPollingEntry } from "./audit-logs/audit-log-helpers.ts";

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

function AuditLogsGroupAction({
  hasLogs,
  ledgerSummaryText,
  isFetching,
  onRefresh,
}: {
  readonly hasLogs: boolean;
  readonly ledgerSummaryText: string;
  readonly isFetching: boolean;
  readonly onRefresh: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex items-center gap-1.5">
      {hasLogs ? (
        <CopyButton
          copiedLabel={t("settings.diagnosticsCopied")}
          label={t("settings.auditCopyLedger")}
          showLabel
          size="xs"
          value={ledgerSummaryText}
          variant="outline"
        />
      ) : null}
      <Button
        aria-label={t("common.refresh")}
        loading={isFetching}
        onClick={onRefresh}
        size="icon-xs"
        title={t("common.refresh")}
        variant="ghost"
      >
        <RefreshIcon className={isFetching ? "size-3.5 animate-spin" : "size-3.5"} />
      </Button>
    </div>
  );
}

export function AuditLogsSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();

  const [viewMode, setViewMode] = useState<"timeline" | "table">("timeline");
  const [hoveredAuditId, setHoveredAuditId] = useState<AuditLogId | null>(null);
  const [transportFilter, setTransportFilter] = useState<AuditTransport | null>(null);
  const [decisionFilter, setDecisionFilter] = useState<AuditDecision | null>(null);
  const [tokenFilter, setTokenFilter] = useState<ApiTokenId | null>(null);
  const [actionFilter, setActionFilter] = useState("");
  const [includeReadOnly, setIncludeReadOnly] = useState(false);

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
  const rawLogs = useMemo(() => logsQuery.data ?? [], [logsQuery.data]);
  const visibleLogs = useMemo(
    () => (includeReadOnly ? rawLogs : rawLogs.filter((entry) => !isReadOnlyAuditPollingEntry(entry))),
    [includeReadOnly, rawLogs],
  );
  const docTitleById = useMemo(
    () => new Map((docsQuery.data ?? []).map((doc) => [doc.id, doc.title])),
    [docsQuery.data],
  );
  const cascadePreview = useMemo(
    () => (hoveredAuditId ? computeLedgerCascade(visibleLogs, hoveredAuditId) : null),
    [hoveredAuditId, visibleLogs],
  );
  const affectedCascadeIdSet = useMemo(
    () => new Set(cascadePreview?.affectedAuditIds ?? []),
    [cascadePreview],
  );
  const ledgerSummaryText = useMemo(() => formatAuditLedgerSummary(visibleLogs), [visibleLogs]);
  const decisionLabels: Readonly<Record<AuditDecision, string>> = useMemo(
    () => ({ allowed: t("settings.decisionAllowed"), denied: t("settings.decisionDenied") }),
    [t],
  );

  return (
    <div
      className={cn(
        "rounded-[var(--radius-panel)]",
        highlightedSettingId === "security-audit-logs" && "ring-2 ring-primary/40",
      )}
      data-setting-id="security-audit-logs"
      ref={(el) => registry?.registerSettingAnchor("security-audit-logs", el)}
    >
      <SettingsGroup
        action={
          <AuditLogsGroupAction
            hasLogs={visibleLogs.length > 0}
            isFetching={logsQuery.isFetching}
            ledgerSummaryText={ledgerSummaryText}
            onRefresh={() => void logsQuery.refetch()}
          />
        }
        description={t("settings.auditLogsDesc")}
        title={t("settings.auditLogsTitle")}
      >
        <AuditLogsFilterToolbar
          actionFilter={actionFilter}
          decisionFilter={decisionFilter}
          decisionLabels={decisionLabels}
          includeReadOnly={includeReadOnly}
          onActionChange={setActionFilter}
          onDecisionChange={setDecisionFilter}
          onIncludeReadOnlyChange={setIncludeReadOnly}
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
          logs={visibleLogs}
          onHoverRollback={setHoveredAuditId}
          onRollback={(id) => rollbackMutation.mutate(id)}
          rollingBackId={rollbackMutation.isPending ? (rollbackMutation.variables ?? null) : null}
          viewMode={viewMode}
        />
      </SettingsGroup>
    </div>
  );
}

export interface AuditLogsSettingsProps {
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

export function AuditLogsSettings({ embedded = false }: AuditLogsSettingsProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();

  if (embedded) {
    return <AuditLogsSection />;
  }

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.auditLogsDesc")}
        title={t("settings.auditLogsTitle")}
      />
      <AuditLogsSection />
    </div>
  );
}
