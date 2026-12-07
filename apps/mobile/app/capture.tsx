import { useInkadeTranslation } from "@inkade/i18n";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { router, useLocalSearchParams } from "expo-router";
import React, { useEffect, useState } from "react";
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
import { useCaptureSubmission } from "../src/capture/useCaptureSubmission.ts";
import { MobileActionButton, MobileModalHeader } from "../src/components/MobileShellPrimitives.tsx";
import { SpacePickerChips } from "../src/components/SpacePickerChips.tsx";
import { CAPTURE_TARGETS, type CaptureTarget } from "../src/lib/capture-intent.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

const TARGET_LABEL_KEYS: Readonly<
  Record<
    CaptureTarget,
    "mobile.capture.targetDaily" | "mobile.capture.targetInbox" | "mobile.capture.targetClipUrl"
  >
> = {
  daily: "mobile.capture.targetDaily",
  inbox: "mobile.capture.targetInbox",
  clip: "mobile.capture.targetClipUrl",
};

export default function CaptureModalScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const [focusedField, setFocusedField] = useState<"url" | "content" | "title" | "tags" | null>(
    null,
  );

  useEffect(() => {
    if (connection.status === "unconfigured" || connection.status === "error") {
      router.replace("/connect");
    }
  }, [connection.status]);

  const dismissCapture = (): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/web");
    }
  };
  const params = useLocalSearchParams<{
    target?: string;
    url?: string;
    text?: string;
    title?: string;
    spaceId?: string;
  }>();

  const {
    form,
    setField,
    selectTarget,
    clipboardUrl,
    applyClipboardUrl,
    visibleSpaces,
    defaultSpaceId,
    setSelectedSpaceId,
    submitting,
    hasIncomingUrl,
    hasIncomingText,
    handleSubmit,
  } = useCaptureSubmission({
    target: typeof params.target === "string" ? params.target : undefined,
    url: typeof params.url === "string" ? params.url : undefined,
    text: typeof params.text === "string" ? params.text : undefined,
    title: typeof params.title === "string" ? params.title : undefined,
    spaceId: typeof params.spaceId === "string" ? params.spaceId : undefined,
  });

  const activeSegmentBg = theme.isDark ? theme.colors.popover : theme.colors.card;
  const resolveInputStyle = (field: "url" | "content" | "title" | "tags") => ({
    color: theme.colors.foreground,
    backgroundColor: theme.colors.card,
    borderColor: focusedField === field ? theme.colors.primary : theme.colors.input,
  });

  return (
    <KeyboardAvoidingView
      style={[
        styles.container,
        { backgroundColor: theme.colors.ground, paddingBottom: keyboardInset },
      ]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <MobileModalHeader
        title={t("mobile.capture.title")}
        subtitle={t("mobile.capture.subtitle")}
        onClose={dismissCapture}
      />

      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scrollContent,
          { paddingBottom: 20 },
        ]}
      >
        {!isOnline ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.offlineBanner,
              {
                backgroundColor: theme.colors.warningSubtle,
                borderColor: theme.colors.border,
              },
            ]}
          >
            <CloudOffIcon size={15} color={theme.colors.warning} />
            <Text style={[styles.offlineBannerText, { color: theme.colors.warning }]}>
              {t("mobile.capture.offlineBadge")}
            </Text>
          </View>
        ) : null}

        {clipboardUrl && form.target !== "clip" ? (
          <Pressable
            accessibilityRole="button"
            onPress={applyClipboardUrl}
            style={[
              styles.clipDetectCard,
              { backgroundColor: theme.colors.muted, borderColor: theme.colors.border },
            ]}
          >
            <LinkIcon size={16} color={theme.colors.mutedForeground} />
            <View style={styles.clipDetectBody}>
              <Text style={[styles.clipDetectTitle, { color: theme.colors.foreground }]}>
                {t("mobile.capture.clipUrlAction")}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.clipDetectUrl, { color: theme.colors.mutedForeground }]}
              >
                {clipboardUrl}
              </Text>
            </View>
          </Pressable>
        ) : null}

        <View style={styles.field}>
          <Text style={[styles.label, { color: theme.colors.foreground }]}>
            {t("mobile.capture.targetLabel")}
          </Text>
          <View
            accessibilityRole="tablist"
            style={[styles.segmentRow, { backgroundColor: theme.colors.muted }]}
          >
            {CAPTURE_TARGETS.map((key) => {
              const active = form.target === key;
              return (
                <Pressable
                  key={key}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  onPress={() => selectTarget(key)}
                  style={[
                    styles.targetBtn,
                    active
                      ? { backgroundColor: activeSegmentBg, borderColor: theme.colors.input }
                      : { backgroundColor: "transparent", borderColor: "transparent" },
                  ]}
                >
                  <Text
                    style={[
                      styles.targetText,
                      { color: active ? theme.colors.foreground : theme.colors.mutedForeground },
                    ]}
                  >
                    {t(TARGET_LABEL_KEYS[key])}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        {form.target !== "daily" ? (
          <SpacePickerChips
            spaces={visibleSpaces}
            selectedSpaceId={defaultSpaceId}
            onSelect={setSelectedSpaceId}
          />
        ) : null}

        {form.target === "clip" ? (
          <View style={styles.field}>
            <Text style={[styles.label, { color: theme.colors.foreground }]}>
              {t("mobile.capture.urlLabel")}
            </Text>
            <TextInput
              value={form.url}
              onChangeText={(next) => setField("url", next)}
              placeholder={t("mobile.capture.urlPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.primary}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              onFocus={() => setFocusedField("url")}
              onBlur={() => setFocusedField((prev) => (prev === "url" ? null : prev))}
              style={[styles.input, resolveInputStyle("url")]}
            />
          </View>
        ) : (
          <View style={styles.field}>
            <Text style={[styles.label, { color: theme.colors.foreground }]}>
              {t("mobile.capture.contentLabel")}
            </Text>
            <TextInput
              value={form.content}
              onChangeText={(next) => setField("content", next)}
              placeholder={t("mobile.capture.contentPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.primary}
              multiline
              autoFocus={!hasIncomingUrl && !hasIncomingText}
              onFocus={() => setFocusedField("content")}
              onBlur={() => setFocusedField((prev) => (prev === "content" ? null : prev))}
              style={[styles.textarea, resolveInputStyle("content")]}
            />
          </View>
        )}

        {form.target !== "daily" ? (
          <View style={styles.field}>
            <Text style={[styles.label, { color: theme.colors.foreground }]}>
              {t("mobile.capture.titleLabel")}
            </Text>
            <TextInput
              value={form.title}
              onChangeText={(next) => setField("title", next)}
              placeholder={t("mobile.capture.titlePlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.primary}
              onFocus={() => setFocusedField("title")}
              onBlur={() => setFocusedField((prev) => (prev === "title" ? null : prev))}
              style={[styles.input, resolveInputStyle("title")]}
            />
          </View>
        ) : null}

        <View style={styles.field}>
          <Text style={[styles.label, { color: theme.colors.foreground }]}>
            {t("mobile.capture.tagsLabel")}
          </Text>
          <TextInput
            value={form.tagsRaw}
            onChangeText={(next) => setField("tagsRaw", next)}
            placeholder={t("mobile.capture.tagsPlaceholder")}
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.primary}
            autoCapitalize="none"
            returnKeyType="done"
            onFocus={() => setFocusedField("tags")}
            onBlur={() => setFocusedField((prev) => (prev === "tags" ? null : prev))}
            onSubmitEditing={() => void handleSubmit()}
            style={[styles.input, resolveInputStyle("tags")]}
          />
        </View>
      </ScrollView>

      <View
        style={[
          styles.stickyFooter,
          {
            backgroundColor: theme.colors.ground,
            borderTopColor: theme.colors.border,
            // shortcut: Android reports an IME height up to ~4dp shorter than the real frame;
            // keep an extra 12dp below the CTA so edge-to-edge keyboards never cover it.
            paddingBottom: keyboardInset > 0 ? 24 : Math.max(insets.bottom, 16),
          },
        ]}
      >
        <MobileActionButton
          variant="primary"
          minHeight={48}
          disabled={submitting || connection.status !== "connected"}
          loading={submitting}
          label={submitting ? t("mobile.capture.submittingBtn") : t("mobile.capture.submitBtn")}
          onPress={() => void handleSubmit()}
        />
      </View>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  scrollContent: { padding: 16, gap: 16 },
  stickyFooter: {
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 16,
    paddingTop: 12,
  },
  offlineBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: 8,
    borderWidth: 1,
  },
  offlineBannerText: {
    flex: 1,
    fontSize: 13,
    fontWeight: "600",
  },
  clipDetectCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
    borderRadius: 8,
    borderWidth: 1,
  },
  clipDetectBody: { flex: 1, gap: 2 },
  clipDetectTitle: { fontSize: 13.5, fontWeight: "700" },
  clipDetectUrl: { fontSize: 12 },
  field: { gap: 8 },
  label: { fontSize: 13.5, fontWeight: "600" },
  segmentRow: {
    flexDirection: "row",
    borderRadius: 8,
    padding: 3,
    gap: 4,
  },
  targetBtn: {
    flex: 1,
    minHeight: 46,
    alignItems: "center",
    justifyContent: "center",
    paddingVertical: 9,
    paddingHorizontal: 8,
    borderRadius: 6,
    borderWidth: 1,
  },
  targetText: { fontSize: 12.5, fontWeight: "600" },
  input: {
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 13,
    paddingVertical: 11,
    fontSize: 15,
    minHeight: 46,
  },
  textarea: {
    minHeight: 130,
    maxHeight: 240,
    borderWidth: 1,
    borderRadius: 8,
    paddingHorizontal: 13,
    paddingVertical: 12,
    fontSize: 15.5,
    lineHeight: 22,
    textAlignVertical: "top",
  },
});
