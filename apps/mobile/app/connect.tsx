import { useInkadeTranslation } from "@inkade/i18n";
import { KeyMinimalisticIcon } from "@solar-icons/react-native/linear/key-minimalistic";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import React from "react";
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
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function ConnectScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const { form, setField, displayedError, handleConnect } = useConnectForm();

  const inputThemeStyle = {
    color: theme.colors.foreground,
    borderColor: theme.colors.input,
    backgroundColor: theme.colors.background,
  };

  return (
    <KeyboardAvoidingView
      style={[styles.flex, { backgroundColor: theme.colors.ground }]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          {
            paddingTop: Math.max(insets.top, 24) + 20,
            paddingBottom: Math.max(insets.bottom, 24) + 24,
          },
        ]}
      >
        <View style={styles.hero}>
          <View style={[styles.brandBadge, { backgroundColor: theme.colors.primary }]}>
            <Text style={[styles.brandBadgeText, { color: theme.colors.onPrimary }]}>
              {t("common.appName")}
            </Text>
          </View>
          <Text style={[styles.title, { color: theme.colors.foreground }]}>
            {t("mobile.connect.title")}
          </Text>
          <Text style={[styles.subtitle, { color: theme.colors.mutedForeground }]}>
            {t("mobile.connect.subtitle")}
          </Text>
        </View>

        <View
          style={[
            styles.card,
            { backgroundColor: theme.colors.card, borderColor: theme.colors.border },
          ]}
        >
          <View style={styles.field}>
            <View style={styles.labelRow}>
              <ServerIcon size={15} color={theme.colors.mutedForeground} />
              <Text style={[styles.label, { color: theme.colors.foreground }]}>
                {t("mobile.connect.serverUrlLabel")}
              </Text>
            </View>
            <TextInput
              value={form.serverUrl}
              onChangeText={(next) => setField("serverUrl", next)}
              placeholder={t("mobile.connect.serverUrlPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              autoCapitalize="none"
              autoCorrect={false}
              autoComplete="off"
              importantForAutofill="noExcludeDescendants"
              textContentType="none"
              keyboardType="url"
              style={[styles.input, inputThemeStyle]}
            />
            <Text style={[styles.hint, { color: theme.colors.mutedForeground }]}>
              {t("mobile.connect.serverUrlHint")}
            </Text>
          </View>

          <View style={styles.field}>
            <Text style={[styles.label, { color: theme.colors.foreground }]}>
              {t("mobile.connect.authModeLabel")}
            </Text>
            <View style={[styles.segmentWrap, { backgroundColor: theme.colors.muted }]}>
              {AUTH_MODE_OPTIONS.map((opt) => {
                const active = form.authMode === opt.mode;
                return (
                  <Pressable
                    key={opt.mode}
                    accessibilityRole="button"
                    onPress={() => setField("authMode", opt.mode)}
                    style={[
                      styles.segmentBtn,
                      active
                        ? { backgroundColor: theme.colors.card, borderColor: theme.colors.border }
                        : { borderColor: "transparent" },
                    ]}
                  >
                    <Text
                      style={[
                        styles.segmentText,
                        { color: active ? theme.colors.foreground : theme.colors.mutedForeground },
                      ]}
                    >
                      {t(opt.labelKey)}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          {form.authMode === "token" ? (
            <View style={styles.field}>
              <View style={styles.labelRow}>
                <KeyMinimalisticIcon size={15} color={theme.colors.mutedForeground} />
                <Text style={[styles.label, { color: theme.colors.foreground }]}>
                  {t("mobile.connect.tokenLabel")}
                </Text>
              </View>
              <TextInput
                value={form.token}
                onChangeText={(next) => setField("token", next)}
                placeholder={t("mobile.connect.tokenPlaceholder")}
                placeholderTextColor={theme.colors.mutedForeground}
                autoCapitalize="none"
                autoCorrect={false}
                autoComplete="off"
                importantForAutofill="noExcludeDescendants"
                textContentType="none"
                secureTextEntry={Platform.OS === "ios"}
                style={[styles.input, inputThemeStyle]}
              />
              <Text style={[styles.hint, { color: theme.colors.mutedForeground }]}>
                {t("mobile.connect.tokenHint")}
              </Text>
            </View>
          ) : null}

          {displayedError ? (
            <View style={[styles.errorBox, { backgroundColor: theme.colors.destructiveSubtle }]}>
              <Text style={[styles.errorText, { color: theme.colors.destructive }]}>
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
  brandBadgeText: { fontSize: 12.5, fontWeight: "700", letterSpacing: 0.3 },
  title: { fontSize: 25, fontWeight: "700", letterSpacing: -0.4 },
  subtitle: { fontSize: 14, lineHeight: 20 },
  card: { borderRadius: 8, borderWidth: 1, padding: 18, gap: 18 },
  field: { gap: 8 },
  labelRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  label: { fontSize: 14, fontWeight: "600" },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 14,
    paddingVertical: 12,
    fontSize: 15,
  },
  hint: { fontSize: 12.5, lineHeight: 18 },
  segmentWrap: { flexDirection: "row", borderRadius: 8, padding: 3, gap: 4 },
  segmentBtn: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 9,
    borderRadius: 6,
    borderWidth: 1,
  },
  segmentText: { fontSize: 13, fontWeight: "600" },
  errorBox: { borderRadius: 6, padding: 12 },
  errorText: { fontSize: 13, lineHeight: 18, fontWeight: "500" },
});
