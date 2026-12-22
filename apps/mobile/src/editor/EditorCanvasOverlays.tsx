import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export function CanvasRecoveryBanner({
  onRetry,
}: {
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  return (
    <View
      testID="editor-canvas-recovery-warning"
      accessibilityRole="alert"
      style={[
        styles.recoveryBanner,
        {
          backgroundColor: theme.colors.warningWash,
          borderBottomColor: theme.colors.warningBorder,
        },
      ]}
    >
      <Text style={[styles.recoveryText, { color: theme.colors.foreground }]}>
        {t("mobile.editor.recoveryUnsavedBanner")}
      </Text>
      <Pressable
        testID="editor-canvas-recovery-retry"
        accessibilityRole="button"
        onPress={onRetry}
        style={({ pressed }) => [
          styles.recoveryRetryButton,
          {
            backgroundColor: pressed
              ? theme.colors.actionTintSubtle
              : theme.colors.actionTint,
          },
        ]}
      >
        <Text style={[styles.recoveryRetryLabel, { color: theme.colors.actionTintOnSolid }]}>
          {t("mobile.editor.retryLoad")}
        </Text>
      </Pressable>
    </View>
  );
}

export function CanvasInitErrorOverlay({
  kind,
  backgroundColor,
  onRetry,
}: {
  readonly kind: "timeout" | "error";
  readonly backgroundColor: string;
  readonly onRetry: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  return (
    <View testID="editor-canvas-init-error" style={[styles.initOverlay, { backgroundColor }]}>
      <Text style={[styles.initTitle, { color: theme.colors.foreground }]}>
        {t(kind === "timeout" ? "mobile.editor.initTimeoutTitle" : "mobile.editor.initFailedTitle")}
      </Text>
      <Text style={[styles.initDescription, { color: theme.colors.mutedForeground }]}>
        {t(kind === "timeout" ? "mobile.editor.initTimeoutDesc" : "mobile.editor.initFailedDesc")}
      </Text>
      <Pressable
        testID="editor-canvas-retry"
        accessibilityRole="button"
        onPress={onRetry}
        style={({ pressed }) => [
          styles.retryButton,
          { backgroundColor: pressed ? theme.colors.actionTintSubtle : theme.colors.actionTint },
        ]}
      >
        <Text style={[styles.retryLabel, { color: theme.colors.actionTintOnSolid }]}>
          {t("mobile.editor.retryLoad")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  initOverlay: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 28,
    gap: 10,
  },
  initTitle: {
    fontSize: 16,
    fontWeight: "600",
    textAlign: "center",
  },
  initDescription: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: "center",
  },
  retryButton: {
    marginTop: 6,
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  retryLabel: {
    fontSize: 14,
    fontWeight: "600",
  },
  recoveryBanner: {
    position: "absolute",
    top: 0,
    right: 0,
    left: 0,
    zIndex: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  recoveryText: {
    flex: 1,
    fontSize: 12.5,
    lineHeight: 17,
  },
  recoveryRetryButton: {
    minHeight: 36,
    paddingHorizontal: 12,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
  },
  recoveryRetryLabel: {
    fontSize: 13,
    fontWeight: "600",
  },
});
