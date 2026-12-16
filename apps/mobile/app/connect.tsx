import { Redirect } from "expo-router";
import React, { useEffect, useRef } from "react";
import { KeyboardAvoidingView, Platform, ScrollView, StyleSheet } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useConnectForm } from "../src/api/useConnectForm.ts";
import {
  ConnectFormFields,
  ConnectHeroHeader,
} from "../src/features/connect/ConnectFormFields.tsx";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function ConnectScreen(): React.ReactElement {
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const connectionStatus = useAppStore((s) => s.connection.status);
  const {
    form,
    setField,
    clipboardServerUrl,
    applyClipboardServerUrl,
    displayedError,
    handleConnect,
  } = useConnectForm();
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);

  useEffect(() => {
    if (displayedError) {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }
  }, [displayedError]);

  if (connectionStatus === "connected") {
    return <Redirect href="/(tabs)/daily" />;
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
});
