import { invalidateAllWorkspaceCaches } from "../../lib/query-invalidation.ts";
import { detectTauriRuntime } from "@inkade/desktop/bridge";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeMutation, useInkadeStorageBuckets } from "@inkade/client-runtime";
import type {
  BlockedMutationDetail,
  DeadLetterRecord,
  SyncDiagnosticEntry,
  SyncEngineState,
} from "@inkade/sync-engine";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  Button,
  Checkbox,
  ConfirmActionDialog,
  InlineCallout,
  redactTechnicalDetail,
  SettingsDisclosure,
  SettingsSectionHeader,
} from "@inkade/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { DesktopModeOnboarding } from "../../features/desktop/index.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import {
  EMPTY_BROWSER_STORAGE_HEALTH,
  formatDiagnosticsPlainText,
  readBrowserStorageHealth,
  rebuildReplicaZoneOnly,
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
import { SyncBlockedMutationsCard } from "./offline-sync/SyncBlockedMutationsCard.tsx";
import { SyncDeadLettersCard, SyncDiagnosticsCard } from "./offline-sync/SyncDiagnosticsAndDeadLetters.tsx";
import { SyncEngineStatusCard } from "./offline-sync/SyncEngineStatusCard.tsx";
import { useHighlightedSettingId, useSettingsDisclosureAutoExpand } from "./settings-search-context.tsx";
import { useStorageBucketSegments } from "./use-storage-bucket-segments.ts";

const OFFLINE_SNAPSHOT_QUERY_KEY = ["settings", "offline-storage-snapshot"] as const;
const EMPTY_DEAD_LETTERS: readonly DeadLetterRecord[] = [];
const EMPTY_BLOCKED_MUTATIONS: readonly BlockedMutationDetail[] = [];
const EMPTY_DIAGNOSTICS: readonly SyncDiagnosticEntry[] = [];

const STANDBY_SYNC_STATE: SyncEngineState = {
  phase: "idle", online: typeof navigator !== "undefined" ? navigator.onLine : true, isLeader: true,
  namespace: "—", clientId: "—", serverInstanceId: null, syncEpoch: null, lastSeq: 0,
  bootstrapComplete: false, pendingCount: 0, inFlightCount: 0, conflictCount: 0,
  deadLetterCount: 0, pendingBlobCount: 0, mergeReviewCount: 0, lastSyncAt: null,
  lastError: null, quotaDegradedLevel: 0, droppedLegacyMutationsCount: 0,
  protocolMismatchBlocked: false, blockedReason: null, protocolMismatch: null,
};

export interface OfflineSyncSectionsProps {
  readonly syncProps?: OfflineSyncControlProps | undefined;
  /** Optional group rendered between the primary sync group and technical diagnostics disclosure. */
  readonly afterPrimaryGroup?: React.ReactNode | undefined;
}

export interface OfflineSyncSettingsProps {
  readonly syncProps?: OfflineSyncControlProps | undefined;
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
        else inkadeNotifier.warning(t("sync.settingsPersistDeniedToast"));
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
        else await rebuildReplicaZoneOnly();
        queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, await readBrowserStorageHealth());
      },
    },
    {
      onSuccess: () => { setVerifyDone(false); inkadeNotifier.success(t("sync.replicaRebuildSuccessToast")); },
      onError: (err) => inkadeNotifier.error(t("sync.replicaRebuildFailedToast"), err),
    },
  );

  const protocolDiscardMutation = useInkadeMutation(
    {
      mutationFn: async () => {
        await syncProps?.onConfirmDiscardProtocolMismatchAndResetReplica?.();
        queryClient.setQueryData(OFFLINE_SNAPSHOT_QUERY_KEY, await readBrowserStorageHealth());
      },
    },
    {
      onSuccess: () => { setVerifyDone(false); inkadeNotifier.success(t("sync.replicaRebuildSuccessToast")); },
      onError: (err) => inkadeNotifier.error(t("sync.replicaRebuildFailedToast"), err),
    },
  );

  return { persistMutation, verifyMutation, rebuildReplicaMutation, protocolDiscardMutation };
}

function buildSyncDiagnosticsJson(params: {
  readonly snapshot: BrowserStorageHealthSnapshot;
  readonly engineState: SyncEngineState;
  readonly deadLetters: readonly DeadLetterRecord[];
  readonly latestDiagnostics: readonly SyncDiagnosticEntry[];
  readonly workspaceBuckets: unknown;
}): string {
  return JSON.stringify(
    {
      browserStorage: {
        supported: params.snapshot.supported,
        usageBytes: params.snapshot.usage,
        quotaBytes: params.snapshot.quota,
        persisted: params.snapshot.persisted,
        storageEngine: params.snapshot.storageEngine,
        sqliteVfsKind: params.snapshot.sqliteVfsKind,
        sqliteJournalMode: params.snapshot.sqliteJournalMode,
        replicaEntityCount: params.snapshot.replicaEntityCount,
        outboxMutationCount: params.snapshot.outboxMutationCount,
      },
      syncState: {
        ...params.engineState,
        lastError: params.engineState.lastError
          ? redactTechnicalDetail(params.engineState.lastError)
          : null,
        blockedReason: params.engineState.blockedReason
          ? redactTechnicalDetail(params.engineState.blockedReason)
          : null,
      },
      deadLetters: params.deadLetters.map((item) => ({
        ...item,
        errorMessage: item.errorMessage ? redactTechnicalDetail(item.errorMessage) : item.errorMessage,
      })),
      diagnostics: params.latestDiagnostics.map((entry) => ({
        ...entry,
        message: redactTechnicalDetail(entry.message),
      })),
      recentClientErrors: getRecentClientErrors(),
      workspaceBuckets: params.workspaceBuckets,
    },
    null,
    2,
  );
}

function OfflineTechDiagnosticsDisclosure({
  open,
  onOpenChange,
  diagnosticsPlainText,
  engineState,
  latestDiagnostics,
  syncDiagnosticsJson,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly diagnosticsPlainText: string;
  readonly engineState: SyncEngineState;
  readonly latestDiagnostics: readonly SyncDiagnosticEntry[];
  readonly syncDiagnosticsJson: string;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsDisclosure
      description={t("settings.techDiagnosticsDesc")}
      onOpenChange={onOpenChange}
      open={open}
      settingId="sync-diagnostics"
      title={t("settings.techDiagnosticsTitle")}
    >
      <SyncDiagnosticsCard
        diagnosticsPlainText={diagnosticsPlainText}
        engineState={engineState}
        latestDiagnostics={latestDiagnostics}
        syncDiagnosticsJson={syncDiagnosticsJson}
      />
    </SettingsDisclosure>
  );
}

const SYNC_DIAGNOSTICS_SETTING_IDS = ["sync-diagnostics"] as const;

/** Section stack for merged Sync & Mirror pages; owns no standalone page header. */
export function OfflineSyncSections({
  syncProps: explicitSyncProps,
  afterPrimaryGroup,
}: OfflineSyncSectionsProps = {}): React.ReactElement {
  const liveSyncProps = useOfflineSyncControlProps();
  const syncProps = explicitSyncProps ?? liveSyncProps;
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const queryClient = useQueryClient();
  const isTauriRuntime = useMemo(() => detectTauriRuntime() !== null, []);
  const [verifyDone, setVerifyDone] = useState(false);
  const [confirmRebuildOpen, setConfirmRebuildOpen] = useState(false);
  const [rebuildAcknowledged, setRebuildAcknowledged] = useState(false);
  const [confirmProtocolDiscardOpen, setConfirmProtocolDiscardOpen] = useState(false);
  const [techOpen, setTechOpen] = useState(highlightedSettingId === "sync-diagnostics");
  const [desktopOnboardingOpen, setDesktopOnboardingOpen] = useState(false);
  const expandTechDiagnostics = useCallback(() => setTechOpen(true), []);

  useSettingsDisclosureAutoExpand(SYNC_DIAGNOSTICS_SETTING_IDS, expandTechDiagnostics);

  const snapshotQuery = useQuery<BrowserStorageHealthSnapshot>({ queryKey: OFFLINE_SNAPSHOT_QUERY_KEY, queryFn: readBrowserStorageHealth, staleTime: 10_000 });
  const snapshot = snapshotQuery.data ?? EMPTY_BROWSER_STORAGE_HEALTH;
  const bucketsQuery = useInkadeStorageBuckets();
  const { persistMutation, verifyMutation, rebuildReplicaMutation, protocolDiscardMutation } =
    useOfflineSyncActions(syncProps, setVerifyDone);

  const engineState = syncProps?.state ?? STANDBY_SYNC_STATE;
  const deadLetters = syncProps?.deadLetters ?? EMPTY_DEAD_LETTERS;
  const blockedMutations = syncProps?.blockedMutations
    ? syncProps.blockedMutations
    : EMPTY_BLOCKED_MUTATIONS;
  const rebuildGuardCount =
    engineState.pendingCount +
    engineState.inFlightCount +
    engineState.pendingBlobCount +
    engineState.conflictCount +
    engineState.deadLetterCount +
    blockedMutations.length;
  const hasRebuildGuardRisk = rebuildGuardCount > 0;
  const showVerifyDone =
    verifyDone && engineState.online && engineState.lastError === null &&
    engineState.phase !== "paused_session_expired" && engineState.phase !== "revoked";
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
    () => buildSyncDiagnosticsJson({ snapshot, engineState, deadLetters, latestDiagnostics, workspaceBuckets: bucketsQuery.data ?? null }),
    [bucketsQuery.data, deadLetters, engineState, latestDiagnostics, snapshot],
  );

  return (
    <div className="flex flex-col gap-6">
      <SyncEngineStatusCard
        bucketMeterCapacity={bucketMeterCapacity}
        engineState={engineState}
        highlightedSettingId={highlightedSettingId}
        onRequestPersist={() => persistMutation.mutate(undefined)}
        onRequestProtocolDiscardAndReset={
          syncProps?.onConfirmDiscardProtocolMismatchAndResetReplica
            ? () => setConfirmProtocolDiscardOpen(true)
            : undefined
        }
        onRequestRebuild={() => {
          setRebuildAcknowledged(false);
          setConfirmRebuildOpen(true);
        }}
        onVerify={() => verifyMutation.mutate(undefined)}
        persistPending={persistMutation.isPending}
        rebuildDisabled={Boolean(syncProps?.rebuildingReplica) || rebuildReplicaMutation.isPending}
        showVerifyDone={showVerifyDone}
        snapshot={snapshot}
        snapshotPending={snapshotQuery.isPending}
        syncBucketSegments={syncBucketSegments}
        syncProps={syncProps}
        usagePercent={usagePercent}
        verifyPending={verifyMutation.isPending}
      />
      <SyncDeadLettersCard conflictCount={engineState.conflictCount} deadLetters={deadLetters} syncProps={syncProps} />
      <SyncBlockedMutationsCard blockedMutations={blockedMutations} syncProps={syncProps} />
      {afterPrimaryGroup}
      <OfflineTechDiagnosticsDisclosure
        diagnosticsPlainText={diagnosticsPlainText}
        engineState={engineState}
        latestDiagnostics={latestDiagnostics}
        onOpenChange={setTechOpen}
        open={techOpen}
        syncDiagnosticsJson={syncDiagnosticsJson}
      />
      {isTauriRuntime ? (
        <SettingsDisclosure
          description={t("settings.desktopOnboardingDisclosureDesc")}
          onOpenChange={setDesktopOnboardingOpen}
          open={desktopOnboardingOpen}
          settingId="desktop-mode-onboarding"
          title={t("settings.desktopOnboardingDisclosureTitle")}
        >
          <DesktopModeOnboarding
            bare
            initialDataDir={readDesktopDataDirPreference() ?? ""}
            initialMode={readDesktopModePreference() ?? "local"}
            initialRemoteUrl={
              /^https?:\/\//i.test(getEffectiveServerBaseUrl()) ? getEffectiveServerBaseUrl() : ""
            }
            onConnectedRemote={async (remoteUrl) => {
              applyRemoteDesktopConnection(remoteUrl);
              await invalidateAllWorkspaceCaches(queryClient);
            }}
            onLocalStarted={async () => {
              await invalidateAllWorkspaceCaches(queryClient);
            }}
          />
        </SettingsDisclosure>
      ) : null}
      <AlertDialog
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setRebuildAcknowledged(false);
          setConfirmRebuildOpen(nextOpen);
        }}
        open={confirmRebuildOpen}
      >
        <AlertDialogPopup data-testid="sync-rebuild-confirm">
          <AlertDialogHeader>
            <AlertDialogTitle>{t("settings.syncRebuildConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("settings.syncRebuildConfirmDesc")}</AlertDialogDescription>
          </AlertDialogHeader>
          {hasRebuildGuardRisk ? (
            <div className="flex flex-col gap-3">
              <InlineCallout role="alert" tone="warning">
                {t("settings.syncRebuildGuardWarning", {
                  pending: engineState.pendingCount,
                  blobs: engineState.pendingBlobCount,
                  conflicts: engineState.conflictCount,
                  deadLetters: engineState.deadLetterCount,
                })}
              </InlineCallout>
              <div className="flex flex-wrap items-center gap-2">
                {syncProps?.onSyncNow ? (
                  <Button
                    disabled={syncProps.syncing || !engineState.online}
                    onClick={() => {
                      void syncProps.onSyncNow?.();
                    }}
                    size="xs"
                    variant="outline"
                  >
                    {t("settings.syncRebuildGuardSyncFirst")}
                  </Button>
                ) : null}
                {syncProps?.onExportEscapeZip ? (
                  <Button
                    disabled={syncProps.exportingEscape}
                    onClick={() => {
                      void syncProps.onExportEscapeZip?.();
                    }}
                    size="xs"
                    variant="outline"
                  >
                    {t("settings.syncRebuildGuardExportFirst")}
                  </Button>
                ) : null}
              </div>
              <label className="flex items-start gap-2 rounded-md border border-border bg-muted/40 px-3 py-2 text-xs">
                <Checkbox
                  aria-label={t("settings.syncRebuildGuardAcknowledge")}
                  checked={rebuildAcknowledged}
                  data-testid="sync-rebuild-guard-ack"
                  onCheckedChange={(checked) => setRebuildAcknowledged(Boolean(checked))}
                />
                <span>{t("settings.syncRebuildGuardAcknowledge")}</span>
              </label>
            </div>
          ) : null}
          <AlertDialogFooter>
            <AlertDialogClose render={<Button disabled={rebuildReplicaMutation.isPending} variant="outline" />}>
              {t("common.cancel")}
            </AlertDialogClose>
            <Button
              disabled={rebuildReplicaMutation.isPending || (hasRebuildGuardRisk && !rebuildAcknowledged)}
              loading={rebuildReplicaMutation.isPending}
              onClick={() => {
                rebuildReplicaMutation.mutate(undefined, {
                  onSettled: () => {
                    setConfirmRebuildOpen(false);
                    setRebuildAcknowledged(false);
                  },
                });
              }}
              variant="destructive"
            >
              {t("settings.syncRebuildConfirmAction")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <ConfirmActionDialog
        confirmLabel={t("settings.syncProtocolDiscardConfirmAction")}
        description={t("settings.syncProtocolDiscardConfirmDesc")}
        destructive
        onConfirm={() => { protocolDiscardMutation.mutate(undefined, { onSettled: () => setConfirmProtocolDiscardOpen(false) }); }}
        onOpenChange={setConfirmProtocolDiscardOpen}
        open={confirmProtocolDiscardOpen}
        pending={protocolDiscardMutation.isPending}
        testId="sync-protocol-discard-confirm"
        title={t("settings.syncProtocolDiscardConfirmTitle")}
      />
    </div>
  );
}

export function OfflineSyncSettings({ syncProps }: OfflineSyncSettingsProps = {}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader description={t("sync.settingsEngineDesc")} title={t("settings.sectionSyncLabel")} />
      <OfflineSyncSections syncProps={syncProps} />
    </div>
  );
}
