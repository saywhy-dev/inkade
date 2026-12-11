import { type AttachmentId, type AttachmentRecord, formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAttachments,
  useInkadeMutation,
  useInkadeStorageBuckets,
} from "@inkade/sdk/react";
import {
  Badge,
  Button,
  ConfirmActionDialog,
  CopyButton,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { BucketMeter } from "./BucketMeter.tsx";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";
import { SettingsTableSkeleton } from "./SettingsSkeletons.tsx";
import { buildStorageMetricsSummary, type StorageMetricsSummary } from "./storage-metrics.ts";
import { AttachmentsTable } from "./storage/AttachmentsTable.tsx";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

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

function StorageAttachmentsDisclosure({
  filterMode,
  onFilterModeChange,
  allCount,
  orphanCount,
  isPending,
  visibleAttachments,
  orphanIdSet,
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
    listContent = <AttachmentsTable attachments={visibleAttachments} orphanIdSet={orphanIdSet} />;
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

function useStorageSettingsData(onCleanupSuccess: () => void) {
  const { t } = useInkadeTranslation();
  const attachmentsQuery = useInkadeAttachments();
  const orphansQuery = useInkadeAttachments({ orphanOnly: true });
  const bucketsQuery = useInkadeStorageBuckets();

  const allAttachments = useMemo(() => attachmentsQuery.data ?? [], [attachmentsQuery.data]);
  const orphanAttachments = useMemo(
    () => orphansQuery.data ?? allAttachments.filter((a) => a.documentId === null),
    [orphansQuery.data, allAttachments],
  );
  const orphanIdSet = useMemo(() => new Set(orphanAttachments.map((a) => a.id)), [orphanAttachments]);
  const metrics = useMemo(() => buildStorageMetricsSummary(allAttachments), [allAttachments]);
  const orphanBytes = useMemo(
    () =>
      orphansQuery.data
        ? orphanAttachments.reduce((sum, item) => sum + item.byteSize, 0)
        : metrics.orphanBytes,
    [metrics.orphanBytes, orphanAttachments, orphansQuery.data],
  );
  const cleanupMutation = useInkadeMutation(
    {
      mutationFn: (client) => client.attachments.cleanupOrphans(),
      onSuccessInvalidate: ({ queryClient }) => [
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.attachmentsPrefix() }),
        queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.storageBuckets() }),
      ],
    },
    {
      onSuccess: (res) => {
        onCleanupSuccess();
        inkadeNotifier.success(
          t("settings.cleanupOrphansSuccess", { count: res.deletedCount, size: formatBytes(res.freedBytes) }),
        );
      },
      onError: (err) => inkadeNotifier.error(t("settings.cleanupOrphansFailed"), err),
    },
  );
  const bucketSegments = useStorageBucketSegments(bucketsQuery.data);
  const storageDiagnosticsText = useMemo(
    () =>
      JSON.stringify(
        {
          totalAttachments: metrics.totalCount,
          orphanAttachments: orphanAttachments.length,
          attachmentBytes: metrics.totalBytes,
          buckets: bucketsQuery.data ?? null,
        },
        null,
        2,
      ),
    [bucketsQuery.data, metrics.totalBytes, metrics.totalCount, orphanAttachments.length],
  );

  return {
    allAttachments,
    orphanAttachments,
    orphanIdSet,
    metrics,
    orphanBytes,
    cleanupMutation,
    bucketsData: bucketsQuery.data,
    bucketSegments,
    storageDiagnosticsText,
    attachmentsPending: attachmentsQuery.isPending,
  };
}

function StorageQuotaGroup({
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

const STORAGE_ATTACHMENT_SETTING_IDS = ["cleanup-orphans", "storage-attachments"] as const;

function StorageOverviewView({
  showSectionHeader,
}: {
  readonly showSectionHeader: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const [filterMode, setFilterMode] = useState<"all" | "orphans">("all");
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const [attachmentsOpen, setAttachmentsOpen] = useState(
    highlightedSettingId === "cleanup-orphans" || highlightedSettingId === "storage-attachments",
  );
  const expandAttachments = useCallback(() => setAttachmentsOpen(true), []);

  useSettingsDisclosureAutoExpand(STORAGE_ATTACHMENT_SETTING_IDS, expandAttachments);

  const s = useStorageSettingsData(() => setConfirmCleanupOpen(false));
  const visibleAttachments = filterMode === "orphans" ? s.orphanAttachments : s.allAttachments;

  return (
    <div className="flex flex-col gap-6">
      {showSectionHeader ? (
        <SettingsSectionHeader
          actions={
            <CopyButton
              copiedLabel={t("settings.diagnosticsCopied")}
              label={t("settings.copyDiagnostics")}
              showLabel
              size="sm"
              value={s.storageDiagnosticsText}
              variant="outline"
            />
          }
          description={t("settings.storageDesc")}
          title={t("settings.storageTitle")}
        />
      ) : null}

      <StorageQuotaGroup
        bucketsData={s.bucketsData}
        bucketSegments={s.bucketSegments}
        cleanupPending={s.cleanupMutation.isPending}
        highlightedSettingId={highlightedSettingId}
        metrics={s.metrics}
        onOpenCleanupConfirm={() => setConfirmCleanupOpen(true)}
        onRegisterOrphansAnchor={(el) => registry?.registerSettingAnchor("cleanup-orphans", el)}
        orphanBytes={s.orphanBytes}
        orphanCount={s.orphanAttachments.length}
        storageDiagnosticsText={s.storageDiagnosticsText}
      />

      <StorageAttachmentsDisclosure
        allCount={s.allAttachments.length}
        filterMode={filterMode}
        isPending={s.attachmentsPending}
        onFilterModeChange={setFilterMode}
        onOpenChange={setAttachmentsOpen}
        open={attachmentsOpen}
        orphanCount={s.orphanAttachments.length}
        orphanIdSet={s.orphanIdSet}
        visibleAttachments={visibleAttachments}
      />

      <ConfirmActionDialog
        confirmLabel={t("settings.cleanupOrphansTitle")}
        description={t("settings.cleanupOrphansDesc", {
          count: s.orphanAttachments.length,
          size: formatBytes(s.orphanBytes),
        })}
        destructive
        onConfirm={() => s.cleanupMutation.mutate(undefined)}
        onOpenChange={setConfirmCleanupOpen}
        open={confirmCleanupOpen}
        pending={s.cleanupMutation.isPending}
        title={t("settings.cleanupOrphansTitle")}
      />
    </div>
  );
}

/** Section stack for merged Storage & Data pages; owns no standalone page header. */
export function StorageOverviewSections(): React.ReactElement {
  return <StorageOverviewView showSectionHeader={false} />;
}

export function StorageSettings(): React.ReactElement {
  return <StorageOverviewView showSectionHeader />;
}
