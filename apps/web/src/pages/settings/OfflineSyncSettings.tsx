import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueries, useInkadeClient } from "@inkade/sdk/react";
import type {
  DeadLetterRecord,
  SyncDiagnosticEntry,
  SyncEngineState,
} from "@inkade/sync-engine";
import {
  Badge,
  Button,
  CopyButton,
  DangerZone,
  HoldConfirmButton,
  SettingRow,
  SettingsGroup,
  SettingsSectionHeader,
  Skeleton,
  toastManager,
} from "@inkade/ui";
import {
  AlertTriangleIcon,
  CheckCircleIcon,
  DatabaseIcon,
  DownloadIcon,
  RefreshIcon,
  RotateCcwIcon,
  ShieldCheckIcon,
  SsdIcon,
  TrashIcon,
} from "@inkade/ui/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { formatTimestamp } from "../../features/shell/dates.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { DesktopModeOnboarding } from "../../features/desktop/index.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import { getRecentClientErrors } from "../../lib/error-telemetry.ts";
import {
  applyRemoteDesktopConnection,
  readDesktopDataDirPreference,
  readDesktopModePreference,
} from "../../lib/desktop-runtime.ts";
import {
  type BrowserStorageHealthSnapshot,
  EMPTY_BROWSER_STORAGE_HEALTH,
  formatDiagnosticsPlainText,
  formatSyncPhaseLabel,
  type OfflineSyncControlProps,
  readBrowserStorageHealth,
  rebuildReplicaIndexedDbOnly,
  runSyncCallback,
  sliceLatestDiagnostics,
  useOfflineSyncControlProps,
} from "../../features/sync/index.ts";
import { BucketMeter, type BucketMeterSegment } from "./BucketMeter.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

const OFFLINE_SNAPSHOT_QUERY_KEY = ["settings", "offline-storage-snapshot"] as const;
const EMPTY_DEAD_LETTERS: readonly DeadLetterRecord[] = [];
const EMPTY_DIAGNOSTICS: readonly SyncDiagnosticEntry[] = [];

const STANDBY_SYNC_STATE: SyncEngineState = {
  phase: "idle",
  online: typeof navigator !== "undefined" ? navigator.onLine : true,
  isLeader: true,
  namespace: "—",
  clientId: "—",
  serverInstanceId: null,
  syncEpoch: null,
  lastSeq: 0,
  bootstrapComplete: false,
  pendingCount: 0,
  inFlightCount: 0,
  conflictCount: 0,
  deadLetterCount: 0,
  pendingBlobCount: 0,
  mergeReviewCount: 0,
  lastSyncAt: null,
  lastError: null,
  quotaDegradedLevel: 0,
};

export interface OfflineSyncSettingsProps {
  readonly syncProps?: OfflineSyncControlProps | undefined;
}

export function OfflineSyncSettings({
  syncProps: explicitSyncProps,
}: OfflineSyncSettingsProps = {}): React.ReactElement {
  const liveSyncProps = useOfflineSyncControlProps();
  const syncProps = explicitSyncProps ?? liveSyncProps;
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const [verifyDone, setVerifyDone] = useState(false);

  const snapshotQuery = useQuery<BrowserStorageHealthSnapshot>({
    queryKey: OFFLINE_SNAPSHOT_QUERY_KEY,
    queryFn: readBrowserStorageHealth,
    staleTime: 10_000,
  });
  const snapshot = snapshotQuery.data ?? EMPTY_BROWSER_STORAGE_HEALTH;

  const bucketsQuery = useQuery({
    ...inkadeQueries.storageBuckets(client),
    retry: false,
  });

  const persistMutation = useMutation({
    mutationFn: async (): Promise<boolean> => {
      if (typeof navigator === "undefined" || !navigator.storage?.persist) {
        return false;
      }
      const granted = await navigator.storage.persist();
      const next = await readBrowserStorageHealth();
      queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, next);
      return granted;
    },
    onSuccess: (granted) => {
      if (granted) {
        inkadeNotifier.success(t("sync.settingsPersistGrantedToast"));
      } else {
        toastManager.add({
          title: t("sync.settingsPersistDeniedToast"),
          type: "warning",
          timeout: 4500,
        });
      }
    },
    onError: (err) => {
      inkadeNotifier.error(t("sync.settingsPersistDeniedToast"), err);
    },
  });

  const verifyMutation = useMutation({
    mutationFn: async () => {
      if (!syncProps?.onVerifyAndRepair) {
        throw new Error(t("sync.settingsVerifyUnavailable"));
      }
      await syncProps.onVerifyAndRepair();
      const next = await readBrowserStorageHealth();
      queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, next);
      return next;
    },
    onSuccess: () => {
      setVerifyDone(true);
      inkadeNotifier.success(t("sync.settingsVerifySuccessToast"));
    },
    onError: (err) => {
      setVerifyDone(false);
      inkadeNotifier.error(t("sync.settingsVerifyFailedToast"), err);
    },
  });

  const rebuildReplicaMutation = useMutation({
    mutationFn: async () => {
      if (syncProps?.onRebuildReplicaOnly) {
        await syncProps.onRebuildReplicaOnly();
      } else {
        await rebuildReplicaIndexedDbOnly();
      }
      const next = await readBrowserStorageHealth();
      queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, next);
    },
    onSuccess: () => {
      setVerifyDone(false);
      inkadeNotifier.success(t("sync.replicaRebuildSuccessToast"));
    },
    onError: (err) => {
      inkadeNotifier.error(t("sync.replicaRebuildFailedToast"), err);
    },
  });

  const engineState = syncProps?.state ?? STANDBY_SYNC_STATE;
  const showVerifyDone =
    verifyDone &&
    engineState.online &&
    engineState.lastError === null &&
    engineState.phase !== "paused_session_expired" &&
    engineState.phase !== "revoked";
  const deadLetters = syncProps?.deadLetters ?? EMPTY_DEAD_LETTERS;
  const diagnostics = syncProps?.diagnostics ?? EMPTY_DIAGNOSTICS;
  const latestDiagnostics = useMemo(
    () => sliceLatestDiagnostics(diagnostics),
    [diagnostics],
  );
  const diagnosticsPlainText = useMemo(
    () => formatDiagnosticsPlainText(latestDiagnostics),
    [latestDiagnostics],
  );

  const usagePercent =
    snapshot.quota > 0
      ? Math.min(100, Math.max(0, Math.round((snapshot.usage / snapshot.quota) * 1000) / 10))
      : 0;

  const fallbackSyncSegments = useMemo<readonly BucketMeterSegment[]>(
    () =>
      snapshot.usage > 0
        ? [
            {
              id: "browser-sync",
              label: t("settings.syncQuotaTitle"),
              value: snapshot.usage,
              tone: "primary",
            },
          ]
        : [],
    [snapshot.usage, t],
  );
  const syncBucketSegments = useStorageBucketSegments(bucketsQuery.data, fallbackSyncSegments);
  const bucketMeterCapacity = bucketsQuery.data?.quotaLimitBytes ?? snapshot.quota;

  const syncDiagnosticsJson = useMemo(
    () =>
      JSON.stringify(
        {
          browserStorage: {
            supported: snapshot.supported,
            usageBytes: snapshot.usage,
            quotaBytes: snapshot.quota,
            persisted: snapshot.persisted,
            replicaDbCount: snapshot.replicaDbNames?.length ?? null,
            outboxDbCount: snapshot.outboxDbNames?.length ?? null,
          },
          syncState: engineState,
          deadLetters,
          diagnostics: latestDiagnostics,
          recentClientErrors: getRecentClientErrors(),
          workspaceBuckets: bucketsQuery.data ?? null,
        },
        null,
        2,
      ),
    [bucketsQuery.data, deadLetters, engineState, latestDiagnostics, snapshot],
  );

  const epochSeqSummary = t("sync.settingsEpochSeqValue", {
    epoch: engineState.syncEpoch ?? "—",
    seq: engineState.lastSeq,
  });

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("sync.settingsEngineDesc")}
        title={t("settings.sectionSyncLabel")}
      />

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
          <div className="grid grid-cols-2 gap-3 rounded-lg border border-border/70 bg-background/60 p-3 text-xs sm:grid-cols-4">
            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.settingsPhaseLabel")}
              </div>
              <div className="truncate font-medium text-foreground" data-testid="sync-engine-phase">
                {formatSyncPhaseLabel(engineState.phase, t)}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.settingsNamespaceLabel")}
              </div>
              <div className="truncate font-mono text-foreground" data-testid="sync-engine-namespace">
                {engineState.namespace}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.settingsEpochSeqLabel")}
              </div>
              <div className="truncate font-mono text-foreground" data-testid="sync-engine-seq">
                {epochSeqSummary}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.metricLastSync")}
              </div>
              <div className="truncate text-foreground">
                {engineState.lastSyncAt
                  ? formatTimestamp(engineState.lastSyncAt, { variant: "short" })
                  : t("sync.neverSynced")}
              </div>
            </div>

            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.metricPendingOutbox")}
              </div>
              <div className="font-medium tabular-nums text-foreground">
                {engineState.pendingCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.metricConflicts")}
              </div>
              <div className="font-medium tabular-nums text-foreground">
                {engineState.conflictCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.metricDeadLetters")}
              </div>
              <div className="font-medium tabular-nums text-foreground">
                {engineState.deadLetterCount}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-[11px] text-muted-foreground">
                {t("sync.metricPendingBlobs")}
              </div>
              <div className="font-medium tabular-nums text-foreground">
                {engineState.pendingBlobCount}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            {syncProps?.onSyncNow ? (
              <Button
                disabled={
                  syncProps.syncing ||
                  !engineState.online ||
                  engineState.phase === "revoked" ||
                  engineState.phase === "paused_session_expired"
                }
                loading={syncProps.syncing}
                onClick={() => runSyncCallback(syncProps.onSyncNow, t("common.unknownError"))}
                size="sm"
                variant="default"
              >
                <RefreshIcon className="size-3.5" />
                <span>{t("sync.actionSyncNow")}</span>
              </Button>
            ) : null}
            <Button
              disabled={syncProps?.verifying || verifyMutation.isPending}
              loading={syncProps?.verifying || verifyMutation.isPending}
              onClick={() => verifyMutation.mutate()}
              size="sm"
              variant="outline"
            >
              <ShieldCheckIcon className="size-3.5" />
              <span>{t("sync.settingsVerifyRepairAction")}</span>
            </Button>
            {syncProps?.onExportEscapeZip ? (
              <Button
                disabled={syncProps.exportingEscape}
                loading={syncProps.exportingEscape}
                onClick={() =>
                  runSyncCallback(syncProps.onExportEscapeZip, t("common.unknownError"))
                }
                size="sm"
                variant="outline"
              >
                <DownloadIcon className="size-3.5" />
                <span>{t("sync.actionExportEscapeZip")}</span>
              </Button>
            ) : null}
          </div>

          {showVerifyDone ? (
            <div
              className="flex items-center gap-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-xs text-success-text"
              role="status"
            >
              <CheckCircleIcon className="size-4 shrink-0" />
              <span>{t("sync.settingsVerifySuccessToast")}</span>
            </div>
          ) : null}
        </SettingRow>

        <SettingRow
          badge={
            snapshot.persisted === true ? (
              <Badge size="sm" variant="success">
                {t("sync.settingsPersistedGranted")}
              </Badge>
            ) : snapshot.persisted === false ? (
              <Badge size="sm" variant="warning">
                {t("sync.settingsPersistedBestEffort")}
              </Badge>
            ) : (
              <Badge size="sm" variant="outline">
                {t("sync.settingsPersistedUnsupported")}
              </Badge>
            )
          }
          description={t("sync.settingsPersistedDesc")}
          title={t("sync.settingsPersistedTitle")}
        >
          {snapshot.persisted !== true &&
          typeof navigator !== "undefined" &&
          typeof navigator.storage?.persist === "function" ? (
            <Button
              disabled={persistMutation.isPending}
              loading={persistMutation.isPending}
              onClick={() => persistMutation.mutate()}
              size="sm"
              variant="outline"
            >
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
          {snapshotQuery.isPending ? (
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
                    {t("settings.syncQuotaSummary", {
                      used: formatBytes(snapshot.usage),
                      quota: formatBytes(snapshot.quota),
                      percent: usagePercent,
                    })}
                  </span>
                </span>
              </div>
              <BucketMeter
                ariaLabel={t("settings.bucketMeterAria")}
                capacity={bucketMeterCapacity}
                formatValue={(bytes) => formatBytes(bytes)}
                highWatermarkRatio={0.85}
                scaleMode="auto"
                segments={syncBucketSegments}
              />
            </div>
          )}
        </SettingRow>
      </SettingsGroup>

      {deadLetters.length > 0 ? (
        <SettingsGroup
          description={t("sync.settingsDeadLettersDesc")}
          title={t("sync.settingsDeadLettersTitle", { count: deadLetters.length })}
        >
          {deadLetters.map((item) => {
            const itemBusy = syncProps?.busyDeadLetterId === item.mutationId;
            return (
              <SettingRow
                badge={
                  <Badge size="sm" variant="destructive">
                    {item.errorCode}
                  </Badge>
                }
                description={
                  <span className="flex flex-col gap-0.5">
                    <span className="break-words">{item.errorMessage}</span>
                    <span className="text-[11px] text-muted-foreground">
                      {formatTimestamp(item.failedAt, { variant: "short" })}
                    </span>
                  </span>
                }
                key={item.mutationId}
                title={
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                    <AlertTriangleIcon className="size-3.5 text-destructive-text" />
                    <span>{item.op.kind}</span>
                  </span>
                }
              >
                <div className="flex shrink-0 items-center gap-1.5">
                  {syncProps?.onRetryDeadLetter ? (
                    <Button
                      disabled={itemBusy}
                      loading={itemBusy}
                      onClick={() =>
                        runSyncCallback(
                          () => syncProps.onRetryDeadLetter?.(item.mutationId),
                          t("common.unknownError"),
                        )
                      }
                      size="xs"
                      variant="outline"
                    >
                      <RotateCcwIcon className="size-3.5" />
                      <span>{t("sync.settingsDeadLetterRetry")}</span>
                    </Button>
                  ) : null}
                  {syncProps?.onDiscardDeadLetter ? (
                    <Button
                      disabled={itemBusy}
                      onClick={() =>
                        runSyncCallback(
                          () => syncProps.onDiscardDeadLetter?.(item.mutationId),
                          t("common.unknownError"),
                        )
                      }
                      size="xs"
                      variant="ghost"
                    >
                      <TrashIcon className="size-3.5" />
                      <span>{t("sync.settingsDeadLetterDiscard")}</span>
                    </Button>
                  ) : null}
                </div>
              </SettingRow>
            );
          })}
        </SettingsGroup>
      ) : null}

      <SettingsGroup title={t("sync.settingsDiagnosticsTitle")}>
        <SettingRow
          description={t("sync.settingsDiagnosticsDesc")}
          layout="vertical"
          title={
            <div className="flex w-full items-center justify-between gap-2">
              <span>{t("sync.settingsDiagnosticsTitle")}</span>
              <CopyButton
                copiedLabel={t("settings.diagnosticsCopied")}
                label={t("settings.syncCopyDiagnostics")}
                showLabel
                size="xs"
                value={syncDiagnosticsJson}
                variant="outline"
              />
            </div>
          }
        >
          {latestDiagnostics.length === 0 ? (
            <p className="text-xs text-muted-foreground">{t("sync.settingsDiagnosticsEmpty")}</p>
          ) : (
            <pre
              aria-label={t("sync.settingsDiagnosticsTitle")}
              className="max-h-64 overflow-y-auto overflow-x-auto rounded-lg border border-border/70 bg-background p-3 font-mono text-[11px] leading-relaxed text-foreground"
              data-testid="sync-diagnostics-log"
              tabIndex={0}
            >
              {diagnosticsPlainText}
            </pre>
          )}
        </SettingRow>
      </SettingsGroup>

      <DangerZone>
        <SettingRow
          description={t("sync.replicaRebuildDesc")}
          highlighted={highlightedSettingId === "sync-clear-cache"}
          settingId="sync-clear-cache"
          title={t("sync.replicaRebuildTitle")}
        >
          <HoldConfirmButton
            disabled={syncProps?.rebuildingReplica || rebuildReplicaMutation.isPending}
            holdingLabel={t("sync.replicaRebuildHolding")}
            onConfirm={() => rebuildReplicaMutation.mutate()}
            size="sm"
          >
            {t("sync.replicaRebuildHold")}
          </HoldConfirmButton>
        </SettingRow>
      </DangerZone>

      <DesktopModeOnboarding
        initialDataDir={readDesktopDataDirPreference() ?? ""}
        initialMode={readDesktopModePreference() ?? "local"}
        initialRemoteUrl={
          /^https?:\/\//i.test(getEffectiveServerBaseUrl()) ? getEffectiveServerBaseUrl() : ""
        }
        onConnectedRemote={async (remoteUrl) => {
          applyRemoteDesktopConnection(remoteUrl);
          await queryClient.invalidateQueries();
        }}
        onLocalStarted={async () => {
          await queryClient.invalidateQueries();
        }}
      />
    </div>
  );
}
