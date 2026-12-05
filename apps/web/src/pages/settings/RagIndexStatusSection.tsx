import type { ReindexSearchResult, StorageBucketsResponse } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, SettingRow, SettingsGroup, Skeleton } from "@inkade/ui";
import { CheckCircleIcon } from "@solar-icons/react/linear/check-circle";
import { CpuIcon } from "@solar-icons/react/linear/cpu";
import { DatabaseIcon } from "@solar-icons/react/linear/database";
import { RefreshIcon } from "@solar-icons/react/linear/refresh";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { BucketMeter, type BucketMeterSegment } from "./BucketMeter.tsx";
import { formatByteSize } from "./types.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export interface RagIndexStatusSectionProps {
  readonly bucketsData: StorageBucketsResponse | undefined;
  readonly bucketSegments: readonly BucketMeterSegment[];
  readonly summaryPending: boolean;
  readonly totalDocs: number;
  readonly spaceCount: number;
  readonly tagCount: number;
  readonly providerName: string;
  readonly modelName: string;
  readonly indexedDocs: number;
  readonly bucketTotalDocs: number;
  readonly indexedChunks: number;
  readonly indexedDimensions: number;
  readonly lastIndexedAt: string | null;
  readonly canReindex: boolean;
  readonly permissionLabel: string;
  readonly reindexPending: boolean;
  readonly reindexProgress: {
    readonly active: boolean;
    readonly processedDocs: number;
    readonly totalDocs: number;
    readonly processedChunks: number;
  } | undefined;
  readonly progressPct: number;
  readonly lastResult: ReindexSearchResult | null;
  readonly onReindex: () => void;
}

function ReindexActionRow({
  canReindex,
  permissionLabel,
  reindexPending,
  reindexProgress,
  bucketTotalDocs,
  indexedChunks,
  progressPct,
  lastResult,
  onReindex,
}: Pick<
  RagIndexStatusSectionProps,
  | "canReindex"
  | "permissionLabel"
  | "reindexPending"
  | "reindexProgress"
  | "bucketTotalDocs"
  | "indexedChunks"
  | "progressPct"
  | "lastResult"
  | "onReindex"
>): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <SettingRow
      description={t("settings.ragReindexDesc")}
      layout="vertical"
      title={t("settings.ragReindexTitle")}
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        {!canReindex ? (
          <p className="text-xs text-warning-text">
            {t("settings.ragAdminRequiredHint", { permission: permissionLabel })}
          </p>
        ) : (
          <div />
        )}
        <Button
          disabled={!canReindex}
          loading={reindexPending}
          onClick={onReindex}
          size="sm"
          variant="outline"
        >
          <RefreshIcon className={reindexPending ? "animate-spin" : undefined} />
          <span>
            {reindexPending ? t("settings.ragReindexingAction") : t("settings.ragReindexAction")}
          </span>
        </Button>
      </div>

      {reindexPending || reindexProgress?.active ? (
        <div className="flex flex-col gap-1.5 pt-1" role="status">
          <div className="flex items-center justify-between text-xs text-muted-foreground tabular-nums">
            <span>
              {t("settings.ragProgressLabel", {
                processed: reindexProgress?.processedDocs ?? 0,
                total: reindexProgress?.totalDocs ?? bucketTotalDocs,
                chunks: reindexProgress?.processedChunks ?? indexedChunks,
              })}
            </span>
            <span>{`${progressPct}%`}</span>
          </div>
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
            <div
              className="h-full rounded-full bg-primary transition-[width] duration-[var(--duration-fast)]"
              style={{ width: `${Math.max(8, progressPct)}%` }}
            />
          </div>
        </div>
      ) : null}

      {lastResult ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success-text"
          role="status"
        >
          <CheckCircleIcon className="size-4 shrink-0" />
          <span>
            {t("settings.ragReindexResultBanner", {
              indexed: lastResult.indexedCount,
              skipped: lastResult.skippedCount,
              provider: lastResult.provider,
              model: lastResult.model,
            })}
          </span>
        </div>
      ) : null}
    </SettingRow>
  );
}

export function RagIndexStatusSection(props: RagIndexStatusSectionProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const {
    bucketsData,
    bucketSegments,
    summaryPending,
    totalDocs,
    spaceCount,
    tagCount,
    providerName,
    modelName,
    indexedDocs,
    bucketTotalDocs,
    indexedChunks,
    indexedDimensions,
    lastIndexedAt,
  } = props;

  return (
    <>
      {bucketsData ? (
        <SettingsGroup title={t("settings.ragBucketsSummaryTitle")}>
          <SettingRow
            badge={
              <Badge size="sm" variant="secondary">
                {t("settings.ragIndexedCoverage", { indexed: indexedDocs, total: bucketTotalDocs })}
              </Badge>
            }
            description={t("settings.storageQuotaCardDesc")}
            layout="vertical"
            title={t("settings.storageQuotaCardTitle")}
          >
            <BucketMeter
              ariaLabel={t("settings.bucketMeterAria")}
              capacity={bucketsData.quotaLimitBytes}
              formatValue={(bytes) => formatByteSize(bytes)}
              highWatermarkRatio={0.85}
              scaleMode="auto"
              segments={bucketSegments}
            />
          </SettingRow>
        </SettingsGroup>
      ) : null}

      <SettingsGroup>
        <SettingRow
          badge={
            <Badge size="sm" variant="secondary">
              <SparklesIcon className="size-3 text-primary" />
              {t("settings.ragStatusReady")}
            </Badge>
          }
          description={t("settings.ragEngineDesc")}
          title={t("settings.ragModeEngineLabel")}
        >
          <span className="font-mono text-xs text-muted-foreground">
            {t("settings.ragChunksStat", {
              docs: indexedDocs,
              chunks: indexedChunks,
              dimensions: indexedDimensions,
            })}
          </span>
        </SettingRow>

        <SettingRow
          description={t("settings.ragDocCountDesc")}
          highlighted={highlightedSettingId === "rag-reindex"}
          settingId="rag-reindex"
          title={t("settings.ragDocCountTitle")}
        >
          {summaryPending ? (
            <Skeleton className="h-5 w-40" />
          ) : (
            <div className="flex flex-col items-end gap-0.5 text-right">
              <span className="inline-flex items-center gap-1.5 text-xs font-medium text-foreground tabular-nums">
                <DatabaseIcon className="size-3.5 text-muted-foreground" />
                {t("settings.ragDocCountStat", { docs: totalDocs, spaces: spaceCount, tags: tagCount })}
              </span>
              <span className="text-[11px] text-muted-foreground tabular-nums">
                {lastIndexedAt
                  ? t("settings.ragLastIndexedAt", { time: formatTimestamp(lastIndexedAt) })
                  : t("settings.ragNotIndexedYet")}
              </span>
            </div>
          )}
        </SettingRow>

        <SettingRow description={t("settings.ragModelDesc")} title={t("settings.ragModelTitle")}>
          <span className="inline-flex items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1 font-mono text-xs text-foreground">
            <CpuIcon className="size-3.5 text-muted-foreground" />
            <span>{`${providerName} / ${modelName}`}</span>
          </span>
        </SettingRow>

        <ReindexActionRow {...props} />
      </SettingsGroup>
    </>
  );
}
