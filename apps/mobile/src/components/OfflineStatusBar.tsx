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
      return <DangerTriangleIcon size={16} color={theme.colors.destructive} />;
    case "sync":
      return <RefreshIcon size={16} color={theme.colors.actionTint} />;
    case "offline":
      return <CloudOffIcon size={16} color={theme.colors.warning} />;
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
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  return (
    <View
      style={[
        styles.bar,
        {
          paddingHorizontal: theme.spacing.screenX,
          backgroundColor: theme.colors.subtleSurface,
          borderBottomColor: theme.colors.hairline,
        },
      ]}
    >
      <View style={styles.left}>
        {renderBannerIcon(banner.icon, theme)}
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.text, { color: theme.colors.foreground }]}
        >
          {message}
        </Text>
      </View>
      <View style={styles.actions}>
        {banner.showManageDeadLetter && onManageDeadLetter ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.offline.manageDeadLetter")}
            hitSlop={{ top: 12, bottom: 12, left: 10, right: 10 }}
            onPress={onManageDeadLetter}
            style={({ pressed }) => [
              styles.actionLink,
              pressed ? { transform: [{ scale: pressScale }] } : undefined,
            ]}
          >
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.actionLinkText, { color: theme.colors.destructive }]}
            >
              {t("mobile.offline.manageDeadLetter")}
            </Text>
          </Pressable>
        ) : null}
        {banner.showSyncNow && onSyncNow ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.offline.syncNow")}
            hitSlop={{ top: 12, bottom: 12, left: 10, right: 10 }}
            onPress={onSyncNow}
            style={({ pressed }) => [
              styles.actionLink,
              pressed ? { transform: [{ scale: pressScale }] } : undefined,
            ]}
          >
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.actionLinkText, { color: theme.colors.actionTint }]}
            >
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
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 10,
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
    gap: 12,
  },
  text: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "500",
  },
  actionLink: {
    minHeight: 30,
    paddingHorizontal: 4,
    paddingVertical: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  actionLinkText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
});
