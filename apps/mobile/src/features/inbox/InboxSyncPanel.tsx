import { useInkadeTranslation } from "@inkade/i18n";
import { useSyncConflicts, useSyncEngineState } from "@inkade/sdk/react";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { router } from "expo-router";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { flushOfflineQueueNow } from "../../api/client.ts";
import { MobileEmptyState, MobileRow } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

function InboxSyncStatusRows({
  isOnline,
  effectivePendingCount,
  conflictCount,
  effectiveDeadLetterCount,
  hapticsEnabled,
}: {
  readonly isOnline: boolean;
  readonly effectivePendingCount: number;
  readonly conflictCount: number;
  readonly effectiveDeadLetterCount: number;
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.rowsSection}>
      <MobileRow
        surface="canvas"
        title={t("mobile.settings.networkStatusLabel")}
        trailing={
          <Text
            maxFontSizeMultiplier={1.25}
            style={[
              styles.metricValue,
              { color: isOnline ? theme.colors.success : theme.colors.warning },
            ]}
          >
            {isOnline ? t("mobile.settings.networkOnline") : t("mobile.settings.networkOffline")}
          </Text>
        }
      />
      <MobileRow
        surface="canvas"
        title={t("sync.metricPendingOutbox")}
        trailing={
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.metricValue, { color: theme.colors.foreground }]}
          >
            {t("mobile.settings.pendingCount", { count: effectivePendingCount })}
          </Text>
        }
      />
      <MobileRow
        testID="inbox-sync-conflicts-row"
        surface="canvas"
        title={t("mobile.settings.conflicts")}
        leading={
          <DangerTriangleIcon
            size={20}
            color={conflictCount > 0 ? theme.colors.destructive : theme.colors.statusIconForeground}
          />
        }
        trailing={
          <View style={styles.trailingGroup}>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[
                styles.metricValue,
                { color: conflictCount > 0 ? theme.colors.destructive : theme.colors.mutedForeground },
              ]}
            >
              {String(conflictCount)}
            </Text>
            <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
          </View>
        }
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/settings?section=conflicts");
        }}
      />
      <MobileRow
        testID="inbox-sync-deadletter-row"
        surface="canvas"
        title={t("mobile.offline.deadLetterSectionLabel")}
        leading={
          <SettingsIcon
            size={20}
            color={
              effectiveDeadLetterCount > 0
                ? theme.colors.destructive
                : theme.colors.statusIconForeground
            }
          />
        }
        trailing={
          <View style={styles.trailingGroup}>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[
                styles.metricValue,
                {
                  color:
                    effectiveDeadLetterCount > 0
                      ? theme.colors.destructive
                      : theme.colors.mutedForeground,
                },
              ]}
            >
              {t("mobile.offline.deadLetterCount", { count: effectiveDeadLetterCount })}
            </Text>
            <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
          </View>
        }
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          router.push("/shell");
        }}
      />
    </View>
  );
}

export function InboxSyncPanel(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();

  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const effectiveDeadLetterCount = Math.max(
    deadLetterMutationCount,
    syncState?.deadLetterCount ?? 0,
  );
  const effectivePendingCount = Math.max(pendingMutationCount, syncState?.pendingCount ?? 0);
  const hasIssues = conflictCount > 0 || effectiveDeadLetterCount > 0;
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <ScrollView contentContainerStyle={styles.content}>
      <InboxSyncStatusRows
        isOnline={isOnline}
        effectivePendingCount={effectivePendingCount}
        conflictCount={conflictCount}
        effectiveDeadLetterCount={effectiveDeadLetterCount}
        hapticsEnabled={hapticsEnabled}
      />

      {isOnline && effectivePendingCount > 0 ? (
        <View style={{ paddingHorizontal: theme.spacing.screenX }}>
          <Pressable
            testID="inbox-sync-now-btn"
            accessibilityRole="button"
            accessibilityLabel={t("mobile.offline.syncNow")}
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              void flushOfflineQueueNow(false);
            }}
            style={({ pressed }) => [
              styles.syncBtn,
              {
                backgroundColor: theme.colors.actionTint,
                borderRadius: theme.radii.control,
                transform: [{ scale: pressed ? pressScale : 1 }],
              },
            ]}
          >
            <RefreshIcon size={18} color={theme.colors.actionTintOnSolid} />
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.syncBtnLabel, { color: theme.colors.actionTintOnSolid }]}
            >
              {t("mobile.offline.syncNow")}
            </Text>
          </Pressable>
        </View>
      ) : null}

      {!hasIssues ? (
        <MobileEmptyState
          compact
          title={t("mobile.common.synced")}
          description={t("sync.conflictEmptyTitle")}
          icon={<CheckCircleIcon size={24} color={theme.colors.success} />}
        />
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { gap: 16, paddingTop: 4, paddingBottom: 96 },
  rowsSection: { width: "100%" },
  metricValue: {
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  trailingGroup: { flexDirection: "row", alignItems: "center", gap: 6 },
  syncBtn: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  syncBtnLabel: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
});
