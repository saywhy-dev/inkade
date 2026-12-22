import { useInkadeTranslation } from "@inkade/i18n";
import React, { useEffect, useRef } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useConnectForm } from "../src/api/useConnectForm.ts";
import {
  ConnectFormFields,
  ConnectHeroHeader,
} from "../src/features/connect/ConnectFormFields.tsx";
import { useConnectedDeepLinkRedirect } from "../src/shell/useConnectedRedirect.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function ConnectScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const connectionStatus = useAppStore((s) => s.connection.status);
  const connectionErrorMessage = useAppStore((s) =>
    s.connection.status === "error" ? s.connection.message : null,
  );
  const {
    form,
    setField,
    clipboardServerUrl,
    applyClipboardServerUrl,
    displayedError,
    sessionExpired,
    handleConnect,
  } = useConnectForm();
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  useConnectedDeepLinkRedirect({
    isReady: connectionStatus === "connected" && !sessionExpired,
  });

  useEffect(() => {
    if (displayedError) {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }
  }, [displayedError]);

  if (connectionStatus === "connected" && !sessionExpired) {
    return <View style={styles.flex} />;
  }

  return (
    <KeyboardAvoidingView
      style={[
        styles.flex,
        {
          backgroundColor: theme.colors.canvas,
          paddingTop: insets.top,
          paddingBottom: keyboardInset,
        },
      ]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        ref={scrollViewRef}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: 28,
            paddingBottom: keyboardInset > 0 ? 20 : Math.max(insets.bottom, 24) + 24,
          },
        ]}
      >
        <ConnectHeroHeader />
        {sessionExpired ? (
          <View
            testID="connect-reauth-banner"
            accessibilityRole="alert"
            style={[
              styles.reauthBanner,
              {
                backgroundColor: theme.colors.warningSubtle,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text
              maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
              style={[
                styles.reauthTitle,
                {
                  color: theme.colors.warning,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                },
              ]}
            >
              {t("mobile.connect.reauthRequiredTitle")}
            </Text>
            <Text
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[
                styles.reauthBody,
                {
                  color: theme.colors.foreground,
                  fontSize: theme.typography.caption.fontSize,
                  lineHeight: theme.typography.caption.lineHeight,
                },
              ]}
            >
              {t("mobile.connect.reauthRequiredBanner")}
            </Text>
          </View>
        ) : null}
        {!sessionExpired && connectionStatus === "error" && connectionErrorMessage ? (
          <View
            testID="connect-error-banner"
            accessibilityRole="alert"
            style={[
              styles.reauthBanner,
              {
                backgroundColor: theme.colors.destructiveSubtle,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text
              maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
              style={[
                styles.reauthTitle,
                {
                  color: theme.colors.destructive,
                  fontSize: theme.typography.bodySecondary.fontSize,
                  lineHeight: theme.typography.bodySecondary.lineHeight,
                },
              ]}
            >
              {t("mobile.connect.errorTitle")}
            </Text>
            <Text
              maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
              style={[
                styles.reauthBody,
                {
                  color: theme.colors.foreground,
                  fontSize: theme.typography.caption.fontSize,
                  lineHeight: theme.typography.caption.lineHeight,
                },
              ]}
            >
              {connectionErrorMessage}
            </Text>
          </View>
        ) : null}
        <ConnectFormFields
          form={form}
          displayedError={displayedError}
          clipboardServerUrl={clipboardServerUrl}
          onApplyClipboardServerUrl={applyClipboardServerUrl}
          onSetField={setField}
          onSubmit={() => void handleConnect()}
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: {
    paddingHorizontal: 20,
    gap: 26,
    maxWidth: 520,
    width: "100%",
    alignSelf: "center",
  },
  reauthBanner: {
    padding: 14,
    gap: 4,
  },
  reauthTitle: {
    fontWeight: "600",
  },
  reauthBody: {
    fontWeight: "400",
  },
});
