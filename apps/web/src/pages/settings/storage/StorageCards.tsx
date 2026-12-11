import type { AttachmentId, AttachmentRecord, EntityAttachmentRecord } from "@inkade/core";
import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { useInkadeStorageBuckets } from "@inkade/sdk/react";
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
import { SettingsTableSkeleton } from "../SettingsSkeletons.tsx";
import type { StorageMetricsSummary } from "../storage-metrics.ts";
import type { useStorageBucketSegments } from "../use-storage-bucket-segments.ts";
import { AttachmentsTable } from "./AttachmentsTable.tsx";

export function StorageCompactStatsStrip({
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
    <div className="grid grid-cols-3 divide-x divide-border/60 rounded-lg border border-border/70 bg-background/60">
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

export function StorageAttachmentsDisclosure({
  filterMode,
  onFilterModeChange,
  allCount,
  orphanCount,
  isPending,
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
  readonly visibleAttachments: readonly AttachmentRecord[];
  readonly orphanIdSet: ReadonlySet<AttachmentId>;
  readonly bindingByAttachmentId: ReadonlyMap<AttachmentId, EntityAttachmentRecord>;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();

  let listContent: React.ReactElement;
  if (isPending) {
    listContent = <SettingsTableSkeleton columns={5} rows={4} />;
  } else if (visibleAttachments.length === 0) {
    listContent = (
      <div className="px-4 py-4 text-xs text-muted-foreground sm:px-5">
        {filterMode === "orphans" ? t("settings.noOrphanAttachments") : t("settings.noAttachments")}
      </div>
    );
  } else {
    listContent = (
      <AttachmentsTable
        attachments={visibleAttachments}
        bindingByAttachmentId={bindingByAttachmentId}
        orphanIdSet={orphanIdSet}
      />
    );
  }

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
  bucketsData,
  bucketSegments,
  metrics,
  orphanCount,
  orphanBytes,
  storageDiagnosticsText,
  cleanupPending,
  highlightedSettingId,
  onRegisterOrphansAnchor,
  onOpenCleanupConfirm,
}: {
  readonly bucketsData: ReturnType<typeof useInkadeStorageBuckets>["data"];
  readonly bucketSegments: ReturnType<typeof useStorageBucketSegments>;
  readonly metrics: StorageMetricsSummary;
  readonly orphanCount: number;
  readonly orphanBytes: number;
  readonly storageDiagnosticsText: string;
  readonly cleanupPending: boolean;
  readonly highlightedSettingId: string | null;
  readonly onRegisterOrphansAnchor: (el: HTMLElement | null) => void;
  readonly onOpenCleanupConfirm: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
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
            disabled={orphanCount === 0 || cleanupPending}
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
    </SettingsGroup>
  );
}
