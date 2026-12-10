import { type AttachmentId, type AttachmentRecord, formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAttachments,
  useInkadeMutation,
  useInkadeStorageBuckets,
} from "@inkade/sdk/react";
import {
  Button,
  ConfirmActionDialog,
  CopyButton,
  DangerZone,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsEmptyCard,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { BucketMeter } from "./BucketMeter.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsTableSkeleton } from "./SettingsSkeletons.tsx";
import { buildStorageMetricsSummary, type StorageMetricsSummary } from "./storage-metrics.ts";
import { AttachmentsTable } from "./storage/AttachmentsTable.tsx";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

interface StorageAttachmentsSectionProps {
  readonly filterMode: "all" | "orphans";
  readonly onFilterModeChange: (next: "all" | "orphans") => void;
  readonly allCount: number;
  readonly orphanCount: number;
  readonly orphanBytes: number;
  readonly metrics: StorageMetricsSummary;
  readonly isPending: boolean;
  readonly visibleAttachments: readonly AttachmentRecord[];
  readonly orphanIdSet: ReadonlySet<AttachmentId>;
}

function StorageAttachmentsSection({
  filterMode,
  onFilterModeChange,
  allCount,
  orphanCount,
  orphanBytes,
  metrics,
  isPending,
  visibleAttachments,
  orphanIdSet,
}: StorageAttachmentsSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  let listContent: React.ReactElement;
  if (isPending) {
    listContent = <SettingsTableSkeleton columns={5} rows={4} />;
  } else if (visibleAttachments.length === 0) {
    listContent = (
      <SettingsEmptyCard
        title={filterMode === "orphans" ? t("settings.noOrphanAttachments") : t("settings.noAttachments")}
      />
    );
  } else {
    listContent = <AttachmentsTable attachments={visibleAttachments} orphanIdSet={orphanIdSet} />;
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
          {t("settings.attachmentsSummaryTitle")}
        </h2>
        <SegmentedControl size="sm">
          <SegmentedControlItem onClick={() => onFilterModeChange("all")} pressed={filterMode === "all"}>
            {t("settings.attachmentsFilterAll", { count: allCount })}
          </SegmentedControlItem>
          <SegmentedControlItem onClick={() => onFilterModeChange("orphans")} pressed={filterMode === "orphans"}>
            {t("settings.attachmentsFilterOrphans", { count: orphanCount })}
          </SegmentedControlItem>
        </SegmentedControl>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <div className="text-xs text-muted-foreground">{t("settings.totalAttachmentsStat")}</div>
          <div className="mt-1 font-heading text-xl font-semibold tabular-nums">{metrics.totalCount}</div>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <div className="text-xs text-muted-foreground">{t("settings.totalStorageStat")}</div>
          <div className="mt-1 font-heading text-xl font-semibold tabular-nums">
            {formatBytes(metrics.totalBytes)}
          </div>
        </div>
        <div className="rounded-xl border border-border bg-card px-4 py-3">
          <div className="text-xs text-muted-foreground">{t("settings.orphanAttachmentsStat")}</div>
          <div className="mt-1 font-heading text-xl font-semibold tabular-nums">
            {orphanCount}
            <span className="ml-1.5 text-xs font-normal text-muted-foreground">({formatBytes(orphanBytes)})</span>
          </div>
        </div>
      </div>

      {listContent}
    </div>
  );
}

interface StorageOverviewCardsProps {
  readonly bucketsData: ReturnType<typeof useInkadeStorageBuckets>["data"];
  readonly bucketSegments: ReturnType<typeof useStorageBucketSegments>;
}

function StorageOverviewCards({
  bucketsData,
  bucketSegments,
}: StorageOverviewCardsProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  if (!bucketsData) return null;
  return (
    <SettingsGroup title={t("settings.storageQuotaCardTitle")}>
      <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-xs text-muted-foreground">{t("settings.storageQuotaCardDesc")}</p>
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
      </div>
    </SettingsGroup>
  );
}

function StorageCleanupDangerZone({
  orphanCount,
  orphanBytes,
  highlighted,
  pending,
  onRequestCleanup,
}: {
  readonly orphanCount: number;
  readonly orphanBytes: number;
  readonly highlighted: boolean;
  readonly pending: boolean;
  readonly onRequestCleanup: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <DangerZone>
      <SettingRow
        description={t("settings.cleanupOrphansDesc", {
          count: orphanCount,
          size: formatBytes(orphanBytes),
        })}
        highlighted={highlighted}
        settingId="cleanup-orphans"
        title={t("settings.cleanupOrphansTitle")}
      >
        <Button
          disabled={orphanCount === 0 || pending}
          onClick={onRequestCleanup}
          size="sm"
          type="button"
          variant="destructive-outline"
        >
          <TrashIcon className="size-3.5" />
          <span>{t("settings.cleanupOrphansTitle")}</span>
        </Button>
      </SettingRow>
    </DangerZone>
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

export function StorageSettings({
  embedded = false,
}: {
  readonly embedded?: boolean | undefined;
} = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const [filterMode, setFilterMode] = useState<"all" | "orphans">("all");
  const [confirmCleanupOpen, setConfirmCleanupOpen] = useState(false);
  const s = useStorageSettingsData(() => setConfirmCleanupOpen(false));
  const visibleAttachments = filterMode === "orphans" ? s.orphanAttachments : s.allAttachments;

  return (
    <div className="flex flex-col gap-6">
      {!embedded ? (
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

      <StorageOverviewCards bucketSegments={s.bucketSegments} bucketsData={s.bucketsData} />

      <StorageAttachmentsSection
        allCount={s.allAttachments.length}
        filterMode={filterMode}
        isPending={s.attachmentsPending}
        metrics={s.metrics}
        onFilterModeChange={setFilterMode}
        orphanBytes={s.orphanBytes}
        orphanCount={s.orphanAttachments.length}
        orphanIdSet={s.orphanIdSet}
        visibleAttachments={visibleAttachments}
      />

      <StorageCleanupDangerZone
        highlighted={highlightedSettingId === "cleanup-orphans"}
        onRequestCleanup={() => setConfirmCleanupOpen(true)}
        orphanBytes={s.orphanBytes}
        orphanCount={s.orphanAttachments.length}
        pending={s.cleanupMutation.isPending}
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
