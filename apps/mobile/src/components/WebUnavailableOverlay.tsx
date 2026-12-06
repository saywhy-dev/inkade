import { useInkadeTranslation } from "@inkade/i18n";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { SettingsIcon } from "@solar-icons/react-native/linear/settings";
import { WiFiOffIcon } from "@solar-icons/react-native/linear/wi-fi-off";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export interface WebUnavailableOverlayProps {
  readonly baseUrl: string;
  readonly errorReason: string;
  readonly retrying: boolean;
  readonly onOpenQuickCapture: () => void;
  readonly onRetryLoad: () => void;
  readonly onOpenShellControls: () => void;
}

export function WebUnavailableOverlay({
  baseUrl,
  errorReason,
  retrying,
  onOpenQuickCapture,
  onRetryLoad,
  onOpenShellControls,
}: WebUnavailableOverlayProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={[styles.fallbackOverlay, { backgroundColor: theme.colors.ground }]}>
      <View
        style={[
          styles.fallbackCard,
          {
            backgroundColor: theme.colors.card,
            borderColor: theme.colors.border,
          },
        ]}
      >
        <View style={styles.fallbackHeader}>
          <WiFiOffIcon size={20} color={theme.colors.warning} />
          <Text style={[styles.fallbackTitle, { color: theme.colors.foreground }]}>
            {t("mobile.shell.webUnavailableTitle")}
          </Text>
        </View>

        <Text style={[styles.fallbackDesc, { color: theme.colors.mutedForeground }]}>
          {t("mobile.shell.webUnavailableDesc", { url: baseUrl, reason: errorReason })}
        </Text>

        <Pressable
          accessibilityRole="button"
          onPress={onOpenQuickCapture}
          style={[styles.primaryBtn, { backgroundColor: theme.colors.primary }]}
        >
          <AddCircleIcon size={17} color={theme.colors.onPrimary} />
          <Text style={[styles.primaryBtnText, { color: theme.colors.onPrimary }]}>
            {t("mobile.shell.openQuickCapture")}
          </Text>
        </Pressable>

        <View style={styles.secondaryRow}>
          <Pressable
            accessibilityRole="button"
            disabled={retrying}
            onPress={onRetryLoad}
            style={[
              styles.secondaryBtn,
              { backgroundColor: theme.colors.background, borderColor: theme.colors.border },
            ]}
          >
            <RefreshIcon size={15} color={theme.colors.foreground} />
            <Text style={[styles.secondaryBtnText, { color: theme.colors.foreground }]}>
              {t("mobile.shell.retryWeb")}
            </Text>
          </Pressable>

          <Pressable
            accessibilityRole="button"
            onPress={onOpenShellControls}
            style={[
              styles.secondaryBtn,
              { backgroundColor: theme.colors.background, borderColor: theme.colors.border },
            ]}
          >
            <SettingsIcon size={15} color={theme.colors.foreground} />
            <Text style={[styles.secondaryBtnText, { color: theme.colors.foreground }]}>
              {t("mobile.shell.openShellControls")}
            </Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fallbackOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: "center",
    justifyContent: "center",
    padding: 20,
  },
  fallbackCard: {
    width: "100%",
    maxWidth: 420,
    borderRadius: 8,
    borderWidth: 1,
    padding: 18,
    gap: 12,
  },
  fallbackHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  fallbackTitle: {
    fontSize: 16.5,
    fontWeight: "700",
    flex: 1,
  },
  fallbackDesc: {
    fontSize: 13.5,
    lineHeight: 20,
  },
  primaryBtn: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    minHeight: 46,
    borderRadius: 8,
    paddingHorizontal: 14,
  },
  primaryBtnText: {
    fontSize: 14.5,
    fontWeight: "600",
  },
  secondaryRow: {
    flexDirection: "row",
    gap: 8,
  },
  secondaryBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
    minHeight: 42,
    borderRadius: 8,
    borderWidth: 1,
    paddingHorizontal: 10,
  },
  secondaryBtnText: {
    fontSize: 13,
    fontWeight: "600",
  },
});
