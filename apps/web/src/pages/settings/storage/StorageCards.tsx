import type {
  AttachmentId,
  AttachmentRecord,
  EntityAttachmentRecord,
  WorkspaceRuntimeTopology,
} from "@inkade/core";
import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeStorageBuckets } from "@inkade/client-runtime";
import {
  Badge,
  Button,
  CopyButton,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
} from "@inkade/ui";
import { TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { BucketMeter } from "../BucketMeter.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "../SettingsPanelStateShell.tsx";
import { SettingsTableSkeleton } from "../SettingsSkeletons.tsx";
import type { StorageMetricsSummary } from "../storage-metrics.ts";
import type { useStorageBucketSegments } from "../use-storage-bucket-segments.ts";
import { AttachmentsTable } from "./AttachmentsTable.tsx";

function StorageCompactStatsStrip({
  metrics,
  orphanCount,
  orphanBytes,
}: {
  readonly metrics: StorageMetricsSummary;
  readonly orphanCount: number;
  readonly orphanBytes: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid grid-cols-3 divide-x divide-border/60">
      <div className="px-3 py-2">
        <div className="text-[11px] text-muted-foreground">{t("settings.totalAttachmentsStat")}</div>
        <div className="font-heading text-base font-semibold tabular-nums text-foreground">
          {metrics.totalCount}
        </div>
      </div>
      <div className="px-3 py-2">
        <div className="text-[11px] text-muted-foreground">{t("settings.totalStorageStat")}</div>
        <div className="font-heading text-base font-semibold tabular-nums text-foreground">
          {formatBytes(metrics.totalBytes)}
        </div>
      </div>
      <div className="px-3 py-2">
        <div className="text-[11px] text-muted-foreground">{t("settings.orphanAttachmentsStat")}</div>
        <div className="font-heading text-base font-semibold tabular-nums text-foreground">
          {orphanCount}
          <span className="ml-1 text-[11px] font-normal text-muted-foreground">
            ({formatBytes(orphanBytes)})
          </span>
        </div>
      </div>
    </div>
  );
}

export function StorageRuntimeTopologyCard({
  topology,
}: {
  readonly topology: WorkspaceRuntimeTopology;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const activeQueues =
    topology.pendingFtsJobs + topology.pendingWorkerJobs + topology.leasedWorkerJobs;
  const activeWorkerJobs = topology.pendingWorkerJobs + topology.leasedWorkerJobs;
  const failedJobs = topology.failedFtsJobs + topology.failedWorkerJobs;
  const isS3 = topology.blobDriver === "s3";
  const isRemote = topology.workerMode === "remote";
  return (
    <div data-testid="storage-runtime-topology-card">
      <SettingsGroup
        description={t("settings.runtimeTopologyCardDesc")}
        title={t("settings.runtimeTopologyCardTitle")}
      >
        <div className="grid grid-cols-2 divide-x divide-y divide-border/60 sm:grid-cols-4 sm:divide-y-0">
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">
              {t("settings.runtimeTopologyStorageDriverLabel")}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
              <Badge size="sm" variant={isS3 ? "info" : "secondary"}>
                {isS3 ? t("settings.runtimeTopologyDriverS3") : t("settings.runtimeTopologyDriverLocal")}
              </Badge>
              {isS3 && topology.blobBucket ? (
                <Badge size="sm" variant="outline">
                  {t("settings.runtimeTopologyBucketBadge", { bucket: topology.blobBucket })}
                </Badge>
              ) : null}
            </div>
          </div>
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">
              {t("settings.runtimeTopologyWorkerModeLabel")}
            </div>
            <div className="mt-0.5">
              <Badge size="sm" variant={isRemote ? "info" : "secondary"}>
                {isRemote
                  ? t("settings.runtimeTopologyWorkerRemote")
                  : t("settings.runtimeTopologyWorkerEmbedded")}
              </Badge>
            </div>
          </div>
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">
              {t("settings.runtimeTopologyQueuesLabel")}
            </div>
            <div className="font-heading text-base font-semibold tabular-nums text-foreground">
              {activeQueues}
            </div>
            <div className="text-[11px] text-muted-foreground">
              {t("settings.runtimeTopologyBreakdown", {
                fts: topology.pendingFtsJobs,
                worker: activeWorkerJobs,
              })}
            </div>
          </div>
          <div className="px-3 py-2">
            <div className="text-[11px] text-muted-foreground">
              {t("settings.runtimeTopologyFailedLabel")}
            </div>
            <div className="flex items-center gap-1.5">
              <span className="font-heading text-base font-semibold tabular-nums text-foreground">
                {failedJobs}
              </span>
              <Badge size="sm" variant={failedJobs > 0 ? "warning" : "secondary"}>
                {failedJobs > 0
                  ? t("settings.runtimeTopologyStatusAttention")
                  : t("settings.runtimeTopologyStatusHealthy")}
              </Badge>
            </div>
            <div className="text-[11px] text-muted-foreground">
              {t("settings.runtimeTopologyBreakdown", {
                fts: topology.failedFtsJobs,
                worker: topology.failedWorkerJobs,
              })}
            </div>
          </div>
        </div>
      </SettingsGroup>
    </div>
  );
}

export function StorageAttachmentsDisclosure({
  filterMode,
  onFilterModeChange,
  allCount,
  orphanCount,
  isPending,
  isError = false,
  error,
  onRetry,
  visibleAttachments,
  orphanIdSet,
  bindingByAttachmentId,
  open,
  onOpenChange,
}: {
  readonly filterMode: "all" | "orphans";
  readonly onFilterModeChange: (next: "all" | "orphans") => void;
  readonly allCount: number;
  readonly orphanCount: number;
  readonly isPending: boolean;
  readonly isError?: boolean | undefined;
  readonly error?: unknown;
  readonly onRetry?: (() => void) | undefined;
  readonly visibleAttachments: readonly AttachmentRecord[];
  readonly orphanIdSet: ReadonlySet<AttachmentId>;
  readonly bindingByAttachmentId: ReadonlyMap<AttachmentId, EntityAttachmentRecord>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  const listContent = (
    <SettingsPanelStateShell
      emptyContent={
        <div className="px-4 py-4 text-xs text-muted-foreground sm:px-5">
          {filterMode === "orphans" ? t("settings.noOrphanAttachments") : t("settings.noAttachments")}
        </div>
      }
      error={error}
      errorTestId="storage-attachments-error"
      isEmpty={visibleAttachments.length === 0}
      isError={isError}
      isPending={isPending}
      onRetry={onRetry ?? (() => undefined)}
      skeleton={<SettingsTableSkeleton columns={5} rows={4} />}
    >
      <AttachmentsTable
        attachments={visibleAttachments}
        bindingByAttachmentId={bindingByAttachmentId}
        orphanIdSet={orphanIdSet}
      />
    </SettingsPanelStateShell>
  );

  return (
    <SettingsDisclosure
      badge={
        <Badge size="sm" variant="secondary">
          {allCount}
        </Badge>
      }
      onOpenChange={onOpenChange}
      open={open}
      settingId="storage-attachments"
      title={t("settings.attachmentsSummaryTitle")}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 sm:px-5">
        <SegmentedControl size="sm">
          <SegmentedControlItem onClick={() => onFilterModeChange("all")} pressed={filterMode === "all"}>
            {t("settings.attachmentsFilterAll", { count: allCount })}
          </SegmentedControlItem>
          <SegmentedControlItem onClick={() => onFilterModeChange("orphans")} pressed={filterMode === "orphans"}>
            {t("settings.attachmentsFilterOrphans", { count: orphanCount })}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>
      {listContent}
    </SettingsDisclosure>
  );
}

export function StorageQuotaGroup({
  bare = false,
  bucketsData,
  bucketSegments,
  metrics,
  orphanCount,
  orphanBytes,
  storageDiagnosticsText,
  canAdminStorage = true,
  cleanupPending,
  highlightedSettingId,
  onRegisterOrphansAnchor,
  onOpenCleanupConfirm,
}: {
  readonly bare?: boolean | undefined;
  readonly bucketsData: ReturnType<typeof useInkadeStorageBuckets>["data"];
  readonly bucketSegments: ReturnType<typeof useStorageBucketSegments>;
  readonly metrics: StorageMetricsSummary;
  readonly orphanCount: number;
  readonly orphanBytes: number;
  readonly storageDiagnosticsText: string;
  readonly canAdminStorage?: boolean | undefined;
  readonly cleanupPending: boolean;
  readonly highlightedSettingId: string | null;
  readonly onRegisterOrphansAnchor: (el: HTMLElement | null) => void;
  readonly onOpenCleanupConfirm: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const body = (
    <>
      {!canAdminStorage ? (
        <SettingsReadOnlyNotice
          message={t("settings.panelAdminRequiredHint")}
          testId="storage-panel-readonly-hint"
        />
      ) : null}
      <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
        {bucketsData ? (
          <>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {t("common.capacityUsed", {
                  used: formatBytes(bucketsData.totalUsedBytes),
                  total: formatBytes(bucketsData.quotaLimitBytes),
                })}
              </span>
            </div>
            <BucketMeter
              ariaLabel={t("settings.bucketMeterAria")}
              capacity={bucketsData.quotaLimitBytes}
              formatValue={(bytes) => formatBytes(bytes)}
              highWatermarkRatio={0.85}
              scaleMode="auto"
              segments={bucketSegments}
            />
          </>
        ) : null}
        <StorageCompactStatsStrip
          metrics={metrics}
          orphanBytes={orphanBytes}
          orphanCount={orphanCount}
        />
      </div>

      <div ref={onRegisterOrphansAnchor}>
        <SettingRow
          description={t("settings.cleanupOrphansDesc", {
            count: orphanCount,
            size: formatBytes(orphanBytes),
          })}
          highlighted={highlightedSettingId === "cleanup-orphans"}
          settingId="cleanup-orphans"
          title={t("settings.cleanupOrphansTitle")}
        >
          <Button
            disabled={!canAdminStorage || orphanCount === 0 || cleanupPending}
            onClick={onOpenCleanupConfirm}
            size="sm"
            type="button"
            variant="destructive-outline"
          >
            <TrashIcon className="size-3.5" />
            <span>{t("settings.cleanupOrphansTitle")}</span>
          </Button>
        </SettingRow>
      </div>
    </>
  );

  if (bare) return body;

  return (
    <SettingsGroup
      action={
        <CopyButton
          copiedLabel={t("settings.diagnosticsCopied")}
          label={t("settings.copyDiagnosticsBtn")}
          size="xs"
          value={storageDiagnosticsText}
          variant="ghost"
        />
      }
      description={t("settings.storageQuotaCardDesc")}
      title={t("settings.storageQuotaCardTitle")}
    >
      {body}
    </SettingsGroup>
  );
}
