import { formatBytes, type ReindexSearchResult, type StorageBucketsResponse } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, CopyButton, SettingRow, SettingsGroup, Skeleton } from "@inkade/ui";
import {
  CheckCircleIcon,
  CpuIcon,
  DatabaseIcon,
  RefreshIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { BucketMeter, type BucketMeterSegment } from "./BucketMeter.tsx";
import {
  useHighlightedSettingId,
  useSettingsSearchRegistry,
} from "./settings-search-context.tsx";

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
  readonly ragDiagnostics: string;
  readonly onReindex: () => void;
}

function RagReindexFeedback({
  reindexPending,
  reindexProgress,
  bucketTotalDocs,
  indexedChunks,
  progressPct,
  lastResult,
}: Pick<
  RagIndexStatusSectionProps,
  | "reindexPending"
  | "reindexProgress"
  | "bucketTotalDocs"
  | "indexedChunks"
  | "progressPct"
  | "lastResult"
>): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  return (
    <>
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
          className="flex items-center gap-2 rounded-lg border border-success-border bg-success-subtle px-3 py-2 text-xs text-success-text"
          role="status"
        >
          <CheckCircleIcon className="size-3.5 shrink-0" />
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
    </>
  );
}

export function RagIndexHealthGroup({
  bucketsData,
  bucketSegments,
  indexedDocs,
  bucketTotalDocs,
  lastIndexedAt,
  canReindex,
  permissionLabel,
  reindexPending,
  reindexProgress,
  indexedChunks,
  progressPct,
  lastResult,
  onReindex,
}: Pick<
  RagIndexStatusSectionProps,
  | "bucketsData"
  | "bucketSegments"
  | "indexedDocs"
  | "bucketTotalDocs"
  | "lastIndexedAt"
  | "canReindex"
  | "permissionLabel"
  | "reindexPending"
  | "reindexProgress"
  | "indexedChunks"
  | "progressPct"
  | "lastResult"
  | "onReindex"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const [manualRebuildOpen, setManualRebuildOpen] = useState(false);
  const needsRebuild = bucketTotalDocs > 0 && indexedDocs < bucketTotalDocs;
  const showRebuildButton = needsRebuild || reindexPending || Boolean(reindexProgress?.active) || Boolean(lastResult) || manualRebuildOpen;
  let indexStatusHint = t("settings.intelligenceIndexHealthyNote");
  if (needsRebuild) {
    indexStatusHint = t("settings.intelligenceIndexNeedsRebuild");
  } else if (showRebuildButton) {
    indexStatusHint = t("settings.ragReindexDesc");
  }

  return (
    <SettingsGroup title={t("settings.ragBucketsSummaryTitle")}>
      <SettingRow
        badge={
          <Badge className="tabular-nums" size="sm" variant={needsRebuild ? "warning" : "secondary"}>
            {t("settings.ragIndexedCoverage", { indexed: indexedDocs, total: bucketTotalDocs })}
          </Badge>
        }
        description={
          lastIndexedAt
            ? t("settings.ragLastIndexedAt", { time: formatTimestamp(lastIndexedAt) })
            : t("settings.ragNotIndexedYet")
        }
        highlighted={highlightedSettingId === "rag-reindex"}
        layout="vertical"
        settingId="rag-reindex"
        title={t("settings.ragReindexTitle")}
      >
        {bucketsData ? (
          <BucketMeter
            ariaLabel={t("settings.bucketMeterAria")}
            capacity={bucketsData.quotaLimitBytes}
            formatValue={(bytes) => formatBytes(bytes)}
            highWatermarkRatio={0.85}
            scaleMode="auto"
            segments={bucketSegments}
          />
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
          {!canReindex ? (
            <p className="text-xs text-warning-text">
              {t("settings.ragAdminRequiredHint", { permission: permissionLabel })}
            </p>
          ) : (
            <p className="text-xs text-muted-foreground">{indexStatusHint}</p>
          )}
          {showRebuildButton ? (
            <Button
              disabled={!canReindex}
              loading={reindexPending}
              onClick={onReindex}
              size="sm"
              type="button"
              variant="outline"
            >
              <RefreshIcon />
              <span>
                {reindexPending ? t("settings.ragReindexingAction") : t("settings.ragReindexAction")}
              </span>
            </Button>
          ) : (
            <Button
              data-testid="rag-manual-rebuild-toggle"
              onClick={() => setManualRebuildOpen(true)}
              size="xs"
              type="button"
              variant="ghost"
            >
              {t("settings.intelligenceRebuildManualToggle")}
            </Button>
          )}
        </div>

        <RagReindexFeedback
          bucketTotalDocs={bucketTotalDocs}
          indexedChunks={indexedChunks}
          lastResult={lastResult}
          progressPct={progressPct}
          reindexPending={reindexPending}
          reindexProgress={reindexProgress}
        />
      </SettingRow>
    </SettingsGroup>
  );
}

export function RagDiagnosticsRows({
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
  ragDiagnostics,
}: Pick<
  RagIndexStatusSectionProps,
  | "summaryPending"
  | "totalDocs"
  | "spaceCount"
  | "tagCount"
  | "providerName"
  | "modelName"
  | "indexedDocs"
  | "bucketTotalDocs"
  | "indexedChunks"
  | "indexedDimensions"
  | "lastIndexedAt"
  | "ragDiagnostics"
>): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const needsRebuild = bucketTotalDocs > 0 && indexedDocs < bucketTotalDocs;
  let ragStatusVariant: "secondary" | "warning" | "outline" = "secondary";
  let ragStatusLabel = t("settings.ragStatusReady");
  if (bucketTotalDocs === 0) {
    ragStatusVariant = "outline";
    ragStatusLabel = t("document.ragStatusEmpty");
  } else if (needsRebuild) {
    ragStatusVariant = "warning";
    ragStatusLabel = t("document.ragStatusNeedsRebuild");
  }

  return (
    <>
      <div ref={(el) => registry?.registerSettingAnchor("rag-engine", el)}>
        <SettingRow
          badge={
            <Badge size="sm" variant={ragStatusVariant}>
              <SparklesIcon className="size-3 text-primary" />
              {ragStatusLabel}
            </Badge>
          }
          description={t("settings.ragEngineDesc")}
          highlighted={highlightedSettingId === "rag-engine"}
          settingId="rag-engine"
          title={t("settings.ragModeEngineLabel")}
        >
          <span className="font-mono text-xs tabular-nums text-muted-foreground">
            {t("settings.ragChunksStat", {
              docs: indexedDocs,
              chunks: indexedChunks,
              dimensions: indexedDimensions,
            })}
          </span>
        </SettingRow>
      </div>

      <div ref={(el) => registry?.registerSettingAnchor("rag-doc-count", el)}>
        <SettingRow
          description={t("settings.ragDocCountDesc")}
          highlighted={highlightedSettingId === "rag-doc-count"}
          settingId="rag-doc-count"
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
      </div>

      <SettingRow description={t("settings.ragModelDesc")} title={t("settings.ragModelTitle")}>
        <span className="inline-flex items-center gap-1.5 rounded-md border bg-muted/50 px-2 py-1 font-mono text-xs text-foreground">
          <CpuIcon className="size-3.5 text-muted-foreground" />
          <span>{`${providerName} / ${modelName}`}</span>
        </span>
      </SettingRow>

      <div className="flex justify-end px-4 py-3 sm:px-5">
        <CopyButton
          copiedLabel={t("settings.diagnosticsCopied")}
          label={t("settings.copyDiagnostics")}
          showLabel
          size="xs"
          value={ragDiagnostics}
          variant="outline"
        />
      </div>
    </>
  );
}
