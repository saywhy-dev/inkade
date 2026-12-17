import { useInkadeTranslation } from "@inkade/i18n";
import { Redirect } from "expo-router";
import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import { useConnectedDeepLinkRedirect } from "../src/shell/useConnectedRedirect.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function IndexGateScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const status = useAppStore((s) => s.connection.status);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const resolvedTarget = useConnectedDeepLinkRedirect({
    isReady: status === "connected" && !sessionExpired,
  });

  if (status === "connected" && !sessionExpired) {
    return resolvedTarget ? (
      <Redirect href={resolvedTarget} />
    ) : (
      <View style={[styles.container, { backgroundColor: theme.colors.canvas }]} />
    );
  }

  if (status === "unconfigured" || status === "error" || (status === "connected" && sessionExpired)) {
    return <Redirect href="/connect" />;
  }

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <ActivityIndicator size="large" color={theme.colors.actionTint} />
      <Text
        maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
        style={[
          styles.label,
          {
            color: theme.colors.mutedForeground,
            fontSize: theme.typography.bodySecondary.fontSize,
            lineHeight: theme.typography.bodySecondary.lineHeight,
          },
        ]}
      >
        {t("mobile.connect.connectingButton")}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    gap: 12,
  },
  label: {
    fontSize: 14.5,
    lineHeight: 20,
  },
});
