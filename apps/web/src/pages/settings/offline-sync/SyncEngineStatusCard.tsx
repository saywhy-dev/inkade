import { formatBytes } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type { SyncEngineState } from "@inkade/sync-engine";
import {
  Badge,
  Button,
  CopyButton,
  Menu,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
  resolveUserFacingError,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  Skeleton,
  cn,
} from "@inkade/ui";
import {
  CheckCircleIcon,
  DatabaseIcon,
  DownloadIcon,
  MoreHorizontalIcon,
  RefreshIcon,
  ShieldCheckIcon,
  SsdIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useState } from "react";
import { formatTimestamp } from "../../../features/shell/dates.ts";
import {
  formatSyncPhaseLabel,
  ProtocolMismatchBanner,
  runSyncCallback,
  type BrowserStorageHealthSnapshot,
  type OfflineSyncControlProps,
} from "../../../features/sync/index.ts";
import type { WebSyncDegradedState } from "../../../lib/sync-runtime/types.ts";
import { BucketMeter, type BucketMeterSegment } from "../BucketMeter.tsx";
import {
  useSettingsDisclosureAutoExpand,
  useSettingsSearchRegistry,
} from "../settings-search-context.tsx";

function resolveSyncSummary(
  engineState: SyncEngineState,
  t: ReturnType<typeof useInkadeTranslation>["t"],
  degraded?: WebSyncDegradedState,
): {
  readonly dotClass: string;
  readonly summaryText: string;
  readonly detailText: string;
  readonly technicalDetail?: string | undefined;
} {
  const rawError = engineState.lastError ?? degraded?.errorMessage ?? null;
  const resolvedError = rawError ? resolveUserFacingError(rawError) : null;

  if (degraded?.degraded) {
    return {
      dotClass: "bg-warning",
      summaryText: t("sync.degradedDirectOnlineBadge"),
      detailText:
        resolvedError?.description ??
        (degraded.kind === "opfs_locked"
          ? t("connectivity.opfsLockedBanner")
          : t("connectivity.degradedStorageBanner")),
      technicalDetail: resolvedError?.technicalDetail,
    };
  }

  const queuedCount = engineState.pendingCount + engineState.inFlightCount;
  const isHealthy =
    engineState.online &&
    engineState.lastError === null &&
    !engineState.protocolMismatchBlocked &&
    queuedCount === 0 &&
    engineState.conflictCount === 0 &&
    engineState.deadLetterCount === 0 &&
    engineState.phase === "idle";

  const timeLabel = engineState.lastSyncAt
    ? formatTimestamp(engineState.lastSyncAt, { variant: "short" })
    : t("sync.neverSynced");

  if (isHealthy) {
    return {
      dotClass: "bg-success",
      summaryText: t("settings.syncHealthySummary", { time: timeLabel }),
      detailText: engineState.isLeader ? t("sync.roleLeader") : t("sync.roleFollower"),
    };
  }

  const hasError =
    engineState.lastError !== null ||
    Boolean(engineState.protocolMismatchBlocked) ||
    engineState.phase === "revoked" ||
    engineState.conflictCount > 0 ||
    engineState.deadLetterCount > 0;
  const dotClass = hasError ? "bg-destructive" : "bg-warning";

  const phaseText = formatSyncPhaseLabel(engineState.phase, t);
  const summaryText =
    queuedCount > 0
      ? `${phaseText} · ${t("settings.syncPendingSummary", { count: queuedCount })}`
      : `${phaseText} · ${timeLabel}`;

  const detailText =
    resolvedError?.description ??
    (engineState.isLeader ? t("sync.roleLeader") : t("sync.roleFollower"));

  return {
    dotClass,
    summaryText,
    detailText,
    technicalDetail: resolvedError?.technicalDetail,
  };
}

function resolveStorageEngineLabel(
  storageEngine: BrowserStorageHealthSnapshot["storageEngine"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  switch (storageEngine) {
    case "sqlite-opfs":
      return t("sync.settingsStorageEngineOpfs");
    case "sqlite-idb":
      return t("sync.settingsStorageEngineIdb");
    case "sqlite-memory":
    case "memory":
      return t("sync.settingsStorageEngineMemory");
    case "unavailable":
      return t("sync.settingsStorageEngineUnavailable");
  }
}

function SyncStorageQuotaRow({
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
  const registry = useSettingsSearchRegistry();

  let persistedBadge = <Badge size="sm" variant="outline">{t("sync.settingsPersistedUnsupported")}</Badge>;
  if (snapshot.persisted === true) persistedBadge = <Badge size="sm" variant="success">{t("sync.settingsPersistedGranted")}</Badge>;
  else if (snapshot.persisted === false) persistedBadge = <Badge size="sm" variant="warning">{t("sync.settingsPersistedBestEffort")}</Badge>;

  const canRequestPersist =
    snapshot.persisted !== true &&
    typeof navigator !== "undefined" &&
    typeof navigator.storage?.persist === "function";
  const engineLabel = resolveStorageEngineLabel(snapshot.storageEngine, t);

  return (
    <div ref={(el) => registry?.registerSettingAnchor("sync-quota", el)}>
      <SettingRow
        badge={persistedBadge}
        description={t("settings.syncQuotaDesc")}
        highlighted={highlightedSettingId === "sync-quota"}
        layout="vertical"
        settingId="sync-quota"
        title={
          <div className="flex w-full flex-wrap items-center justify-between gap-2">
            <span>{t("settings.syncQuotaTitle")}</span>
            {canRequestPersist ? (
              <Button
                disabled={persistPending}
                loading={persistPending}
                onClick={onRequestPersist}
                size="xs"
                variant="outline"
              >
                <DatabaseIcon className="size-3.5" />
                <span>{t("sync.settingsRequestPersist")}</span>
              </Button>
            ) : null}
          </div>
        }
      >
        <p className="text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{t("sync.settingsPersistedTitle")}</span>
          {" · "}
          {t("sync.settingsPersistedDesc")}
          {" · "}
          {t("sync.settingsStorageEngineSummary", { engine: engineLabel })}
        </p>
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
    </div>
  );
}

function resolveFiveStateSyncBadge(
  engineState: SyncEngineState,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): {
  readonly stateKey: "local_only" | "pending_upload" | "conflict" | "failed_retry" | "protocol_blocked" | "synced";
  readonly label: string;
  readonly variant: "outline" | "warning" | "destructive" | "success";
} {
  if (engineState.protocolMismatchBlocked) {
    return { stateKey: "protocol_blocked", label: t("settings.syncStateProtocolBlocked"), variant: "destructive" };
  }
  if (engineState.conflictCount > 0) {
    return { stateKey: "conflict", label: t("settings.syncStateConflict"), variant: "warning" };
  }
  if (engineState.deadLetterCount > 0 || engineState.lastError !== null) {
    return { stateKey: "failed_retry", label: t("settings.syncStateFailedRetry"), variant: "destructive" };
  }
  if (
    engineState.pendingCount > 0 ||
    engineState.inFlightCount > 0 ||
    engineState.pendingBlobCount > 0
  ) {
    return { stateKey: "pending_upload", label: t("settings.syncStatePendingUpload"), variant: "warning" };
  }
  if (!engineState.online || !engineState.bootstrapComplete) {
    return { stateKey: "local_only", label: t("settings.syncStateLocalOnly"), variant: "outline" };
  }
  return { stateKey: "synced", label: t("settings.syncStateSynced"), variant: "success" };
}

function SyncSummaryRow({
  syncProps,
  engineState,
  showVerifyDone,
  verifyPending,
  onVerify,
}: {
  readonly syncProps: OfflineSyncControlProps | undefined;
  readonly engineState: SyncEngineState;
  readonly showVerifyDone: boolean;
  readonly verifyPending: boolean;
  readonly onVerify: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const degraded = syncProps?.degraded;
  const isDegraded = Boolean(degraded?.degraded && degraded.kind);
  const fiveState = resolveFiveStateSyncBadge(engineState, t);
  const { dotClass, summaryText, detailText, technicalDetail } = resolveSyncSummary(engineState, t, degraded);
  const degradedHint =
    degraded?.degraded && degraded.kind
      ? degraded.kind === "opfs_locked"
        ? t("sync.opfsLockedRecoveryHint")
        : t("sync.storageInitFailedRecoveryHint")
      : null;
  const technicalNode = technicalDetail ? (
    <div className="px-4 pb-3 sm:px-5" data-testid="sync-engine-technical-details">
      <SettingsDisclosure
        className="bg-muted/20"
        defaultOpen={false}
        title={t("common.errorTechnicalDetails")}
      >
        <div className="flex flex-col gap-1.5 px-3 py-2 text-[11px] text-muted-foreground">
          <pre className="max-h-28 overflow-auto whitespace-pre-wrap break-words font-mono">{technicalDetail}</pre>
          <div className="flex justify-end">
            <CopyButton
              copiedLabel={t("errors.technicalDetailsCopied")}
              label={t("errors.copyTechnicalDetails")}
              showLabel
              size="xs"
              value={technicalDetail}
              variant="outline"
            />
          </div>
        </div>
      </SettingsDisclosure>
    </div>
  ) : null;
  return (
    <div className="flex flex-col">
      <SettingRow
        badge={
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge data-sync-five-state={fiveState.stateKey} size="sm" variant={fiveState.variant}>
              {fiveState.label}
            </Badge>
            {isDegraded ? (
              <Badge size="sm" variant="warning">
                {t("sync.degradedDirectOnlineBadge")}
              </Badge>
            ) : null}
            <Badge size="sm" variant={engineState.online ? "success" : "warning"}>
              {engineState.online ? t("sync.connectionOnline") : t("sync.connectionOffline")}
            </Badge>
          </div>
        }
        description={
          showVerifyDone ? (
            <span className="inline-flex items-center gap-1.5 text-success-text" role="status">
              <CheckCircleIcon className="size-3.5 shrink-0" />
              <span>{t("sync.settingsVerifySuccessToast")}</span>
            </span>
          ) : degradedHint ? (
            <span className="flex flex-col gap-1" data-testid="sync-settings-degraded-hint">
              <span>{detailText}</span>
              <span className="text-warning-text">{degradedHint}</span>
            </span>
          ) : (
            detailText
          )
        }
        title={
          <span className="inline-flex items-center gap-2">
            <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", dotClass)} />
            <span>{summaryText}</span>
          </span>
        }
      >
        <div className="flex items-center gap-1.5">
          {isDegraded && syncProps?.onRetryStart ? (
            <Button
              disabled={syncProps.syncing}
              loading={syncProps.syncing}
              onClick={() => runSyncCallback(syncProps.onRetryStart, t("common.unknownError"))}
              size="sm"
              variant="default"
            >
              <RefreshIcon className="size-3.5" />
              <span>{t("sync.actionRetryLocalStorage")}</span>
            </Button>
          ) : !isDegraded && syncProps?.onSyncNow ? (
            <Button
              disabled={
                syncProps.syncing ||
                !engineState.online ||
                Boolean(engineState.protocolMismatchBlocked) ||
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

          {syncProps?.onExportEscapeZip ? (
            <Menu>
              <MenuTrigger
                render={
                  <Button
                    aria-label={t("common.moreActions")}
                    size="icon-sm"
                    title={t("common.moreActions")}
                    variant="outline"
                  />
                }
              >
                <MoreHorizontalIcon />
              </MenuTrigger>
              <MenuPopup align="end">
                <MenuItem disabled={syncProps.verifying || verifyPending} onClick={onVerify}>
                  <ShieldCheckIcon />
                  <span>{t("sync.settingsVerifyRepairAction")}</span>
                </MenuItem>
                <MenuSeparator />
                <MenuItem
                  disabled={syncProps.exportingEscape}
                  onClick={() => runSyncCallback(syncProps.onExportEscapeZip, t("common.unknownError"))}
                >
                  <DownloadIcon />
                  <span>{t("sync.actionExportEscapeZip")}</span>
                </MenuItem>
              </MenuPopup>
            </Menu>
          ) : (
            <Button
              aria-label={t("sync.settingsVerifyRepairAction")}
              disabled={syncProps?.verifying || verifyPending}
              onClick={onVerify}
              size="icon-sm"
              title={t("sync.settingsVerifyRepairAction")}
              type="button"
              variant="outline"
            >
              <ShieldCheckIcon />
            </Button>
          )}
        </div>
      </SettingRow>
      {technicalNode}
    </div>
  );
}

export function SyncEngineStatusCard({
  syncProps,
  engineState,
  showVerifyDone,
  verifyPending,
  onVerify,
  onRequestRebuild,
  onRequestProtocolDiscardAndReset,
  rebuildDisabled,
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
  readonly onRequestRebuild: () => void;
  readonly onRequestProtocolDiscardAndReset?: (() => void) | undefined;
  readonly rebuildDisabled: boolean;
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
  const registry = useSettingsSearchRegistry();
  const advancedOpenByHighlight =
    highlightedSettingId === "sync-quota" || highlightedSettingId === "sync-clear-cache";
  const [advancedOpen, setAdvancedOpen] = useState(advancedOpenByHighlight);
  useSettingsDisclosureAutoExpand(["sync-quota", "sync-clear-cache"], () => setAdvancedOpen(true));
  useEffect(() => {
    if (advancedOpenByHighlight) {
      setAdvancedOpen(true);
    }
  }, [advancedOpenByHighlight]);

  return (
    <SettingsGroup title={t("sync.settingsEngineTitle")}>
      <ProtocolMismatchBanner
        blocked={Boolean(engineState.protocolMismatchBlocked)}
        blockedReason={engineState.blockedReason}
        busy={syncProps?.syncing || syncProps?.exportingEscape}
        onConfirmDiscardAndReset={onRequestProtocolDiscardAndReset}
        onExportEscapeZip={syncProps?.onExportAllEscapeBundles ?? syncProps?.onExportEscapeZip}
        onRecheck={syncProps?.onRecheckProtocolCompatibility}
      />

      <SyncSummaryRow
        engineState={engineState}
        onVerify={onVerify}
        showVerifyDone={showVerifyDone}
        syncProps={syncProps}
        verifyPending={verifyPending}
      />

      <div className="p-3 sm:p-4" data-testid="sync-advanced-maintenance">
        <SettingsDisclosure
          description={t("settings.syncAdvancedMaintenanceDesc")}
          onOpenChange={setAdvancedOpen}
          open={advancedOpen}
          title={t("settings.syncAdvancedMaintenanceTitle")}
        >
          <SyncStorageQuotaRow
            bucketMeterCapacity={bucketMeterCapacity}
            highlightedSettingId={highlightedSettingId}
            onRequestPersist={onRequestPersist}
            persistPending={persistPending}
            snapshot={snapshot}
            snapshotPending={snapshotPending}
            syncBucketSegments={syncBucketSegments}
            usagePercent={usagePercent}
          />

          <div ref={(el) => registry?.registerSettingAnchor("sync-clear-cache", el)}>
            <SettingRow
              description={t("sync.replicaRebuildDesc")}
              highlighted={highlightedSettingId === "sync-clear-cache"}
              settingId="sync-clear-cache"
              title={t("sync.replicaRebuildTitle")}
            >
              <Button
                disabled={rebuildDisabled}
                onClick={onRequestRebuild}
                size="sm"
                variant="outline"
              >
                {t("settings.replicaRebuildAction")}
              </Button>
            </SettingRow>
          </div>
        </SettingsDisclosure>
      </div>
    </SettingsGroup>
  );
}
