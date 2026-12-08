import { type AttachmentId, type AttachmentRecord, formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAttachments,
  useInkadeMutation,
  useInkadeStorageBuckets,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import {
  CopyButton,
  DangerZone,
  HoldConfirmButton,
  SegmentedControl,
  SegmentedControlItem,
  SettingRow,
  SettingsEmptyCard,
  SettingsGroup,
  SettingsSectionHeader,
  Skeleton,
  TagPill,
} from "@inkade/ui";
import { Link } from "@tanstack/react-router";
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

const TAG_SKELETON_WIDTHS = ["w-14", "w-20", "w-16", "w-24", "w-12", "w-18", "w-14", "w-20"] as const;

interface StorageOverviewCardsProps {
  readonly bucketsData: ReturnType<typeof useInkadeStorageBuckets>["data"];
  readonly bucketSegments: ReturnType<typeof useStorageBucketSegments>;
  readonly tagsPending: boolean;
  readonly tags: readonly { readonly tag: string; readonly count: number }[];
}

function StorageOverviewCards({
  bucketsData,
  bucketSegments,
  tagsPending,
  tags,
}: StorageOverviewCardsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <>
      {bucketsData ? (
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
      ) : null}

      <SettingsGroup title={t("settings.tagsOverviewTitle", { count: tags.length })}>
        <div className="px-4 py-3.5 sm:px-5">
          {tagsPending ? (
            <div aria-busy="true" className="flex flex-wrap gap-1.5">
              {TAG_SKELETON_WIDTHS.map((wClass, idx) => (
                <Skeleton className={`h-5 rounded-full ${wClass}`} key={idx} />
              ))}
            </div>
          ) : null}
          {!tagsPending && tags.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("settings.tagsOverviewEmpty")}</p>
          ) : null}
          {!tagsPending && tags.length > 0 ? (
            <div className="flex flex-wrap gap-1.5">
              {tags.slice(0, 40).map((entry) => (
                <Link key={entry.tag} search={{ tag: entry.tag }} to="/library">
                  <TagPill count={entry.count} tag={entry.tag} />
                </Link>
              ))}
            </div>
          ) : null}
        </div>
      </SettingsGroup>
    </>
  );
}

function StorageCleanupDangerZone({
  orphanCount,
  orphanBytes,
  highlighted,
  pending,
  onConfirm,
}: {
  readonly orphanCount: number;
  readonly orphanBytes: number;
  readonly highlighted: boolean;
  readonly pending: boolean;
  readonly onConfirm: () => void;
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
        <HoldConfirmButton
          disabled={orphanCount === 0 || pending}
          holdingLabel={t("settings.holdingToCleanup")}
          onConfirm={onConfirm}
          size="sm"
        >
          {t("settings.holdToCleanupOrphans")}
        </HoldConfirmButton>
      </SettingRow>
    </DangerZone>
  );
}

export function StorageSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const [filterMode, setFilterMode] = useState<"all" | "orphans">("all");

  const attachmentsQuery = useInkadeAttachments();
  const orphansQuery = useInkadeAttachments({ orphanOnly: true });
  const summaryQuery = useInkadeWorkspaceSummary();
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
        inkadeNotifier.success(
          t("settings.cleanupOrphansSuccess", {
            count: res.deletedCount,
            size: formatBytes(res.freedBytes),
          }),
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

  const tags = summaryQuery.data?.tags ?? [];
  const visibleAttachments = filterMode === "orphans" ? orphanAttachments : allAttachments;

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        actions={
          <CopyButton
            copiedLabel={t("settings.diagnosticsCopied")}
            label={t("settings.copyDiagnostics")}
            showLabel
            size="sm"
            value={storageDiagnosticsText}
            variant="outline"
          />
        }
        description={t("settings.storageDesc")}
        title={t("settings.storageTitle")}
      />

      <StorageOverviewCards
        bucketSegments={bucketSegments}
        bucketsData={bucketsQuery.data}
        tags={tags}
        tagsPending={summaryQuery.isPending}
      />

      <StorageAttachmentsSection
        allCount={allAttachments.length}
        filterMode={filterMode}
        isPending={attachmentsQuery.isPending}
        metrics={metrics}
        onFilterModeChange={setFilterMode}
        orphanBytes={orphanBytes}
        orphanCount={orphanAttachments.length}
        orphanIdSet={orphanIdSet}
        visibleAttachments={visibleAttachments}
      />

      <StorageCleanupDangerZone
        highlighted={highlightedSettingId === "cleanup-orphans"}
        onConfirm={() => cleanupMutation.mutate(undefined)}
        orphanBytes={orphanBytes}
        orphanCount={orphanAttachments.length}
        pending={cleanupMutation.isPending}
      />
    </div>
  );
}
