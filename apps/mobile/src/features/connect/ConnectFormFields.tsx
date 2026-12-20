import { useInkadeTranslation } from "@inkade/i18n";
import { EyeIcon } from "@solar-icons/react-native/linear/eye";
import { EyeClosedIcon } from "@solar-icons/react-native/linear/eye-closed";
import { KeyMinimalisticIcon } from "@solar-icons/react-native/linear/key-minimalistic";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import React, { useMemo, useRef, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { AUTH_MODE_OPTIONS, type ConnectFormState } from "../../api/useConnectForm.ts";
import {
  MobileButton,
  MobileInput,
  MobileSegmentedControl,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import type { MobileAuthMode } from "../../storage/credentials.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ConnectHeroHeader } from "./ConnectHeroHeader.tsx";

export { ConnectHeroHeader };

type ConnectInputRefTarget =
  React.ComponentProps<typeof MobileInput>["inputRef"] extends React.Ref<infer T> | undefined
    ? T
    : never;

function ConnectServerUrlField({
  value,
  authMode,
  onChange,
  onSubmitNext,
}: {
  readonly value: string;
  readonly authMode: MobileAuthMode;
  readonly onChange: (next: string) => void;
  readonly onSubmitNext: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { bodySecondary, caption } = theme.typography;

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
      <MobileInput
        testID="connect-server-url-input"
        value={value}
        onChangeText={onChange}
        placeholder={t("mobile.connect.serverUrlPlaceholder")}
        accessibilityLabel={t("mobile.connect.serverUrlLabel")}
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="url"
        returnKeyType={authMode === "token" ? "next" : "go"}
        onSubmitEditing={onSubmitNext}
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
  showToken,
  tokenInputRef,
  onChange,
  onToggleVisibility,
  onSubmit,
}: {
  readonly value: string;
  readonly showToken: boolean;
  readonly tokenInputRef: React.RefObject<ConnectInputRefTarget | null>;
  readonly onChange: (next: string) => void;
  readonly onToggleVisibility: () => void;
  readonly onSubmit: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { bodySecondary, caption } = theme.typography;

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
      <MobileInput
        testID="connect-token-input"
        inputRef={tokenInputRef}
        value={value}
        onChangeText={onChange}
        placeholder={t("mobile.connect.tokenPlaceholder")}
        accessibilityLabel={t("mobile.connect.tokenLabel")}
        autoCapitalize="none"
        autoCorrect={false}
        secureTextEntry={!showToken}
        returnKeyType="go"
        onSubmitEditing={onSubmit}
        trailing={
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
        }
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
  const [showToken, setShowToken] = useState(false);
  const tokenInputRef = useRef<ConnectInputRefTarget | null>(null);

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
        onChange={(next) => onSetField("serverUrl", next)}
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
          showToken={showToken}
          tokenInputRef={tokenInputRef}
          onChange={(next) => onSetField("token", next)}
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
          testID="connect-submit-btn"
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
  tokenToggleBtn: {
    minWidth: 44,
    minHeight: 44,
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
