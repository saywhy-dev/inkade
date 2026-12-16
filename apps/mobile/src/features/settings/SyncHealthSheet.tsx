import { formatRelativeTime } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncEngineState,
  useSyncProtocolMismatch,
} from "@inkade/sdk/react";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useCallback } from "react";
import { Alert, Pressable, StyleSheet, Text, View } from "react-native";
import {
  flushOfflineQueueNow,
  getActiveMobileSyncStores,
  mobileQueryClient,
} from "../../api/client.ts";
import { useDeadLetterController } from "../../api/useDeadLetterController.ts";
import { DeadLetterQueueSection } from "../../components/DeadLetterQueueSection.tsx";
import { HoldConfirmButton } from "../../components/HoldConfirmButton.tsx";
import { MobileBottomSheet, MobileButton } from "../../components/native/index.ts";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSyncPhaseLabelKey } from "./settings-helpers.ts";
import {
  SettingsGroupHeading,
  SettingsTelemetryCard,
  TelemetryRow,
} from "./SettingsHubPrimitives.tsx";

export function SyncHealthSheet({
  visible,
  onClose,
  onOpenConflictSheet,
}: {
  readonly visible: boolean;
  readonly onClose: () => void;
  readonly onOpenConflictSheet: () => void;
}): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const syncState = useSyncEngineState();
  const mismatch = useSyncProtocolMismatch();
  const { conflicts } = useSyncConflicts();
  const { deadLetters } = useSyncDeadLetters();
  const deadLetterController = useDeadLetterController(
    pendingMutationCount,
    deadLetterMutationCount,
  );

  const effectivePending = syncState?.pendingCount ?? pendingMutationCount;
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const deadLetterCount = Math.max(
    deadLetters.length,
    deadLetterController.items.length,
    deadLetterMutationCount,
    syncState?.deadLetterCount ?? 0,
  );
  const protocolMismatchBlocked = mismatch.protocolMismatchBlocked;
  const syncPhaseLabel = t(resolveSyncPhaseLabelKey(syncState?.phase));
  const lastSyncLabel = syncState?.lastSyncAt
    ? formatRelativeTime(syncState.lastSyncAt, { locale })
    : t("sync.neverSynced");

  const handleConfirmDiscardAndReset = useCallback((): void => {
    Alert.alert(
      t("settings.syncRebuildConfirmTitle"),
      t("sync.quotaOutboxProtectedHint"),
      [
        { text: t("common.cancel"), style: "cancel" },
        {
          text: t("settings.syncRebuildConfirmAction"),
          style: "destructive",
          onPress: () => {
            void mismatch.confirmDiscardProtocolMismatchAndResetReplica({ confirmDiscard: true });
          },
        },
      ],
    );
  }, [mismatch, t]);

  const handleClearCache = useCallback((): void => {
    mobileQueryClient.clear();
    void getActiveMobileSyncStores()
      .then(async (stores) => {
        await Promise.all([
          stores.replicaStore.selfHealReset().catch(() => undefined),
          stores.searchIndex.clear().catch(() => undefined),
        ]);
        useAppStore.getState().bumpWebRefresh();
      })
      .catch(() => undefined);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.settings.cacheClearedToast"), tone: "success" });
  }, [hapticsEnabled, showToast, t]);

  return (
    <MobileBottomSheet
      visible={visible}
      onClose={onClose}
      detent="tall"
      testID="settings-sync-health-sheet"
      title={t("mobile.settings.syncHealthSheetTitle")}
      subtitle={t("mobile.settings.syncHealthSheetSubtitle")}
    >
      <View style={styles.body}>
        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.syncTelemetrySection")} />
          <SettingsTelemetryCard testID="settings-sync-telemetry-card">
            <TelemetryRow
              label={t("mobile.settings.networkStatusLabel")}
              value={
                isOnline ? t("mobile.settings.networkOnline") : t("mobile.settings.networkOffline")
              }
              valueColor={isOnline ? theme.colors.success : theme.colors.warning}
              statusDotColor={isOnline ? theme.colors.success : theme.colors.warning}
            />
            <TelemetryRow label={t("sync.settingsPhaseLabel")} value={syncPhaseLabel} />
            <TelemetryRow label={t("sync.metricLastSync")} value={lastSyncLabel} />
            <TelemetryRow
              label={t("mobile.settings.pendingMutationsLabel")}
              value={t("mobile.settings.pendingCount", { count: effectivePending })}
            />
            <TelemetryRow
              label={t("mobile.offline.deadLetterSectionLabel")}
              value={t("mobile.offline.deadLetterCount", { count: deadLetterCount })}
              valueColor={deadLetterCount > 0 ? theme.colors.destructive : theme.colors.foreground}
              isLast={!protocolMismatchBlocked}
            />
            {protocolMismatchBlocked ? (
              <TelemetryRow
                testID="mobile-protocol-mismatch-row"
                label={t("sync.statusError")}
                value={mismatch.blockedReason ?? "protocol_version_mismatch"}
                valueColor={theme.colors.destructive}
                isLast
              />
            ) : null}
          </SettingsTelemetryCard>
        </View>

        <Pressable
          testID="settings-conflicts-row"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.settings.conflicts")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onOpenConflictSheet();
          }}
          style={({ pressed }) => [
            styles.conflictRow,
            {
              backgroundColor:
                conflictCount > 0
                  ? theme.colors.warningSubtle
                  : theme.colors.subtleSurface,
              borderColor: conflictCount > 0 ? theme.colors.warning : theme.colors.surfaceRim,
              borderRadius: theme.radii.control,
              opacity: pressed ? 0.8 : 1,
            },
          ]}
        >
          <ShieldWarningIcon
            size={20}
            color={conflictCount > 0 ? theme.colors.warning : theme.colors.statusIconForeground}
          />
          <View style={styles.conflictText}>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[
                styles.conflictTitle,
                { color: conflictCount > 0 ? theme.colors.warning : theme.colors.foreground },
              ]}
            >
              {t("mobile.settings.conflicts")}
            </Text>
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.conflictDesc, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.settings.conflictsEntryDesc")}
            </Text>
          </View>
          <Text
            style={[styles.conflictCount, { color: theme.colors.mutedForeground }]}
          >
            {String(conflictCount)}
          </Text>
          <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
        </Pressable>

        <View style={styles.section}>
          <View style={styles.sectionHeadingRow}>
            <SettingsGroupHeading title={t("mobile.settings.syncDeadLetterSection")} />
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.sectionMeta, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.settings.deadLettersSummary", { count: deadLetterCount })}
            </Text>
          </View>
          {deadLetterController.items.length > 0 ? (
            <DeadLetterQueueSection
              busyIds={deadLetterController.busyIds}
              items={deadLetterController.items}
              onCopyMarkdown={(item) => void deadLetterController.copyMarkdown(item)}
              onDiscard={(id) => void deadLetterController.discard(id)}
              onRetry={(id) => void deadLetterController.retry(id)}
            />
          ) : (
            <Text
              testID="settings-deadletter-empty"
              maxFontSizeMultiplier={1.25}
              style={[styles.emptyHint, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.settings.syncDeadLetterEmpty")}
            </Text>
          )}
        </View>

        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.protocolRecoverySection")} />
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.sectionDescription, { color: theme.colors.mutedForeground }]}
          >
            {t("mobile.settings.protocolRecoveryDesc")}
          </Text>
          {protocolMismatchBlocked ? (
            <View style={styles.actionsColumn}>
              <MobileButton
                testID="mobile-protocol-recheck-btn"
                size="lg"
                icon={<RefreshIcon size={16} color={theme.colors.actionTint} />}
                label={t("connectivity.retryNowBtn")}
                onPress={() => void mismatch.recheckProtocolCompatibility()}
              />
              <MobileButton
                testID="mobile-protocol-discard-btn"
                size="lg"
                variant="destructive"
                icon={<ShieldWarningIcon size={16} color={theme.colors.destructive} />}
                label={t("settings.syncRebuildConfirmAction")}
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
        </View>

        <View style={styles.section}>
          <SettingsGroupHeading title={t("mobile.settings.localCacheSection")} />
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.sectionDescription, { color: theme.colors.mutedForeground }]}
          >
            {t("mobile.settings.clearLocalCacheDesc")}
          </Text>
          <View style={styles.actionsColumn}>
            <MobileButton
              testID="settings-sync-now-btn"
              size="lg"
              disabled={!isOnline || protocolMismatchBlocked}
              icon={<RefreshIcon size={16} color={theme.colors.actionTint} />}
              label={t("mobile.offline.syncNow")}
              onPress={() => void flushOfflineQueueNow(false)}
            />
            <View testID="settings-clear-cache-section">
              <HoldConfirmButton
                label={t("mobile.settings.holdClearCacheBtn")}
                holdingLabel={t("mobile.common.keepHolding")}
                icon={
                  <TrashBinMinimalisticIcon size={16} color={theme.colors.destructive} />
                }
                onConfirm={handleClearCache}
              />
            </View>
          </View>
        </View>
      </View>
    </MobileBottomSheet>
  );
}

const styles = StyleSheet.create({
  body: { gap: 20, paddingBottom: 24 },
  section: { gap: 8 },
  sectionHeadingRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  sectionMeta: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", paddingHorizontal: 4 },
  sectionDescription: { fontSize: 13.5, lineHeight: 19, paddingHorizontal: 4 },
  conflictRow: {
    minHeight: 62,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: StyleSheet.hairlineWidth,
    gap: 10,
  },
  conflictText: { flex: 1, gap: 2 },
  conflictTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  conflictDesc: { fontSize: 12.5, lineHeight: 17 },
  conflictCount: {
    fontSize: 14.5,
    lineHeight: 19,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
  },
  emptyHint: { fontSize: 13.5, lineHeight: 19, paddingHorizontal: 4 },
  compatibleText: { fontSize: 13.5, lineHeight: 19, fontWeight: "600", paddingHorizontal: 4 },
  actionsColumn: { gap: 10 },
});
