import { useInkadeTranslation } from "@inkade/i18n";
import { EyeIcon } from "@solar-icons/react-native/linear/eye";
import { EyeClosedIcon } from "@solar-icons/react-native/linear/eye-closed";
import { KeyMinimalisticIcon } from "@solar-icons/react-native/linear/key-minimalistic";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import React, { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { AUTH_MODE_OPTIONS, type ConnectFormState } from "../../api/useConnectForm.ts";
import { MobileButton } from "../../components/native/index.ts";
import {
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import type { MobileAuthMode } from "../../storage/credentials.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ConnectHeroHeader } from "./ConnectHeroHeader.tsx";

export { ConnectHeroHeader };

function ConnectServerUrlField({
  value,
  authMode,
  focused,
  onChange,
  onFocus,
  onBlur,
  onSubmitNext,
}: {
  readonly value: string;
  readonly authMode: MobileAuthMode;
  readonly focused: boolean;
  readonly onChange: (next: string) => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
  readonly onSubmitNext: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { rowTitle, bodySecondary, caption } = theme.typography;

  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <ServerIcon size={16} color={theme.colors.statusIconForeground} />
        <Text
          maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier}
          style={[
            styles.label,
            {
              color: theme.colors.foreground,
              fontSize: bodySecondary.fontSize,
              lineHeight: bodySecondary.lineHeight,
            },
          ]}
        >
          {t("mobile.connect.serverUrlLabel")}
        </Text>
      </View>
      <TextInput
        value={value}
        onChangeText={onChange}
        placeholder={t("mobile.connect.serverUrlPlaceholder")}
        placeholderTextColor={theme.colors.mutedForeground}
        cursorColor={theme.colors.actionTint}
        selectionColor={theme.colors.actionTintSubtle}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        importantForAutofill="no"
        textContentType="none"
        keyboardType="url"
        returnKeyType={authMode === "token" ? "next" : "go"}
        onFocus={onFocus}
        onBlur={onBlur}
        onSubmitEditing={onSubmitNext}
        style={[
          styles.input,
          { fontSize: rowTitle.fontSize, lineHeight: rowTitle.lineHeight },
          {
            color: theme.colors.foreground,
            backgroundColor: theme.colors.subtleSurface,
            borderColor: focused ? theme.colors.actionTint : "transparent",
            borderWidth: focused ? 1.5 : 0,
            borderRadius: theme.radii.control,
          },
        ]}
      />
      <Text
        maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
        style={[
          styles.hint,
          {
            color: theme.colors.mutedForeground,
            fontSize: caption.fontSize,
            lineHeight: caption.lineHeight,
          },
        ]}
      >
        {t("mobile.connect.serverUrlHint")}
      </Text>
    </View>
  );
}

function ConnectTokenField({
  value,
  focused,
  showToken,
  tokenInputRef,
  onChange,
  onFocus,
  onBlur,
  onToggleVisibility,
  onSubmit,
}: {
  readonly value: string;
  readonly focused: boolean;
  readonly showToken: boolean;
  readonly tokenInputRef: React.RefObject<React.ComponentRef<typeof TextInput> | null>;
  readonly onChange: (next: string) => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
  readonly onToggleVisibility: () => void;
  readonly onSubmit: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { rowTitle, bodySecondary, caption } = theme.typography;

  return (
    <View style={styles.field}>
      <View style={styles.labelRow}>
        <KeyMinimalisticIcon size={16} color={theme.colors.statusIconForeground} />
        <Text
          maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier}
          style={[
            styles.label,
            {
              color: theme.colors.foreground,
              fontSize: bodySecondary.fontSize,
              lineHeight: bodySecondary.lineHeight,
            },
          ]}
        >
          {t("mobile.connect.tokenLabel")}
        </Text>
      </View>
      <View
        style={[
          styles.tokenInputWrap,
          {
            backgroundColor: theme.colors.subtleSurface,
            borderColor: focused ? theme.colors.actionTint : "transparent",
            borderWidth: focused ? 1.5 : 0,
            borderRadius: theme.radii.control,
          },
        ]}
      >
        <TextInput
          ref={tokenInputRef}
          value={value}
          onChangeText={onChange}
          placeholder={t("mobile.connect.tokenPlaceholder")}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          selectionColor={theme.colors.actionTintSubtle}
          autoCapitalize="none"
          autoCorrect={false}
          autoComplete="off"
          importantForAutofill="no"
          textContentType="none"
          secureTextEntry={!showToken}
          returnKeyType="go"
          onFocus={onFocus}
          onBlur={onBlur}
          onSubmitEditing={onSubmit}
          style={[
            styles.tokenInput,
            { fontSize: rowTitle.fontSize, lineHeight: rowTitle.lineHeight },
            { color: theme.colors.foreground },
          ]}
        />
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mobile.connect.toggleTokenVisibilityAria")}
          accessibilityState={{ checked: showToken }}
          onPress={onToggleVisibility}
          style={styles.tokenToggleBtn}
        >
          {showToken ? (
            <EyeClosedIcon size={20} color={theme.colors.statusIconForeground} />
          ) : (
            <EyeIcon size={20} color={theme.colors.statusIconForeground} />
          )}
        </Pressable>
      </View>
      <Text
        maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
        style={[
          styles.hint,
          {
            color: theme.colors.mutedForeground,
            fontSize: caption.fontSize,
            lineHeight: caption.lineHeight,
          },
        ]}
      >
        {t("mobile.connect.tokenHint")}
      </Text>
    </View>
  );
}

export interface ConnectFormFieldsProps {
  readonly form: ConnectFormState;
  readonly displayedError: string | null;
  readonly clipboardServerUrl: string | null;
  readonly onApplyClipboardServerUrl: () => void;
  readonly onSetField: <K extends keyof ConnectFormState>(key: K, value: ConnectFormState[K]) => void;
  readonly onSubmit: () => void;
}

export function ConnectFormFields({
  form,
  displayedError,
  clipboardServerUrl,
  onApplyClipboardServerUrl,
  onSetField,
  onSubmit,
}: ConnectFormFieldsProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const [focusedField, setFocusedField] = useState<"serverUrl" | "token" | null>(null);
  const [showToken, setShowToken] = useState(false);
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

  const { bodySecondary, caption } = theme.typography;
  const labelStyle = [
    styles.label,
    {
      color: theme.colors.foreground,
      fontSize: bodySecondary.fontSize,
      lineHeight: bodySecondary.lineHeight,
    },
  ];

  return (
    <View style={styles.formStack}>
      <ConnectServerUrlField
        value={form.serverUrl}
        authMode={form.authMode}
        focused={focusedField === "serverUrl"}
        onChange={(next) => onSetField("serverUrl", next)}
        onFocus={() => setFocusedField("serverUrl")}
        onBlur={() => setFocusedField((prev) => (prev === "serverUrl" ? null : prev))}
        onSubmitNext={() => {
          if (form.authMode === "token") tokenInputRef.current?.focus();
          else onSubmit();
        }}
      />

      {clipboardServerUrl ? (
        <Pressable
          accessibilityRole="button"
          testID="connect-clipboard-url-banner"
          onPress={onApplyClipboardServerUrl}
          style={[
            styles.clipboardBanner,
            {
              backgroundColor: theme.colors.subtleSurface,
              borderColor: theme.colors.actionTintSubtle,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <Text
            maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
            style={[
              styles.clipboardBannerText,
              {
                color: theme.colors.foreground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.clipboardUrlBanner", { url: clipboardServerUrl })}
          </Text>
          <Text
            maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
            style={[
              styles.clipboardBannerAction,
              {
                color: theme.colors.actionTint,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.clipboardUrlApply")}
          </Text>
        </Pressable>
      ) : null}

      <View style={styles.field}>
        <Text maxFontSizeMultiplier={bodySecondary.maxFontSizeMultiplier} style={labelStyle}>
          {t("mobile.connect.authModeLabel")}
        </Text>
        <MobileSegmentedControl
          variant="pill"
          options={authModeOptions}
          value={form.authMode}
          onChange={(nextMode) => onSetField("authMode", nextMode)}
          accessibilityLabel={t("mobile.connect.authModeLabel")}
          testID="connect-auth-mode-segmented"
        />
      </View>

      {form.authMode === "token" ? (
        <ConnectTokenField
          value={form.token}
          focused={focusedField === "token"}
          showToken={showToken}
          tokenInputRef={tokenInputRef}
          onChange={(next) => onSetField("token", next)}
          onFocus={() => setFocusedField("token")}
          onBlur={() => setFocusedField((prev) => (prev === "token" ? null : prev))}
          onToggleVisibility={() => setShowToken((prev) => !prev)}
          onSubmit={onSubmit}
        />
      ) : null}

      {displayedError ? (
        <View
          accessibilityRole="alert"
          style={[
            styles.errorBox,
            { backgroundColor: theme.colors.destructiveSubtle, borderRadius: theme.radii.control },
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
          <Text
            testID="connect-error-recovery-hint"
            maxFontSizeMultiplier={caption.maxFontSizeMultiplier}
            style={[
              styles.errorRecoveryHint,
              {
                color: theme.colors.mutedForeground,
                fontSize: caption.fontSize,
                lineHeight: caption.lineHeight,
              },
            ]}
          >
            {t("mobile.connect.errorRecoveryHint")}
          </Text>
        </View>
      ) : null}

      <View style={styles.ctaWrap}>
        <MobileButton
          variant="primary"
          size="lg"
          minHeight={48}
          disabled={form.submitting}
          loading={form.submitting}
          label={
            form.submitting
              ? t("mobile.connect.connectingButton")
              : t("mobile.connect.connectButton")
          }
          onPress={onSubmit}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  formStack: { gap: 20 },
  field: { gap: 8 },
  labelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  label: { fontSize: 14.5, lineHeight: 20, fontWeight: "600" },
  input: {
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
    borderRadius: 10,
    minHeight: 48,
    paddingLeft: 14,
    paddingRight: 2,
  },
  tokenInput: { flex: 1, paddingVertical: 12, fontSize: 16, lineHeight: 22 },
  tokenToggleBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 8,
  },
  hint: { fontSize: 13, lineHeight: 18 },
  clipboardBanner: {
    borderRadius: 10,
    borderWidth: 1,
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 4,
  },
  clipboardBannerText: { fontSize: 13, lineHeight: 18 },
  clipboardBannerAction: { fontSize: 13, lineHeight: 18, fontWeight: "600" },
  errorBox: { borderRadius: 10, padding: 12 },
  errorText: { fontSize: 14.5, lineHeight: 20, fontWeight: "500" },
  errorRecoveryHint: { marginTop: 6, fontSize: 13, lineHeight: 18 },
  ctaWrap: { paddingTop: 4 },
});
