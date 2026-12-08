import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { SyncEngineState } from "@inkade/sync-engine";
import { Badge, Button, SettingRow, SettingsGroup, Skeleton } from "@inkade/ui";
import { CheckCircleIcon, DatabaseIcon, DownloadIcon, RefreshIcon, ShieldCheckIcon, SsdIcon } from "@inkade/ui/icons";
import type React from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import {
  formatSyncPhaseLabel,
  runSyncCallback,
  type BrowserStorageHealthSnapshot,
  type OfflineSyncControlProps,
} from "../../../features/sync/index.ts";
import { BucketMeter, type BucketMeterSegment } from "../BucketMeter.tsx";

function SyncEngineMetricsGrid({
  engineState,
  epochSeqSummary,
}: {
  readonly engineState: SyncEngineState;
  readonly epochSeqSummary: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-background/60 p-3 text-xs sm:grid-cols-4">
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.settingsPhaseLabel")}</div>
        <div className="truncate font-medium text-foreground" data-testid="sync-engine-phase">
          {formatSyncPhaseLabel(engineState.phase, t)}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.settingsNamespaceLabel")}</div>
        <div className="truncate font-mono text-foreground" data-testid="sync-engine-namespace">
          {engineState.namespace}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.settingsEpochSeqLabel")}</div>
        <div className="truncate font-mono text-foreground" data-testid="sync-engine-seq">
          {epochSeqSummary}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.metricLastSync")}</div>
        <div className="truncate text-foreground">
          {engineState.lastSyncAt ? formatTimestamp(engineState.lastSyncAt, { variant: "short" }) : t("sync.neverSynced")}
        </div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.metricPendingOutbox")}</div>
        <div className="font-medium tabular-nums text-foreground">{engineState.pendingCount}</div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.metricConflicts")}</div>
        <div className="font-medium tabular-nums text-foreground">{engineState.conflictCount}</div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.metricDeadLetters")}</div>
        <div className="font-medium tabular-nums text-foreground">{engineState.deadLetterCount}</div>
      </div>
      <div className="min-w-0">
        <div className="text-[11px] text-muted-foreground">{t("sync.metricPendingBlobs")}</div>
        <div className="font-medium tabular-nums text-foreground">{engineState.pendingBlobCount}</div>
      </div>
    </div>
  );
}

function SyncStorageQuotaRows({
  snapshot,
  snapshotPending,
  highlightedSettingId,
  persistPending,
  onRequestPersist,
  usagePercent,
  bucketMeterCapacity,
  syncBucketSegments,
}: {
  readonly snapshot: BrowserStorageHealthSnapshot;
  readonly snapshotPending: boolean;
  readonly highlightedSettingId: string | null;
  readonly persistPending: boolean;
  readonly onRequestPersist: () => void;
  readonly usagePercent: number;
  readonly bucketMeterCapacity: number;
  readonly syncBucketSegments: readonly BucketMeterSegment[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  let persistedBadge = <Badge size="sm" variant="outline">{t("sync.settingsPersistedUnsupported")}</Badge>;
  if (snapshot.persisted === true) persistedBadge = <Badge size="sm" variant="success">{t("sync.settingsPersistedGranted")}</Badge>;
  else if (snapshot.persisted === false) persistedBadge = <Badge size="sm" variant="warning">{t("sync.settingsPersistedBestEffort")}</Badge>;

  return (
    <>
      <SettingRow badge={persistedBadge} description={t("sync.settingsPersistedDesc")} title={t("sync.settingsPersistedTitle")}>
        {snapshot.persisted !== true && typeof navigator !== "undefined" && typeof navigator.storage?.persist === "function" ? (
          <Button disabled={persistPending} loading={persistPending} onClick={onRequestPersist} size="sm" variant="outline">
            <DatabaseIcon className="size-3.5" />
            <span>{t("sync.settingsRequestPersist")}</span>
          </Button>
        ) : null}
      </SettingRow>

      <SettingRow
        description={t("settings.syncQuotaDesc")}
        highlighted={highlightedSettingId === "sync-quota"}
        layout="vertical"
        settingId="sync-quota"
        title={t("settings.syncQuotaTitle")}
      >
        {snapshotPending ? (
          <div aria-busy="true" className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <Skeleton className="h-4 w-44" />
              <Skeleton className="h-4 w-24" />
            </div>
            <Skeleton className="h-2 w-full rounded-full" />
          </div>
        ) : !snapshot.supported ? (
          <p className="text-xs text-muted-foreground">{t("settings.syncQuotaUnavailable")}</p>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <SsdIcon className="size-3.5 text-muted-foreground" />
                <span>
                  {t("settings.syncQuotaSummary", { used: formatBytes(snapshot.usage), quota: formatBytes(snapshot.quota), percent: usagePercent })}
                </span>
              </span>
            </div>
            <BucketMeter ariaLabel={t("settings.bucketMeterAria")} capacity={bucketMeterCapacity} formatValue={(bytes) => formatBytes(bytes)} highWatermarkRatio={0.85} scaleMode="auto" segments={syncBucketSegments} />
          </div>
        )}
      </SettingRow>
    </>
  );
}

export function SyncEngineStatusCard({
  syncProps,
  engineState,
  showVerifyDone,
  verifyPending,
  onVerify,
  snapshot,
  snapshotPending,
  highlightedSettingId,
  persistPending,
  onRequestPersist,
  usagePercent,
  bucketMeterCapacity,
  syncBucketSegments,
}: {
  readonly syncProps: OfflineSyncControlProps | undefined;
  readonly engineState: SyncEngineState;
  readonly showVerifyDone: boolean;
  readonly verifyPending: boolean;
  readonly onVerify: () => void;
  readonly snapshot: BrowserStorageHealthSnapshot;
  readonly snapshotPending: boolean;
  readonly highlightedSettingId: string | null;
  readonly persistPending: boolean;
  readonly onRequestPersist: () => void;
  readonly usagePercent: number;
  readonly bucketMeterCapacity: number;
  readonly syncBucketSegments: readonly BucketMeterSegment[];
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const epochSeqSummary = t("sync.settingsEpochSeqValue", {
    epoch: engineState.syncEpoch ?? "—",
    seq: engineState.lastSeq,
  });

  return (
    <SettingsGroup title={t("sync.settingsEngineTitle")}>
      <SettingRow
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge size="sm" variant={engineState.online ? "success" : "warning"}>
              {engineState.online ? t("sync.connectionOnline") : t("sync.connectionOffline")}
            </Badge>
            <Badge size="sm" variant="outline">
              {engineState.isLeader ? t("sync.roleLeader") : t("sync.roleFollower")}
            </Badge>
          </div>
        }
        description={t("sync.settingsEngineDesc")}
        layout="vertical"
        title={t("sync.settingsEngineTitle")}
      >
        <SyncEngineMetricsGrid engineState={engineState} epochSeqSummary={epochSeqSummary} />
        <div className="flex flex-wrap items-center justify-end gap-2">
          {syncProps?.onSyncNow ? (
            <Button
              disabled={syncProps.syncing || !engineState.online || engineState.phase === "revoked" || engineState.phase === "paused_session_expired"}
              loading={syncProps.syncing}
              onClick={() => runSyncCallback(syncProps.onSyncNow, t("common.unknownError"))}
              size="sm" variant="default"
            >
              <RefreshIcon className="size-3.5" /><span>{t("sync.actionSyncNow")}</span>
            </Button>
          ) : null}
          <Button disabled={syncProps?.verifying || verifyPending} loading={syncProps?.verifying || verifyPending} onClick={onVerify} size="sm" variant="outline">
            <ShieldCheckIcon className="size-3.5" /><span>{t("sync.settingsVerifyRepairAction")}</span>
          </Button>
          {syncProps?.onExportEscapeZip ? (
            <Button disabled={syncProps.exportingEscape} loading={syncProps.exportingEscape} onClick={() => runSyncCallback(syncProps.onExportEscapeZip, t("common.unknownError"))} size="sm" variant="outline">
              <DownloadIcon className="size-3.5" /><span>{t("sync.actionExportEscapeZip")}</span>
            </Button>
          ) : null}
        </div>
        {showVerifyDone ? (
          <div className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success-text" role="status">
            <CheckCircleIcon className="size-4 shrink-0" />
            <span>{t("sync.settingsVerifySuccessToast")}</span>
          </div>
        ) : null}
      </SettingRow>
      <SyncStorageQuotaRows
        bucketMeterCapacity={bucketMeterCapacity} highlightedSettingId={highlightedSettingId}
        onRequestPersist={onRequestPersist} persistPending={persistPending} snapshot={snapshot}
        snapshotPending={snapshotPending} syncBucketSegments={syncBucketSegments} usagePercent={usagePercent}
      />
    </SettingsGroup>
  );
}
