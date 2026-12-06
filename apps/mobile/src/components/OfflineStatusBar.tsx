import { useInkadeTranslation } from "@inkade/i18n";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  resolveOfflineBannerState,
  type OfflineBannerViewModel,
} from "../lib/view-models.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";

export interface OfflineStatusBarProps {
  readonly onSyncNow?: (() => void) | undefined;
  readonly onManageDeadLetter?: (() => void) | undefined;
}

function renderBannerIcon(icon: OfflineBannerViewModel["icon"], theme: MobileTheme): React.ReactElement {
  switch (icon) {
    case "danger":
      return <DangerTriangleIcon size={14} color={theme.colors.destructive} />;
    case "sync":
      return <RefreshIcon size={14} color={theme.colors.warning} />;
    case "offline":
      return <CloudOffIcon size={14} color={theme.colors.warning} />;
  }
}

export function OfflineStatusBar({
  onSyncNow,
  onManageDeadLetter,
}: OfflineStatusBarProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const isSyncingQueue = useAppStore((s) => s.isSyncingQueue);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);

  const banner = resolveOfflineBannerState({
    isOnline,
    isSyncingQueue,
    pendingMutationCount,
    deadLetterMutationCount,
  });
  if (!banner) return null;

  const message = banner.messageParams
    ? t(banner.messageKey, banner.messageParams)
    : t(banner.messageKey);
  const barBg =
    banner.tone === "destructive"
      ? theme.colors.destructiveSubtle
      : theme.colors.warningSubtle;

  return (
    <View style={[styles.bar, { backgroundColor: barBg, borderBottomColor: theme.colors.border }]}>
      <View style={styles.left}>
        {renderBannerIcon(banner.icon, theme)}
        <Text numberOfLines={1} style={[styles.text, { color: theme.colors.foreground }]}>
          {message}
        </Text>
      </View>
      <View style={styles.actions}>
        {banner.showManageDeadLetter && onManageDeadLetter ? (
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
        {banner.showSyncNow && onSyncNow ? (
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
