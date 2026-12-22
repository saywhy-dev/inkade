import { useInkadeTranslation } from "@inkade/i18n";
import { Redirect } from "expo-router";
import React from "react";
import { ActivityIndicator, StyleSheet, Text, View } from "react-native";
import {
  isMobileWorkspaceReady,
  resolveMobileGateRedirect,
} from "../src/shell/mobile-session-mode.ts";
import { useConnectedDeepLinkRedirect } from "../src/shell/useConnectedRedirect.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function IndexGateScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const status = useAppStore((s) => s.connection.status);
  const sessionMode = useAppStore((s) => s.sessionMode);
  const sessionExpired = useAppStore((s) => s.sessionExpired);
  const isReady = isMobileWorkspaceReady({
    connectionStatus: status,
    sessionMode,
    sessionExpired,
  });
  useConnectedDeepLinkRedirect({
    fromIndex: true,
    isReady,
  });

  if (isReady) {
    return <View style={[styles.container, { backgroundColor: theme.colors.canvas }]} />;
  }

  const redirect = resolveMobileGateRedirect({
    connectionStatus: status,
    sessionMode,
    sessionExpired,
  });
  if (redirect) {
    return <Redirect href={redirect} />;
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
