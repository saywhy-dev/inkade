import { useInkadeTranslation } from "@inkade/i18n";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface OfflineStatusBarProps {
  readonly onSyncNow?: (() => void) | undefined;
  readonly onManageDeadLetter?: (() => void) | undefined;
}

export function OfflineStatusBar({
  onSyncNow,
  onManageDeadLetter,
}: OfflineStatusBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncing = useAppStore((s) => s.isSyncingQueue);
  const pendingCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterCount = useAppStore((s) => s.deadLetterMutationCount);

  if (isOnline && !isSyncing && pendingCount === 0 && deadLetterCount === 0) {
    return null;
  }

  const hasDeadLetterOnly = deadLetterCount > 0 && !isSyncing && isOnline && pendingCount === 0;
  const message = isSyncing
    ? t("mobile.offline.bannerSyncing")
    : deadLetterCount > 0 && isOnline
      ? t("mobile.offline.bannerDeadLetter", { count: deadLetterCount })
      : !isOnline
        ? pendingCount > 0
          ? t("mobile.offline.bannerOfflineQueued", { count: pendingCount })
          : deadLetterCount > 0
            ? t("mobile.offline.bannerDeadLetter", { count: deadLetterCount })
            : t("mobile.offline.bannerOffline")
        : t("mobile.offline.bannerQueued", { count: pendingCount });

  return (
    <View
      style={[
        styles.bar,
        {
          backgroundColor: hasDeadLetterOnly
            ? theme.colors.destructiveSubtle
            : theme.colors.warningSubtle,
          borderBottomColor: theme.colors.border,
        },
      ]}
    >
      <View style={styles.left}>
        {hasDeadLetterOnly ? (
          <DangerTriangleIcon size={14} color={theme.colors.destructive} />
        ) : isOnline ? (
          <RefreshIcon size={14} color={theme.colors.warning} />
        ) : (
          <CloudOffIcon size={14} color={theme.colors.warning} />
        )}
        <Text numberOfLines={1} style={[styles.text, { color: theme.colors.foreground }]}>
          {message}
        </Text>
      </View>
      <View style={styles.actions}>
        {deadLetterCount > 0 && onManageDeadLetter ? (
          <Pressable
            accessibilityRole="button"
            onPress={onManageDeadLetter}
            style={[styles.syncBtn, { backgroundColor: theme.colors.card }]}
          >
            <Text style={[styles.syncText, { color: theme.colors.destructive }]}>
              {t("mobile.offline.manageDeadLetter")}
            </Text>
          </Pressable>
        ) : null}
        {isOnline && pendingCount > 0 && !isSyncing && onSyncNow ? (
          <Pressable
            accessibilityRole="button"
            onPress={onSyncNow}
            style={[styles.syncBtn, { backgroundColor: theme.colors.card }]}
          >
            <Text style={[styles.syncText, { color: theme.colors.primary }]}>
              {t("mobile.offline.syncNow")}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  left: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  text: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: "500",
  },
  syncBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
  },
  syncText: {
    fontSize: 12,
    fontWeight: "600",
  },
});
