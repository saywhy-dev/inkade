import {
  type ApiTokenId,
  type AuditBatchDigestSummary,
  type AuditBatchId,
  type AuditDecision,
  type AuditLogId,
  type AuditTransport,
  type BatchRollbackConflict,
  computeEntityCascade,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations, inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAuditBatches,
  useInkadeAuditLogs,
  useInkadeDocuments,
  useInkadeMutation,
  useInkadeTokens,
  useRollbackAuditBatchMutation,
  useSessionCapabilities,
} from "@inkade/client-runtime";
import { useInkadeClient } from "@inkade/sdk/react";
import { useQuery } from "@tanstack/react-query";
import {
  Badge,
  Button,
  CopyButton,
  SettingsGroup,
  SettingsSectionHeader,
  cn,
} from "@inkade/ui";
import { RefreshIcon, RotateCcwIcon } from "@inkade/ui/icons";
import { useRouter } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useDebouncedSearchText } from "../../features/library/hooks/useDebouncedSearchText.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { formatTimestamp } from "../../features/shell/dates.ts";
import {
  formatAuditLedgerSummary,
  isReadOnlyAuditPollingEntry,
} from "./audit-logs/audit-log-helpers.ts";
import {
  AuditLogsFilterToolbar,
  AuditLogsListBody,
} from "./audit-logs/AuditLogsToolbar.tsx";
import { AuditBatchRollbackPreviewDialog } from "./audit-logs/AuditBatchRollbackPreviewDialog.tsx";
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
        ...inkadeInvalidations.taskChanged(queryClient),
        ...inkadeInvalidations.projectChanged(queryClient),
      ],
    },
    {
      onSuccess: (result) => {
        onSettledHoverReset();
        const revLabel =
          result.restoredRevisionId?.slice(0, 8) ??
          (result.restoredVersion != null ? `v${result.restoredVersion}` : result.target.entityId);
        inkadeNotifier.success(
          t("settings.ledgerRollbackSuccessTitle", { rev: revLabel }),
          t("settings.ledgerRollbackSuccessDesc", { count: result.affectedAuditIds.length }),
        );
      },
      onError: (err) => inkadeNotifier.error(t("settings.ledgerRollbackFailedToast"), err),
    },
  );
}

function AuditBatchesStrip({
  batches,
  selectedBatchId,
  rollingBackBatchId,
  canRollback,
  onSelectBatch,
  onRollbackBatch,
}: {
  readonly batches: readonly AuditBatchDigestSummary[];
  readonly selectedBatchId: AuditBatchId | null;
  readonly rollingBackBatchId: AuditBatchId | null;
  readonly canRollback: boolean;
  readonly onSelectBatch: (batchId: AuditBatchId | null) => void;
  readonly onRollbackBatch: (batchId: AuditBatchId) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (batches.length === 0) return null;

  return (
    <div className="border-t border-border/70 px-4 py-3 sm:px-5" data-testid="audit-batches-strip">
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="text-xs font-semibold text-foreground">{t("settings.auditBatchesTitle")}</span>
        {selectedBatchId ? (
          <Button onClick={() => onSelectBatch(null)} size="xs" type="button" variant="ghost">
            {t("settings.auditBatchClearFilterBtn")}
          </Button>
        ) : null}
      </div>
      <div className="flex flex-col gap-1.5">
        {batches.slice(0, 8).map((batch) => {
          const isSelected = selectedBatchId === batch.batchId;
          return (
            <div
              className={cn(
                "flex flex-wrap items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs",
                isSelected ? "border-primary bg-primary/[0.04]" : "border-border/70 bg-muted/20",
              )}
              key={batch.batchId}
            >
              <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                <code className="font-mono text-[11px] text-muted-foreground">{batch.batchId}</code>
                <span className="truncate font-medium text-foreground">
                  {batch.summary || batch.tokenName || batch.executionMode}
                </span>
                <Badge size="sm" variant="outline">
                  {t("settings.auditBatchMutationCount", { count: batch.mutationCount })}
                </Badge>
                {batch.reversed ? (
                  <Badge size="sm" variant="secondary">
                    {t("settings.auditBatchReversedBadge")}
                  </Badge>
                ) : null}
                <span className="font-mono text-[11px] text-muted-foreground">
                  {formatTimestamp(batch.createdAt, { variant: "local-short" })}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  onClick={() => onSelectBatch(isSelected ? null : batch.batchId)}
                  size="xs"
                  type="button"
                  variant={isSelected ? "secondary" : "ghost"}
                >
                  {isSelected ? t("settings.auditBatchClearFilterBtn") : t("settings.auditBatchFilterBtn")}
                </Button>
                {canRollback && batch.reversible && !batch.reversed ? (
                  <Button
                    data-testid={`rollback-batch-${batch.batchId}`}
                    loading={rollingBackBatchId === batch.batchId}
                    onClick={() => onRollbackBatch(batch.batchId)}
                    size="xs"
                    type="button"
                    variant="outline"
                  >
                    <RotateCcwIcon className="size-3" />
                    <span>{t("settings.auditBatchRollbackBtn")}</span>
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </div>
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
        <RefreshIcon className="size-3.5" />
      </Button>
    </div>
  );
}

function readOptionalRouterSearchQuery(router: unknown): string {
  if (!router || typeof router !== "object") return "";
  const state = (router as { readonly state?: unknown }).state;
  if (!state || typeof state !== "object") return "";
  const location = (state as { readonly location?: unknown }).location;
  if (!location || typeof location !== "object") return "";
  const search = (location as { readonly search?: unknown }).search;
  if (!search || typeof search !== "object") return "";
  const q = (search as { readonly q?: unknown }).q;
  return typeof q === "string" ? q : "";
}

type OptionalSearchNavigateRouter = {
  readonly navigate: (opts: {
    readonly to: ".";
    readonly search: (prev: Readonly<Record<string, unknown>>) => Record<string, unknown>;
    readonly replace: boolean;
  }) => Promise<void>;
};

function updateOptionalRouterSearchQuery(router: unknown, nextQuery: string): void {
  if (!router || typeof router !== "object") return;
  const candidate = router as { readonly navigate?: unknown };
  if (typeof candidate.navigate !== "function") return;
  void (router as OptionalSearchNavigateRouter).navigate({
    to: ".",
    search: (prev) => {
      const nextSearch: Record<string, unknown> = { ...prev };
      if (nextQuery.trim()) nextSearch["q"] = nextQuery;
      else delete nextSearch["q"];
      return nextSearch;
    },
    replace: true,
  });
}

function useAuditLogsController() {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const capabilities = useSessionCapabilities();
  const canRollback = capabilities.isUnrestrictedAdmin;
  const router = useRouter({ warn: false }) as unknown;
  const [viewMode, setViewMode] = useState<"timeline" | "table">("timeline");
  const [hoveredAuditId, setHoveredAuditId] = useState<AuditLogId | null>(null);
  const [previewBatchId, setPreviewBatchId] = useState<AuditBatchId | null>(null);
  const [rollbackConflicts, setRollbackConflicts] = useState<readonly BatchRollbackConflict[]>([]);
  const [transportFilter, setTransportFilter] = useState<AuditTransport | null>(null);
  const [decisionFilter, setDecisionFilter] = useState<AuditDecision | null>(null);
  const [tokenFilter, setTokenFilter] = useState<ApiTokenId | null>(null);
  const [batchFilter, setBatchFilter] = useState<AuditBatchId | null>(null);
  const [actionFilter, setActionFilterState] = useState(() =>
    readOptionalRouterSearchQuery(router),
  );
  const [includeReadOnly, setIncludeReadOnly] = useState(false);

  const setActionFilter = useCallback(
    (next: string) => {
      setActionFilterState(next);
      updateOptionalRouterSearchQuery(router, next);
    },
    [router],
  );
  const debouncedActionFilter = useDebouncedSearchText(actionFilter);

  const tokensQuery = useInkadeTokens();
  const docsQuery = useInkadeDocuments({ limit: 300 });
  const batchesQuery = useInkadeAuditBatches(20);
  const filterParams = useMemo(
    () => ({
      ...(transportFilter ? { transport: transportFilter } : {}),
      ...(decisionFilter ? { decision: decisionFilter } : {}),
      ...(tokenFilter ? { tokenId: tokenFilter } : {}),
      ...(batchFilter ? { batchId: batchFilter } : {}),
      ...(debouncedActionFilter.trim() ? { action: debouncedActionFilter.trim() } : {}),
      limit: 100,
    }),
    [batchFilter, debouncedActionFilter, decisionFilter, tokenFilter, transportFilter],
  );
  const logsQuery = useInkadeAuditLogs(filterParams);
  const rollbackMutation = useAuditRollbackMutation(() => setHoveredAuditId(null));
  const rollbackBatchMutation = useRollbackAuditBatchMutation({
    onSuccess: (res) => {
      if (res.conflicts.length > 0) {
        setRollbackConflicts(res.conflicts);
        inkadeNotifier.error(
          t("settings.auditPreviewConflictsReturnedTitle", { count: res.conflicts.length }),
          t("settings.auditPreviewConflictsReturnedDesc"),
        );
        return;
      }
      setRollbackConflicts([]);
      setPreviewBatchId(null);
      inkadeNotifier.success(
        t("settings.auditBatchRollbackSuccessTitle"),
        t("settings.auditBatchRollbackSuccessDesc", { count: res.items.length }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("settings.auditBatchRollbackFailedToast"), err),
  });
  const previewQuery = useQuery({
    queryKey: previewBatchId
      ? inkadeQueryKeys.auditBatchRollbackPreview(previewBatchId)
      : ["audit-batch-rollback-preview", "none"],
    queryFn: () => {
      if (!previewBatchId) {
        return Promise.reject(new Error("Missing batchId"));
      }
      return client.auditLogs.previewBatchRollback(previewBatchId);
    },
    enabled: Boolean(previewBatchId),
    retry: false,
  });

  const tokens = useMemo(() => tokensQuery.data ?? [], [tokensQuery.data]);
  const batches = useMemo(() => batchesQuery.data ?? [], [batchesQuery.data]);
  const rawLogs = useMemo(() => logsQuery.data ?? [], [logsQuery.data]);
  const visibleLogs = useMemo(
    () => (includeReadOnly ? rawLogs : rawLogs.filter((entry) => !isReadOnlyAuditPollingEntry(entry))),
    [includeReadOnly, rawLogs],
  );
  const docTitleById = useMemo(
    () => new Map<string, string>((docsQuery.data ?? []).map((doc) => [doc.id, doc.title])),
    [docsQuery.data],
  );
  const cascadePreview = useMemo(
    () => (hoveredAuditId ? computeEntityCascade(visibleLogs, hoveredAuditId) : null),
    [hoveredAuditId, visibleLogs],
  );
  const affectedCascadeIdSet = useMemo(
    () => new Set(cascadePreview?.affectedAuditIds ?? []),
    [cascadePreview],
  );
  const ledgerSummaryText = useMemo(() => formatAuditLedgerSummary(visibleLogs), [visibleLogs]);
  const decisionLabels: Readonly<Record<AuditDecision, string>> = useMemo(
    () => ({
      allowed: t("settings.decisionAllowed"),
      denied: t("settings.decisionDenied"),
      failed: t("settings.decisionFailed"),
    }),
    [t],
  );

  return {
    viewMode, setViewMode,
    hoveredAuditId, setHoveredAuditId,
    previewBatchId, setPreviewBatchId,
    rollbackConflicts, setRollbackConflicts,
    previewQuery,
    transportFilter, setTransportFilter,
    decisionFilter, setDecisionFilter,
    tokenFilter, setTokenFilter,
    batchFilter, setBatchFilter,
    actionFilter, setActionFilter,
    includeReadOnly, setIncludeReadOnly,
    canRollback,
    logsQuery, batchesQuery, rollbackMutation, rollbackBatchMutation,
    tokens, batches, visibleLogs, docTitleById,
    affectedCascadeIdSet, ledgerSummaryText, decisionLabels,
  };
}

export function AuditLogsSection(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const ctrl = useAuditLogsController();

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
            hasLogs={ctrl.visibleLogs.length > 0}
            isFetching={ctrl.logsQuery.isFetching}
            ledgerSummaryText={ctrl.ledgerSummaryText}
            onRefresh={() => void ctrl.logsQuery.refetch()}
          />
        }
        description={t("settings.auditLogsDesc")}
        title={t("settings.auditLogsTitle")}
      >
        <AuditLogsFilterToolbar
          actionFilter={ctrl.actionFilter}
          decisionFilter={ctrl.decisionFilter}
          decisionLabels={ctrl.decisionLabels}
          includeReadOnly={ctrl.includeReadOnly}
          onActionChange={ctrl.setActionFilter}
          onDecisionChange={ctrl.setDecisionFilter}
          onIncludeReadOnlyChange={ctrl.setIncludeReadOnly}
          onTokenChange={ctrl.setTokenFilter}
          onTransportChange={ctrl.setTransportFilter}
          onViewModeChange={ctrl.setViewMode}
          tokenFilter={ctrl.tokenFilter}
          tokens={ctrl.tokens}
          transportFilter={ctrl.transportFilter}
          viewMode={ctrl.viewMode}
        />
        <AuditBatchesStrip
          batches={ctrl.batches}
          canRollback={ctrl.canRollback}
          onRollbackBatch={(batchId) => {
            ctrl.setRollbackConflicts([]);
            ctrl.setPreviewBatchId(batchId);
          }}
          onSelectBatch={ctrl.setBatchFilter}
          rollingBackBatchId={
            ctrl.rollbackBatchMutation.isPending ? (ctrl.rollbackBatchMutation.variables?.batchId ?? null) : null
          }
          selectedBatchId={ctrl.batchFilter}
        />
        <AuditBatchRollbackPreviewDialog
          batchId={ctrl.previewBatchId}
          conflicts={ctrl.rollbackConflicts}
          isError={ctrl.previewQuery.isError}
          isPending={ctrl.previewQuery.isPending}
          onClose={() => {
            ctrl.setRollbackConflicts([]);
            ctrl.setPreviewBatchId(null);
          }}
          onConfirmRollback={(batchId, options) =>
            ctrl.rollbackBatchMutation.mutate({
              batchId,
              input: { force: options.force, purgeCreated: false },
            })
          }
          onRetry={() => void ctrl.previewQuery.refetch()}
          preview={ctrl.previewQuery.data}
          rollingBack={ctrl.rollbackBatchMutation.isPending}
        />
        <AuditLogsListBody
          affectedCascadeIdSet={ctrl.affectedCascadeIdSet}
          canRollback={ctrl.canRollback}
          decisionLabels={ctrl.decisionLabels}
          docTitleById={ctrl.docTitleById}
          error={ctrl.logsQuery.error ?? ctrl.batchesQuery.error}
          hoveredAuditId={ctrl.hoveredAuditId}
          isError={ctrl.logsQuery.isError || ctrl.batchesQuery.isError}
          isPending={ctrl.logsQuery.isPending}
          logs={ctrl.visibleLogs}
          onHoverRollback={ctrl.setHoveredAuditId}
          onRetry={() => {
            void ctrl.logsQuery.refetch();
            void ctrl.batchesQuery.refetch();
          }}
          onRollback={(id) => ctrl.rollbackMutation.mutate(id)}
          rollingBackId={ctrl.rollbackMutation.isPending ? (ctrl.rollbackMutation.variables ?? null) : null}
          viewMode={ctrl.viewMode}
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
