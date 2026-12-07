import { useInkadeTranslation } from "@inkade/i18n";
import { Redirect } from "expo-router";
import { EyeIcon } from "@solar-icons/react-native/linear/eye";
import { EyeClosedIcon } from "@solar-icons/react-native/linear/eye-closed";
import { KeyMinimalisticIcon } from "@solar-icons/react-native/linear/key-minimalistic";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { AUTH_MODE_OPTIONS, useConnectForm } from "../src/api/useConnectForm.ts";
import { MobileActionButton } from "../src/components/MobileShellPrimitives.tsx";
import {
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../src/components/native/index.ts";
import type { MobileAuthMode } from "../src/storage/credentials.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function ConnectScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const connectionStatus = useAppStore((s) => s.connection.status);
  const { form, setField, displayedError, handleConnect } = useConnectForm();
  const [focusedField, setFocusedField] = useState<"serverUrl" | "token" | null>(null);
  const [showToken, setShowToken] = useState(false);
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const tokenInputRef = useRef<React.ComponentRef<typeof TextInput> | null>(null);

  const authModeOptions = useMemo<readonly MobileSegmentedOption<MobileAuthMode>[]>(
    () =>
      AUTH_MODE_OPTIONS.map((opt) => ({
        value: opt.mode,
        label: t(opt.labelKey),
        testID: `connect-auth-mode-${opt.mode}`,
      })),
    [t],
  );

  useEffect(() => {
    if (displayedError) {
      scrollViewRef.current?.scrollToEnd({ animated: true });
    }
  }, [displayedError]);

  if (connectionStatus === "connected") {
    return <Redirect href="/(tabs)/daily" />;
  }

  const serverInputBorder =
    focusedField === "serverUrl" ? theme.colors.primary : theme.colors.input;
  const tokenInputBorder =
    focusedField === "token" ? theme.colors.primary : theme.colors.input;
  const { pageTitle, rowTitle, bodySecondary, caption } = theme.typography;
  const labelStyle = [
    styles.label,
    {
      color: theme.colors.foreground,
      fontSize: bodySecondary.fontSize,
      lineHeight: bodySecondary.lineHeight,
    },
  ];
  const hintStyle = [
    styles.hint,
    {
      color: theme.colors.mutedForeground,
      fontSize: caption.fontSize,
      lineHeight: caption.lineHeight,
    },
  ];
  const inputFont = { fontSize: rowTitle.fontSize, lineHeight: rowTitle.lineHeight };

  return (
    <KeyboardAvoidingView
      style={[
        styles.flex,
        {
          backgroundColor: theme.colors.ground,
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
            paddingTop: 20,
            paddingBottom: keyboardInset > 0 ? 20 : Math.max(insets.bottom, 24) + 24,
          },
        ]}
      >
        <View style={styles.hero}>
          <View
            style={[
              styles.brandBadge,
              { backgroundColor: theme.colors.primary, borderRadius: theme.radii.control },
            ]}
          >
            <Text
              maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
              style={[
                styles.brandBadgeText,
                { color: theme.colors.onPrimary, fontSize: caption.fontSize, lineHeight: caption.lineHeight },
              ]}
            >
              {t("common.appName")}
            </Text>
          </View>
          <Text
            maxFontSizeMultiplier={pageTitle.maxFontSizeMultiplier}
            style={[
              styles.title,
              {
                color: theme.colors.foreground,
                fontSize: pageTitle.fontSize,
                lineHeight: pageTitle.lineHeight,
                fontWeight: pageTitle.fontWeight,
              },
            ]}
          >
            {t("mobile.connect.title")}
          </Text>
          <Text
            maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier}
            style={[
              styles.subtitle,
              {
                color: theme.colors.mutedForeground,
                fontSize: bodySecondary.fontSize,
                lineHeight: bodySecondary.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.subtitle")}
          </Text>
        </View>

        <View
          style={[
            styles.card,
            {
              backgroundColor: theme.colors.card,
              borderColor: theme.colors.border,
              borderRadius: theme.radii.card,
              borderWidth: theme.borderWidth,
            },
          ]}
        >
          <View style={styles.field}>
            <View style={styles.labelRow}>
              <ServerIcon size={16} color={theme.colors.mutedForeground} />
              <Text maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier} style={labelStyle}>
                {t("mobile.connect.serverUrlLabel")}
              </Text>
            </View>
            <TextInput
              value={form.serverUrl}
              onChangeText={(next) => setField("serverUrl", next)}
              placeholder={t("mobile.connect.serverUrlPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.primary}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="no"
              textContentType="none"
              keyboardType="url"
              returnKeyType={form.authMode === "token" ? "next" : "go"}
              onFocus={() => setFocusedField("serverUrl")}
              onBlur={() => setFocusedField((prev) => (prev === "serverUrl" ? null : prev))}
              onSubmitEditing={() => {
                if (form.authMode === "token") {
                  tokenInputRef.current?.focus();
                } else {
                  void handleConnect();
                }
              }}
              style={[
                styles.input,
                inputFont,
                {
                  color: theme.colors.foreground,
                  borderColor: serverInputBorder,
                  backgroundColor: theme.colors.background,
                  borderRadius: theme.radii.control,
                },
              ]}
            />
            <Text maxFontSizeMultiplier={caption.maxFontSizeMultiplier} style={hintStyle}>
              {t("mobile.connect.serverUrlHint")}
            </Text>
          </View>

          <View style={styles.field}>
            <Text maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier} style={labelStyle}>
              {t("mobile.connect.authModeLabel")}
            </Text>
            <MobileSegmentedControl
              options={authModeOptions}
              value={form.authMode}
              onChange={(nextMode) => setField("authMode", nextMode)}
              accessibilityLabel={t("mobile.connect.authModeLabel")}
              testID="connect-auth-mode-segmented"
            />
          </View>

          {form.authMode === "token" ? (
            <View style={styles.field}>
              <View style={styles.labelRow}>
                <KeyMinimalisticIcon size={16} color={theme.colors.mutedForeground} />
                <Text maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier} style={labelStyle}>
                  {t("mobile.connect.tokenLabel")}
                </Text>
              </View>
              <View
                style={[
                  styles.tokenInputWrap,
                  {
                    borderColor: tokenInputBorder,
                    backgroundColor: theme.colors.background,
                    borderRadius: theme.radii.control,
                  },
                ]}
              >
                <TextInput
                  ref={tokenInputRef}
                  value={form.token}
                  onChangeText={(next) => setField("token", next)}
                  placeholder={t("mobile.connect.tokenPlaceholder")}
                  placeholderTextColor={theme.colors.mutedForeground}
                  cursorColor={theme.colors.primary}
                  autoCapitalize="none"
                  autoCorrect={false}
                  autoComplete="off"
                  importantForAutofill="no"
                  textContentType="none"
                  secureTextEntry={!showToken}
                  returnKeyType="go"
                  onFocus={() => setFocusedField("token")}
                  onBlur={() => setFocusedField((prev) => (prev === "token" ? null : prev))}
                  onSubmitEditing={() => void handleConnect()}
                  style={[styles.tokenInput, inputFont, { color: theme.colors.foreground }]}
                />
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("mobile.connect.toggleTokenVisibilityAria")}
                  accessibilityState={{ checked: showToken }}
                  onPress={() => setShowToken((prev) => !prev)}
                  style={styles.tokenToggleBtn}
                >
                  {showToken ? (
                    <EyeClosedIcon size={20} color={theme.colors.mutedForeground} />
                  ) : (
                    <EyeIcon size={20} color={theme.colors.mutedForeground} />
                  )}
                </Pressable>
              </View>
              <Text maxFontSizeMultiplier={caption.maxFontSizeMultiplier} style={hintStyle}>
                {t("mobile.connect.tokenHint")}
              </Text>
            </View>
          ) : null}

          {displayedError ? (
            <View
              accessibilityRole="alert"
              style={[
                styles.errorBox,
                {
                  backgroundColor: theme.colors.destructiveSubtle,
                  borderColor: theme.colors.destructive,
                  borderRadius: theme.radii.control,
                },
              ]}
            >
              <Text
                maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier}
                style={[
                  styles.errorText,
                  {
                    color: theme.colors.destructive,
                    fontSize: bodySecondary.fontSize,
                    lineHeight: bodySecondary.lineHeight,
                  },
                ]}
              >
                {displayedError}
              </Text>
            </View>
          ) : null}

          <MobileActionButton
            variant="primary"
            minHeight={48}
            disabled={form.submitting}
            loading={form.submitting}
            label={
              form.submitting
                ? t("mobile.connect.connectingButton")
                : t("mobile.connect.connectButton")
            }
            onPress={() => void handleConnect()}
          />
        </View>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  content: {
    paddingHorizontal: 20,
    gap: 20,
    maxWidth: 520,
    width: "100%",
    alignSelf: "center",
  },
  hero: { gap: 8 },
  brandBadge: {
    alignSelf: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 6,
  },
  brandBadgeText: { fontSize: 13, lineHeight: 18, fontWeight: "700", letterSpacing: 0.3 },
  title: { fontSize: 28, lineHeight: 34, fontWeight: "700", letterSpacing: -0.4 },
  subtitle: { fontSize: 14.5, lineHeight: 20 },
  card: { borderRadius: 14, borderWidth: 1, padding: 18, gap: 18 },
  field: { gap: 8 },
  labelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  label: { fontSize: 14.5, lineHeight: 20, fontWeight: "600" },
  input: {
    borderWidth: 1,
    borderRadius: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 16,
    lineHeight: 22,
    minHeight: 48,
  },
  tokenInputWrap: {
    flexDirection: "row",
    alignItems: "center",
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 48,
    paddingLeft: 14,
    paddingRight: 2,
  },
  tokenInput: {
    flex: 1,
    paddingVertical: 12,
    fontSize: 16,
    lineHeight: 22,
  },
  tokenToggleBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
  },
  hint: { fontSize: 13, lineHeight: 18 },
  errorBox: { borderRadius: 10, borderWidth: StyleSheet.hairlineWidth, padding: 12 },
  errorText: { fontSize: 14.5, lineHeight: 20, fontWeight: "500" },
});
