import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeAttachments,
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
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type React from "react";
import { useMemo, useState } from "react";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getInkadeClient } from "../../lib/api.ts";
import { BucketMeter } from "./BucketMeter.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { SettingsTableSkeleton } from "./SettingsSkeletons.tsx";
import { buildStorageMetricsSummary } from "./storage-metrics.ts";
import { AttachmentsTable } from "./storage/AttachmentsTable.tsx";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

export function StorageSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const queryClient = useQueryClient();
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

  const visibleAttachments = filterMode === "orphans" ? orphanAttachments : allAttachments;

  const cleanupMutation = useMutation({
    mutationFn: () => getInkadeClient().attachments.cleanupOrphans(),
    onSuccess: (res) => {
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "attachments"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.storageBuckets() });
      inkadeNotifier.success(
        t("settings.cleanupOrphansSuccess", {
          count: res.deletedCount,
          size: formatBytes(res.freedBytes),
        }),
      );
    },
    onError: (err) => inkadeNotifier.error(t("settings.cleanupOrphansFailed"), err),
  });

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

      {bucketsQuery.data ? (
        <SettingsGroup title={t("settings.storageQuotaCardTitle")}>
          <div className="flex flex-col gap-3 px-4 py-3.5 sm:px-5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">{t("settings.storageQuotaCardDesc")}</p>
              <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                {t("common.capacityUsed", {
                  used: formatBytes(bucketsQuery.data.totalUsedBytes),
                  total: formatBytes(bucketsQuery.data.quotaLimitBytes),
                })}
              </span>
            </div>
            <BucketMeter
              ariaLabel={t("settings.bucketMeterAria")}
              capacity={bucketsQuery.data.quotaLimitBytes}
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
          {summaryQuery.isPending ? (
            <div aria-busy="true" className="flex flex-wrap gap-1.5">
              {["w-14", "w-20", "w-16", "w-24", "w-12", "w-18", "w-14", "w-20"].map((wClass, idx) => (
                <Skeleton className={`h-5 rounded-full ${wClass}`} key={idx} />
              ))}
            </div>
          ) : tags.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("settings.tagsOverviewEmpty")}</p>
          ) : (
            <div className="flex flex-wrap gap-1.5">
              {tags.slice(0, 40).map((entry) => (
                <Link key={entry.tag} search={{ tag: entry.tag }} to="/library">
                  <TagPill count={entry.count} tag={entry.tag} />
                </Link>
              ))}
            </div>
          )}
        </div>
      </SettingsGroup>

      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {t("settings.attachmentsSummaryTitle")}
          </h2>
          <SegmentedControl size="sm">
            <SegmentedControlItem onClick={() => setFilterMode("all")} pressed={filterMode === "all"}>
              {t("settings.attachmentsFilterAll", { count: allAttachments.length })}
            </SegmentedControlItem>
            <SegmentedControlItem
              onClick={() => setFilterMode("orphans")}
              pressed={filterMode === "orphans"}
            >
              {t("settings.attachmentsFilterOrphans", { count: orphanAttachments.length })}
            </SegmentedControlItem>
          </SegmentedControl>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <div className="rounded-xl border border-border bg-card px-4 py-3">
            <div className="text-xs text-muted-foreground">{t("settings.totalAttachmentsStat")}</div>
            <div className="mt-1 font-heading text-xl font-semibold tabular-nums">
              {metrics.totalCount}
            </div>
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
              {orphanAttachments.length}
              <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                ({formatBytes(orphanBytes)})
              </span>
            </div>
          </div>
        </div>

        {attachmentsQuery.isPending ? (
          <SettingsTableSkeleton columns={5} rows={4} />
        ) : visibleAttachments.length === 0 ? (
          <SettingsEmptyCard
            title={
              filterMode === "orphans"
                ? t("settings.noOrphanAttachments")
                : t("settings.noAttachments")
            }
          />
        ) : (
          <AttachmentsTable attachments={visibleAttachments} orphanIdSet={orphanIdSet} />
        )}
      </div>

      <DangerZone>
        <SettingRow
          description={t("settings.cleanupOrphansDesc", {
            count: orphanAttachments.length,
            size: formatBytes(orphanBytes),
          })}
          highlighted={highlightedSettingId === "cleanup-orphans"}
          settingId="cleanup-orphans"
          title={t("settings.cleanupOrphansTitle")}
        >
          <HoldConfirmButton
            disabled={orphanAttachments.length === 0 || cleanupMutation.isPending}
            holdingLabel={t("settings.holdingToCleanup")}
            onConfirm={() => cleanupMutation.mutate()}
            size="sm"
          >
            {t("settings.holdToCleanupOrphans")}
          </HoldConfirmButton>
        </SettingRow>
      </DangerZone>
    </div>
  );
}
