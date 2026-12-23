import { formatRelativeTime } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useOptionalSyncEngine,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncEngineState,
  useSyncProtocolMismatch,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { DownloadMinimalisticIcon } from "@solar-icons/react-native/linear/download-minimalistic";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import {
  flushOfflineQueueNow,
  getActiveMobileSyncStores,
  mobileQueryClient,
} from "../../api/client.ts";
import { exportMobileProtocolMismatchEscapeArchive } from "../../api/mobile-session-adapter.ts";
import { useDeadLetterController } from "../../api/useDeadLetterController.ts";
import { BlockedMutationsSection } from "../../components/BlockedMutationsSection.tsx";
import {
  DeadLetterDiscardPreviewSheet,
  DeadLetterQueueSection,
} from "../../components/DeadLetterQueueSection.tsx";
import { HoldConfirmButton } from "../../components/HoldConfirmButton.tsx";
import {
  ConfirmActionSheet,
  MobileButton,
  MobileCard,
  MobileRow,
  MobileSectionHeader,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { exportAndPersistLocalVaultZip } from "./local-vault-export-helper.ts";
import { resolveSyncPhaseLabelKey } from "./settings-helpers.ts";
import { SettingsTelemetryList, type SettingsTelemetryItem } from "./SettingsTelemetryList.tsx";

function formatMobileProtocolBlockedReason(
  reason: string | null | undefined,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  switch (reason) {
    case "legacy_outbox_mutations":
      return t("sync.protocolReasonLegacyOutbox");
    case "legacy_pending_blobs":
      return t("sync.protocolReasonLegacyBlobs");
    case "legacy_uncommitted_drafts":
      return t("sync.protocolReasonLegacyDrafts");
    case "protocol_version_mismatch":
      return t("sync.protocolReasonVersionMismatch");
    case "workspace_schema_regression":
      return t("sync.protocolMismatchWorkspaceSchemaDesc");
    default:
      return t("mobile.settings.protocolBlockedUnknownReason");
  }
}

type ProtocolActionState =
  | { readonly kind: "idle" }
  | { readonly kind: "rechecking" }
  | { readonly kind: "exporting" }
  | { readonly kind: "confirming_discard"; readonly errorMessage: string | null }
  | { readonly kind: "discarding" }
  | { readonly kind: "clearing_cache" };

function resolveSyncHeadline(input: {
  readonly isLocalVaultMode: boolean;
  readonly protocolMismatchBlocked: boolean;
  readonly conflictCount: number;
  readonly deadLetterCount: number;
  readonly blockedMutationCount: number;
  readonly isOnline: boolean;
  readonly effectivePending: number;
  readonly phase: string | undefined;
  readonly unsyncedTotal: number;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly theme: ReturnType<typeof useMobileTheme>["theme"];
}): { readonly title: string; readonly desc: string; readonly color: string } {
  const { t, theme } = input;
  if (input.isLocalVaultMode) {
    return {
      title: t("mobile.settings.syncStateLocalOnlyTitle"),
      desc: t("mobile.settings.syncStateLocalOnlyDesc"),
      color: theme.colors.mutedForeground,
    };
  }
  if (input.protocolMismatchBlocked) {
    return {
      title: t("mobile.settings.syncStateProtocolBlockedTitle"),
      desc: t("mobile.settings.syncStateProtocolBlockedDesc"),
      color: theme.colors.destructive,
    };
  }
  if (input.conflictCount > 0) {
    return {
      title: t("mobile.settings.syncStateConflictsTitle"),
      desc: t("mobile.settings.syncStateConflictsDesc", { count: input.conflictCount }),
      color: theme.colors.warning,
    };
  }
  if (input.deadLetterCount > 0 || input.blockedMutationCount > 0 || (!input.isOnline && input.effectivePending > 0)) {
    return {
      title: t("mobile.settings.syncStateNeedsRetryTitle"),
      desc: t("mobile.settings.syncStateNeedsRetryDesc", { count: input.unsyncedTotal }),
      color: theme.colors.destructive,
    };
  }
  if (input.phase === "syncing") {
    return {
      title: t("mobile.settings.syncStateSyncingTitle"),
      desc: t("mobile.settings.syncStateSyncingDesc"),
      color: theme.colors.actionTint,
    };
  }
  return {
    title: t("mobile.settings.syncStateHealthyTitle"),
    desc: t("mobile.settings.syncStateHealthyDesc"),
    color: theme.colors.success,
  };
}

function buildSyncTelemetryItems(input: {
  readonly isOnline: boolean;
  readonly syncPhaseLabel: string;
  readonly lastSyncLabel: string;
  readonly effectivePending: number;
  readonly deadLetterCount: number;
  readonly protocolMismatchBlocked: boolean;
  readonly blockedReason: string | null | undefined;
  readonly inactiveNamespaceDiagnostics: readonly {
    readonly namespace: string;
    readonly blockedReasons: readonly string[];
  }[];
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly theme: ReturnType<typeof useMobileTheme>["theme"];
}): readonly SettingsTelemetryItem[] {
  const { t, theme } = input;
  const items: SettingsTelemetryItem[] = [
    {
      label: t("mobile.settings.networkStatusLabel"),
      value: input.isOnline ? t("mobile.settings.networkOnline") : t("mobile.settings.networkOffline"),
      valueColor: input.isOnline ? theme.colors.success : theme.colors.warning,
      statusDotColor: input.isOnline ? theme.colors.success : theme.colors.warning,
    },
    { label: t("sync.settingsPhaseLabel"), value: input.syncPhaseLabel },
    { label: t("sync.metricLastSync"), value: input.lastSyncLabel },
    {
      label: t("mobile.settings.pendingMutationsLabel"),
      value: t("mobile.settings.pendingCount", { count: input.effectivePending }),
    },
    {
      label: t("mobile.offline.deadLetterSectionLabel"),
      value: t("mobile.offline.deadLetterCount", { count: input.deadLetterCount }),
      valueColor: input.deadLetterCount > 0 ? theme.colors.destructive : theme.colors.foreground,
    },
  ];
  if (input.protocolMismatchBlocked) {
    items.push({
      testID: "mobile-protocol-mismatch-row",
      label: t("sync.statusError"),
      value: formatMobileProtocolBlockedReason(input.blockedReason, t),
      valueColor: theme.colors.destructive,
    });
  } else if (input.inactiveNamespaceDiagnostics.length > 0) {
    const first = input.inactiveNamespaceDiagnostics[0];
    if (first) {
      items.push({
        testID: "mobile-inactive-namespace-diagnostics-row",
        label: t("sync.protocolMismatchTitle"),
        value: `${first.namespace} · ${formatMobileProtocolBlockedReason(first.blockedReasons[0], t)}`,
        valueColor: theme.colors.warning,
      });
    }
  }
  return items;
}

/**
 * Stack sub-screen content for Sync Health telemetry, dead letters,
 * conflict escalation row, protocol mismatch recovery, and local cache purge.
 */
export function SyncHealthContent(): React.ReactElement {
  const router = useRouter();
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const isLocalVaultMode = useIsLocalVaultMode();
  const localVaultSession = useOptionalLocalVaultSession();
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const [exportingRegularBackup, setExportingRegularBackup] = useState(false);

  const syncCtx = useOptionalSyncEngine();
  const queryClient = useQueryClient();
  const syncState = useSyncEngineState();
  const mismatch = useSyncProtocolMismatch();
  const { conflicts } = useSyncConflicts();
  const { deadLetters } = useSyncDeadLetters();
  const blockedMutationCount = syncState?.blockedCount ?? 0;
  const engineRefreshKey = `${syncState?.phase ?? "idle"}:${syncState?.conflictCount ?? 0}:${syncState?.pendingCount ?? pendingMutationCount}:${syncState?.lastSyncAt ?? ""}`;
  const deadLetterController = useDeadLetterController(
    pendingMutationCount,
    deadLetterMutationCount,
    blockedMutationCount,
    engineRefreshKey,
  );
  const [actionState, setActionState] = useState<ProtocolActionState>({ kind: "idle" });
  const confirmDiscardOpen =
    actionState.kind === "confirming_discard" || actionState.kind === "discarding";
  const recheckingProtocol = actionState.kind === "rechecking";
  const discardingProtocol = actionState.kind === "discarding";
  const exportingProtocol = actionState.kind === "exporting";
  const clearingCache = actionState.kind === "clearing_cache";
  const discardError =
    actionState.kind === "confirming_discard" ? actionState.errorMessage : null;
  const isBusy = actionState.kind !== "idle";

  const effectivePending = syncState?.pendingCount ?? pendingMutationCount;
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const deadLetterCount = Math.max(
    deadLetters.length,
    deadLetterController.items.length,
    deadLetterMutationCount,
    syncState?.deadLetterCount ?? 0,
  );
  const protocolMismatchBlocked = mismatch.protocolMismatchBlocked;
  const inactiveNamespaceDiagnostics = syncState?.inactiveNamespaceDiagnostics ?? [];
  const syncPhaseLabel = t(resolveSyncPhaseLabelKey(syncState?.phase));
  const lastSyncLabel = syncState?.lastSyncAt
    ? formatRelativeTime(syncState.lastSyncAt, { locale })
    : t("sync.neverSynced");

  const handleConfirmDiscardAndReset = useCallback((): void => {
    if (actionState.kind !== "idle") return;
    setActionState({ kind: "confirming_discard", errorMessage: null });
  }, [actionState.kind]);

  const handleRecheckProtocol = useCallback(async (): Promise<void> => {
    if (actionState.kind !== "idle") return;
    setActionState({ kind: "rechecking" });
    try {
      const report = await mismatch.recheckProtocolCompatibility();
      if (report && !report.blocked) {
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("mobile.settings.protocolCompatible"), tone: "success" });
      } else if (report?.blocked) {
        void triggerOutcomeHaptic(hapticsEnabled, "warning");
        showToast({ message: t("mobile.offline.protocolBlockedNotice"), tone: "warning" });
      }
    } catch (err) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(err, t), tone: "error" });
    } finally {
      setActionState((prev) => (prev.kind === "rechecking" ? { kind: "idle" } : prev));
    }
  }, [actionState.kind, hapticsEnabled, mismatch, showToast, t]);

  const handleExportProtocolMismatch = useCallback(async (): Promise<void> => {
    if (actionState.kind !== "idle") return;
    setActionState({ kind: "exporting" });
    try {
      const bundles = await mismatch.exportAllNamespaceEscapeBundles();
      await exportMobileProtocolMismatchEscapeArchive({ bundles });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("settings.exportZipSuccess"), tone: "success" });
    } catch (err) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(err, t), tone: "error" });
    } finally {
      setActionState((prev) => (prev.kind === "exporting" ? { kind: "idle" } : prev));
    }
  }, [actionState.kind, hapticsEnabled, mismatch, showToast, t]);

  const handleDiscardProtocolMismatch = useCallback(async (): Promise<void> => {
    if (actionState.kind !== "confirming_discard") return;
    setActionState({ kind: "discarding" });
    try {
      await mismatch.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true });
      setActionState({ kind: "idle" });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
    } catch (err) {
      const msg = formatErrorMessage(err, t);
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      setActionState({ kind: "confirming_discard", errorMessage: msg });
      showToast({ message: msg, tone: "error" });
    }
  }, [actionState.kind, hapticsEnabled, mismatch, showToast, t]);

  const handleClearCache = useCallback(async (): Promise<void> => {
    if (clearingCache || actionState.kind !== "idle") return;
    if (protocolMismatchBlocked) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: t("mobile.offline.protocolBlockedNotice"), tone: "error" });
      return;
    }
    setActionState({ kind: "clearing_cache" });
    try {
      if (syncCtx?.engine) {
        await syncCtx.engine.rebuildReplicaOnly();
      }
      const stores = await getActiveMobileSyncStores();
      if (!syncCtx?.engine || stores.replicaStore !== syncCtx.replicaStore) {
        await stores.replicaStore.selfHealReset();
        await stores.searchIndex.clear();
      }
      mobileQueryClient.clear();
      if (queryClient !== mobileQueryClient) {
        queryClient.clear();
      }
      useAppStore.getState().bumpWebRefresh();
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({ message: t("mobile.settings.cacheClearedToast"), tone: "success" });
    } catch (err) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(err, t), tone: "error" });
    } finally {
      setActionState((prev) => (prev.kind === "clearing_cache" ? { kind: "idle" } : prev));
    }
  }, [
    actionState.kind,
    clearingCache,
    hapticsEnabled,
    protocolMismatchBlocked,
    queryClient,
    showToast,
    syncCtx?.engine,
    syncCtx?.replicaStore,
    t,
  ]);

  const telemetryItems = buildSyncTelemetryItems({
    isOnline,
    syncPhaseLabel,
    lastSyncLabel,
    effectivePending,
    deadLetterCount,
    protocolMismatchBlocked,
    blockedReason: mismatch.blockedReason,
    inactiveNamespaceDiagnostics,
    t,
    theme,
  });

  const handleExportRegularBackup = useCallback(async (): Promise<void> => {
    if (!localVaultSession || exportingRegularBackup) return;
    setExportingRegularBackup(true);
    try {
      const exported = await exportAndPersistLocalVaultZip(localVaultSession);
      if (!exported.persisted) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({
          message: t("mobile.settings.exportLocalBackupPersistFailed", {
            error: exported.persistError ?? t("common.unknownError"),
          }),
          tone: "error",
        });
      } else {
        void triggerOutcomeHaptic(
          hapticsEnabled,
          exported.completeness === "partial" ? "warning" : "success",
        );
        showToast({
          message:
            exported.completeness === "partial"
              ? t("mobile.settings.exportLocalBackupPartial", {
                  count: exported.missingBlobs.length,
                })
              : t("mobile.settings.exportLocalBackupSuccess", {
                  completeness: t("mobile.settings.exportLocalBackupCompleteLabel"),
                }),
          tone: exported.completeness === "partial" ? "warning" : "success",
        });
      }
    } catch (err) {
      void triggerOutcomeHaptic(hapticsEnabled, "error");
      showToast({ message: formatErrorMessage(err, t), tone: "error" });
    } finally {
      setExportingRegularBackup(false);
    }
  }, [exportingRegularBackup, hapticsEnabled, localVaultSession, showToast, t]);

  const unsyncedTotal = effectivePending + conflictCount + deadLetterCount + blockedMutationCount;
  const { title: statusTitle, desc: statusDesc, color: statusColor } = resolveSyncHeadline({
    isLocalVaultMode,
    protocolMismatchBlocked,
    conflictCount,
    deadLetterCount,
    blockedMutationCount,
    isOnline,
    effectivePending,
    phase: syncState?.phase,
    unsyncedTotal,
    t,
    theme,
  });

  return (
    <View testID="settings-sync-health-content" style={styles.body}>
      <MobileCard testID="settings-sync-status-card" surface="elevated" padding={14} style={styles.cardBlock}>
        <View style={styles.statusHeaderRow}>
          <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
          <Text style={[styles.statusTitle, { color: theme.colors.foreground }]}>{statusTitle}</Text>
        </View>
        <Text style={[styles.sectionDescription, { color: theme.colors.mutedForeground }]}>
          {statusDesc}
        </Text>
        {isLocalVaultMode ? (
          <View style={styles.actionsColumn}>
            <MobileButton
              testID="settings-sync-connect-btn"
              variant="primary"
              size="lg"
              label={t("mobile.settings.connectSyncBtn")}
              onPress={() => router.push("/connect")}
            />
            <MobileButton
              testID="settings-sync-export-regular-backup-btn"
              size="lg"
              loading={exportingRegularBackup}
              disabled={exportingRegularBackup || !localVaultSession}
              icon={<DownloadMinimalisticIcon size={16} color={theme.colors.actionTint} />}
              label={t("mobile.settings.backupVsEscapeRegularTitle")}
              onPress={() => void handleExportRegularBackup()}
            />
          </View>
        ) : null}
      </MobileCard>

      <View style={styles.section}>
        <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.syncTelemetrySection")} />
        <SettingsTelemetryList testID="settings-sync-telemetry-card" items={telemetryItems} />
      </View>

      <MobileCard
        surface="elevated"
        padding={0}
        style={
          conflictCount > 0
            ? { borderColor: theme.colors.warning, backgroundColor: theme.colors.warningSubtle }
            : undefined
        }
      >
        <View style={styles.conflictRowPad}>
          <MobileRow
            testID="settings-conflicts-row"
            surface={conflictCount > 0 ? "canvas" : "elevated"}
            inset="none"
            style={conflictCount > 0 ? { backgroundColor: "transparent" } : undefined}
            leading={
              <ShieldWarningIcon
                size={20}
                color={
                  conflictCount > 0 ? theme.colors.warning : theme.colors.statusIconForeground
                }
              />
            }
            title={t("mobile.settings.conflicts")}
            subtitle={t("mobile.settings.conflictsEntryDesc")}
            trailing={
              <View style={styles.conflictTrailing}>
                <Text
                  style={[
                    styles.conflictCount,
                    theme.typography.tabularNums,
                    { color: theme.colors.mutedForeground },
                  ]}
                >
                  {String(conflictCount)}
                </Text>
                <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
              </View>
            }
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              router.push("/settings/conflicts");
            }}
          />
        </View>
      </MobileCard>

      <View style={styles.section}>
        <MobileSectionHeader
          tone="eyebrow"
          title={t("mobile.settings.syncDeadLetterSection")}
          count={deadLetterCount}
        />
        {deadLetterController.items.length > 0 ? (
          <DeadLetterQueueSection
            busyIds={deadLetterController.busyIds}
            exportedPayload={deadLetterController.exportedPayload}
            items={deadLetterController.items}
            onClearExportedPayload={deadLetterController.clearExportedPayload}
            onCopyMarkdown={(item) => void deadLetterController.copyMarkdown(item)}
            onDiscard={(id) => void deadLetterController.requestDiscard(id)}
            onExportJson={(id) => void deadLetterController.exportPayload(id)}
            onRetry={(id) => void deadLetterController.retry(id)}
          />
        ) : (
          <MobileCard surface="elevated" padding={14}>
            <Text
              testID="settings-deadletter-empty"
              maxFontSizeMultiplier={1.25}
              style={[styles.emptyHint, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.settings.syncDeadLetterEmpty")}
            </Text>
          </MobileCard>
        )}
      </View>

      {deadLetterController.blockedItems.length > 0 ? (
        <View style={styles.section}>
          <MobileSectionHeader
            tone="eyebrow"
            title={t("sync.settingsBlockedTitle", { count: deadLetterController.blockedItems.length })}
          />
          <BlockedMutationsSection
            busyIds={deadLetterController.busyIds}
            items={deadLetterController.blockedItems}
            onDiscard={(id) => void deadLetterController.requestDiscardBlocked(id)}
            onRetry={(id) => void deadLetterController.retryBlocked(id)}
          />
        </View>
      ) : null}

      <View style={styles.section}>
        <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.backupVsEscapeEmergencyTitle")} />
        <MobileCard surface="elevated" padding={14} style={styles.cardBlock}>
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.sectionDescription, { color: theme.colors.mutedForeground }]}
          >
            {t("mobile.settings.backupVsEscapeEmergencyDesc")}
          </Text>
          {protocolMismatchBlocked ? (
            <View style={styles.actionsColumn}>
              <MobileButton
                testID="mobile-protocol-recheck-btn"
                size="lg"
                loading={recheckingProtocol}
                disabled={isBusy}
                icon={<RefreshIcon size={16} color={theme.colors.actionTint} />}
                label={t("connectivity.retryNowBtn")}
                onPress={() => void handleRecheckProtocol()}
              />
              <MobileButton
                testID="mobile-protocol-export-btn"
                size="lg"
                loading={exportingProtocol}
                disabled={isBusy}
                icon={<DownloadMinimalisticIcon size={16} color={theme.colors.actionTint} />}
                label={t("sync.protocolMismatchExportAction")}
                onPress={() => void handleExportProtocolMismatch()}
              />
              <MobileButton
                testID="mobile-protocol-discard-btn"
                size="lg"
                variant="destructive"
                disabled={isBusy}
                icon={<ShieldWarningIcon size={16} color={theme.colors.destructive} />}
                label={t("settings.syncProtocolDiscardConfirmAction")}
                onPress={handleConfirmDiscardAndReset}
              />
            </View>
          ) : (
            <Text
              testID="settings-protocol-compatible"
              maxFontSizeMultiplier={1.25}
              style={[styles.compatibleText, { color: theme.colors.success }]}
            >
              {t("mobile.settings.protocolCompatible")}
            </Text>
          )}
        </MobileCard>
      </View>

      {!isLocalVaultMode ? (
        <View style={styles.section}>
          <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.localCacheSection")} />
          <MobileCard surface="elevated" padding={14} style={styles.cardBlock}>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.sectionDescription, { color: theme.colors.mutedForeground }]}
            >
              {unsyncedTotal > 0
                ? t("mobile.settings.clearCacheUnsyncedWarning", {
                    pending: effectivePending,
                    conflicts: conflictCount,
                    deadLetters: deadLetterCount,
                  })
                : t("mobile.settings.clearLocalCacheDesc")}
            </Text>
            <View style={styles.actionsColumn}>
              <MobileButton
                testID="settings-sync-now-btn"
                size="lg"
                disabled={!isOnline || protocolMismatchBlocked}
                icon={<RefreshIcon size={16} color={theme.colors.actionTint} />}
                label={t("mobile.offline.syncNow")}
                onPress={() =>
                  void flushOfflineQueueNow(false).catch((err) => {
                    void triggerOutcomeHaptic(hapticsEnabled, "error");
                    showToast({ message: formatErrorMessage(err, t), tone: "error" });
                  })
                }
              />
              <View testID="settings-clear-cache-section">
                <HoldConfirmButton
                  disabled={protocolMismatchBlocked || isBusy}
                  label={t("mobile.settings.holdClearCacheBtn")}
                  holdingLabel={t("mobile.common.keepHolding")}
                  icon={<TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />}
                  onConfirm={() => void handleClearCache()}
                />
              </View>
            </View>
          </MobileCard>
        </View>
      ) : null}

      <ConfirmActionSheet
        visible={confirmDiscardOpen}
        title={t("settings.syncProtocolDiscardConfirmTitle")}
        description={t("settings.syncProtocolDiscardConfirmDesc")}
        confirmLabel={t("settings.syncProtocolDiscardConfirmAction")}
        cancelLabel={t("common.cancel")}
        tone="destructive"
        loading={discardingProtocol}
        errorMessage={discardError}
        testID="settings-protocol-discard-confirm"
        onConfirm={handleDiscardProtocolMismatch}
        onClose={() => {
          if (!discardingProtocol) {
            setActionState({ kind: "idle" });
          }
        }}
      />
      <DeadLetterDiscardPreviewSheet
        previewState={deadLetterController.discardPreview}
        onSelectAction={deadLetterController.setDiscardDependentAction}
        onConfirm={() => void deadLetterController.confirmDiscard()}
        onClose={deadLetterController.closeDiscardPreview}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  body: { gap: 20 },
  section: { gap: 8 },
  cardBlock: { gap: 12 },
  statusHeaderRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  statusDot: { width: 9, height: 9, borderRadius: 4.5 },
  statusTitle: { fontSize: 16, lineHeight: 22, fontWeight: "700" },
  conflictRowPad: { paddingHorizontal: 14 },
  conflictTrailing: { flexDirection: "row", alignItems: "center", gap: 6 },
  conflictCount: { fontSize: 14.5, lineHeight: 19, fontWeight: "700" },
  sectionDescription: { fontSize: 13.5, lineHeight: 19 },
  emptyHint: { fontSize: 13.5, lineHeight: 19 },
  compatibleText: { fontSize: 13.5, lineHeight: 19, fontWeight: "600" },
  actionsColumn: { gap: 10 },
});
