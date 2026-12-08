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
  const effectivePendingCount = Math.max(
    pendingMutationCount,
    syncState?.pendingCount ?? 0,
  );
  const hasIssues = conflictCount > 0 || effectiveDeadLetterCount > 0;

  return (
    <ScrollView
      contentContainerStyle={[
        styles.content,
        { paddingHorizontal: theme.spacing.screenX },
      ]}
    >
      <View
        style={[
          styles.summaryCard,
          {
            backgroundColor: theme.colors.card,
            borderColor: theme.colors.border,
            borderWidth: theme.borderWidth,
            borderRadius: theme.radii.card,
          },
        ]}
      >
        <MobileRow
          title={t("mobile.settings.networkStatusLabel")}
          trailing={
            <Text
              maxFontSizeMultiplier={1.25}
              style={[
                styles.metricValue,
                { color: isOnline ? theme.colors.success : theme.colors.warning },
              ]}
            >
              {isOnline
                ? t("mobile.settings.networkOnline")
                : t("mobile.settings.networkOffline")}
            </Text>
          }
        />
        <MobileRow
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
          title={t("mobile.settings.conflicts")}
          leading={
            <DangerTriangleIcon
              size={20}
              color={
                conflictCount > 0
                  ? theme.colors.destructive
                  : theme.colors.mutedForeground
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
                      conflictCount > 0
                        ? theme.colors.destructive
                        : theme.colors.mutedForeground,
                  },
                ]}
              >
                {String(conflictCount)}
              </Text>
              <AltArrowRightIcon size={18} color={theme.colors.mutedForeground} />
            </View>
          }
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            router.push("/settings?section=conflicts");
          }}
        />
        <MobileRow
          testID="inbox-sync-deadletter-row"
          title={t("mobile.offline.deadLetterSectionLabel")}
          showDivider={false}
          leading={
            <SettingsIcon
              size={20}
              color={
                effectiveDeadLetterCount > 0
                  ? theme.colors.destructive
                  : theme.colors.mutedForeground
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
              <AltArrowRightIcon size={18} color={theme.colors.mutedForeground} />
            </View>
          }
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            router.push("/shell");
          }}
        />
      </View>

      {isOnline && effectivePendingCount > 0 ? (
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
              backgroundColor: theme.colors.primary,
              borderRadius: theme.radii.control,
              opacity: pressed ? 0.85 : 1,
            },
          ]}
        >
          <RefreshIcon size={18} color={theme.colors.onPrimary} />
          <Text
            maxFontSizeMultiplier={1.25}
            style={[styles.syncBtnLabel, { color: theme.colors.onPrimary }]}
          >
            {t("mobile.offline.syncNow")}
          </Text>
        </Pressable>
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
  content: {
    gap: 16,
    paddingTop: 4,
    paddingBottom: 96,
  },
  summaryCard: {
    overflow: "hidden",
  },
  metricValue: {
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "600",
    fontVariant: ["tabular-nums"],
  },
  trailingGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  syncBtn: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  syncBtnLabel: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
});
