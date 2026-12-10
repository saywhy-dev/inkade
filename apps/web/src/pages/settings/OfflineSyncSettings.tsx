import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeMutation, useInkadeStorageBuckets } from "@inkade/sdk/react";
import type { DeadLetterRecord, SyncDiagnosticEntry, SyncEngineState } from "@inkade/sync-engine";
import {
  Button,
  ConfirmActionDialog,
  DangerZone,
  SettingRow,
  SettingsSectionHeader,
  toastManager,
} from "@inkade/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useMemo, useState } from "react";
import { DesktopModeOnboarding } from "../../features/desktop/index.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  EMPTY_BROWSER_STORAGE_HEALTH,
  formatDiagnosticsPlainText,
  readBrowserStorageHealth,
  rebuildReplicaIndexedDbOnly,
  sliceLatestDiagnostics,
  useOfflineSyncControlProps,
  type BrowserStorageHealthSnapshot,
  type OfflineSyncControlProps,
} from "../../features/sync/index.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import {
  applyRemoteDesktopConnection,
  readDesktopDataDirPreference,
  readDesktopModePreference,
} from "../../lib/desktop-runtime.ts";
import { getRecentClientErrors } from "../../lib/error-telemetry.ts";
import type { BucketMeterSegment } from "./BucketMeter.tsx";
import { SyncDiagnosticsCard, SyncDeadLettersCard } from "./offline-sync/SyncDiagnosticsAndDeadLetters.tsx";
import { SyncEngineStatusCard } from "./offline-sync/SyncEngineStatusCard.tsx";
import { useHighlightedSettingId } from "./settings-search-context.tsx";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

const OFFLINE_SNAPSHOT_QUERY_KEY = ["settings", "offline-storage-snapshot"] as const;
const EMPTY_DEAD_LETTERS: readonly DeadLetterRecord[] = [];
const EMPTY_DIAGNOSTICS: readonly SyncDiagnosticEntry[] = [];

const STANDBY_SYNC_STATE: SyncEngineState = {
  phase: "idle", online: typeof navigator !== "undefined" ? navigator.onLine : true, isLeader: true,
  namespace: "—", clientId: "—", serverInstanceId: null, syncEpoch: null, lastSeq: 0,
  bootstrapComplete: false, pendingCount: 0, inFlightCount: 0, conflictCount: 0,
  deadLetterCount: 0, pendingBlobCount: 0, mergeReviewCount: 0, lastSyncAt: null,
  lastError: null, quotaDegradedLevel: 0,
};

export interface OfflineSyncSettingsProps {
  readonly syncProps?: OfflineSyncControlProps | undefined;
  /** Rendered inside a merged settings page that already owns the single page header. */
  readonly embedded?: boolean | undefined;
}

function useOfflineSyncActions(
  syncProps: OfflineSyncControlProps | undefined,
  setVerifyDone: (done: boolean) => void,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();

  const persistMutation = useInkadeMutation(
    {
      mutationFn: async (): Promise<boolean> => {
        if (typeof navigator === "undefined" || !navigator.storage?.persist) return false;
        const granted = await navigator.storage.persist();
        queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, await readBrowserStorageHealth());
        return granted;
      },
    },
    {
      onSuccess: (granted) => {
        if (granted) inkadeNotifier.success(t("sync.settingsPersistGrantedToast"));
        else toastManager.add({ title: t("sync.settingsPersistDeniedToast"), type: "warning", timeout: 4500 });
      },
      onError: (err) => inkadeNotifier.error(t("sync.settingsPersistDeniedToast"), err),
    },
  );

  const verifyMutation = useInkadeMutation(
    {
      mutationFn: async () => {
        if (!syncProps?.onVerifyAndRepair) throw new Error(t("sync.settingsVerifyUnavailable"));
        await syncProps.onVerifyAndRepair();
        const next = await readBrowserStorageHealth();
        queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, next);
        return next;
      },
    },
    {
      onSuccess: () => { setVerifyDone(true); inkadeNotifier.success(t("sync.settingsVerifySuccessToast")); },
      onError: (err) => { setVerifyDone(false); inkadeNotifier.error(t("sync.settingsVerifyFailedToast"), err); },
    },
  );

  const rebuildReplicaMutation = useInkadeMutation(
    {
      mutationFn: async () => {
        if (syncProps?.onRebuildReplicaOnly) await syncProps.onRebuildReplicaOnly();
        else await rebuildReplicaIndexedDbOnly();
        queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, await readBrowserStorageHealth());
      },
    },
    {
      onSuccess: () => { setVerifyDone(false); inkadeNotifier.success(t("sync.replicaRebuildSuccessToast")); },
      onError: (err) => inkadeNotifier.error(t("sync.replicaRebuildFailedToast"), err),
    },
  );

  return { persistMutation, verifyMutation, rebuildReplicaMutation };
}

export function OfflineSyncSettings({
  syncProps: explicitSyncProps,
  embedded = false,
}: OfflineSyncSettingsProps = {}): React.ReactElement {
  const liveSyncProps = useOfflineSyncControlProps();
  const syncProps = explicitSyncProps ?? liveSyncProps;
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const queryClient = useQueryClient();
  const [verifyDone, setVerifyDone] = useState(false);
  const [confirmRebuildOpen, setConfirmRebuildOpen] = useState(false);

  const snapshotQuery = useQuery<BrowserStorageHealthSnapshot>({
    queryKey: OFFLINE_SNAPSHOT_QUERY_KEY,
    queryFn: readBrowserStorageHealth,
    staleTime: 10_000,
  });
  const snapshot = snapshotQuery.data ?? EMPTY_BROWSER_STORAGE_HEALTH;
  const bucketsQuery = useInkadeStorageBuckets();
  const { persistMutation, verifyMutation, rebuildReplicaMutation } = useOfflineSyncActions(syncProps, setVerifyDone);

  const engineState = syncProps?.state ?? STANDBY_SYNC_STATE;
  const showVerifyDone =
    verifyDone && engineState.online && engineState.lastError === null &&
    engineState.phase !== "paused_session_expired" && engineState.phase !== "revoked";
  const deadLetters = syncProps?.deadLetters ?? EMPTY_DEAD_LETTERS;
  const latestDiagnostics = useMemo(() => sliceLatestDiagnostics(syncProps?.diagnostics ?? EMPTY_DIAGNOSTICS), [syncProps?.diagnostics]);
  const diagnosticsPlainText = useMemo(() => formatDiagnosticsPlainText(latestDiagnostics), [latestDiagnostics]);
  const usagePercent = snapshot.quota > 0 ? Math.min(100, Math.max(0, Math.round((snapshot.usage / snapshot.quota) * 1000) / 10)) : 0;

  const fallbackSyncSegments = useMemo<readonly BucketMeterSegment[]>(
    () => (snapshot.usage > 0 ? [{ id: "browser-sync", label: t("settings.syncQuotaTitle"), value: snapshot.usage, tone: "primary" }] : []),
    [snapshot.usage, t],
  );
  const syncBucketSegments = useStorageBucketSegments(bucketsQuery.data, fallbackSyncSegments);
  const bucketMeterCapacity = bucketsQuery.data?.quotaLimitBytes ?? snapshot.quota;

  const syncDiagnosticsJson = useMemo(
    () => JSON.stringify({
      browserStorage: {
        supported: snapshot.supported, usageBytes: snapshot.usage, quotaBytes: snapshot.quota,
        persisted: snapshot.persisted, replicaDbCount: snapshot.replicaDbNames?.length ?? null,
        outboxDbCount: snapshot.outboxDbNames?.length ?? null,
      },
      syncState: engineState, deadLetters, diagnostics: latestDiagnostics,
      recentClientErrors: getRecentClientErrors(), workspaceBuckets: bucketsQuery.data ?? null,
    }, null, 2),
    [bucketsQuery.data, deadLetters, engineState, latestDiagnostics, snapshot],
  );

  return (
    <div className="flex flex-col gap-6">
      {embedded ? null : (
        <SettingsSectionHeader description={t("sync.settingsEngineDesc")} title={t("settings.sectionSyncLabel")} />
      )}
      <SyncEngineStatusCard
        bucketMeterCapacity={bucketMeterCapacity} engineState={engineState} highlightedSettingId={highlightedSettingId}
        onRequestPersist={() => persistMutation.mutate(undefined)} onVerify={() => verifyMutation.mutate(undefined)}
        persistPending={persistMutation.isPending} showVerifyDone={showVerifyDone} snapshot={snapshot}
        snapshotPending={snapshotQuery.isPending} syncBucketSegments={syncBucketSegments} syncProps={syncProps}
        usagePercent={usagePercent} verifyPending={verifyMutation.isPending}
      />
      <SyncDeadLettersCard deadLetters={deadLetters} syncProps={syncProps} />
      <SyncDiagnosticsCard diagnosticsPlainText={diagnosticsPlainText} latestDiagnostics={latestDiagnostics} syncDiagnosticsJson={syncDiagnosticsJson} />
      <DangerZone>
        <SettingRow description={t("sync.replicaRebuildDesc")} highlighted={highlightedSettingId === "sync-clear-cache"} settingId="sync-clear-cache" title={t("sync.replicaRebuildTitle")}>
          <Button
            disabled={syncProps?.rebuildingReplica || rebuildReplicaMutation.isPending}
            onClick={() => setConfirmRebuildOpen(true)}
            size="sm"
            variant="destructive-outline"
          >
            {t("settings.replicaRebuildAction")}
          </Button>
        </SettingRow>
      </DangerZone>
      <ConfirmActionDialog
        confirmLabel={t("settings.syncRebuildConfirmAction")}
        description={t("settings.syncRebuildConfirmDesc")}
        destructive
        onConfirm={() => {
          rebuildReplicaMutation.mutate(undefined, {
            onSettled: () => setConfirmRebuildOpen(false),
          });
        }}
        onOpenChange={setConfirmRebuildOpen}
        open={confirmRebuildOpen}
        pending={rebuildReplicaMutation.isPending}
        testId="sync-rebuild-confirm"
        title={t("settings.syncRebuildConfirmTitle")}
      />
      <DesktopModeOnboarding
        initialDataDir={readDesktopDataDirPreference() ?? ""}
        initialMode={readDesktopModePreference() ?? "local"}
        initialRemoteUrl={/^https?:\/\//i.test(getEffectiveServerBaseUrl()) ? getEffectiveServerBaseUrl() : ""}
        onConnectedRemote={async (remoteUrl) => { applyRemoteDesktopConnection(remoteUrl); await queryClient.invalidateQueries(); }}
        onLocalStarted={async () => { await queryClient.invalidateQueries(); }}
      />
    </div>
  );
}
