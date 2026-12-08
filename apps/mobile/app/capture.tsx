import { useInkadeTranslation } from "@inkade/i18n";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { Microphone2Icon } from "@solar-icons/react-native/linear/microphone-2";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useCaptureSubmission } from "../src/capture/useCaptureSubmission.ts";
import { SpacePickerChips } from "../src/components/SpacePickerChips.tsx";
import {
  MobileChip,
  NativeGlassCanvasHost,
  NativeGlassSurface,
  NativeRichText,
} from "../src/components/native/index.ts";
import { useActiveKeyboardHeight } from "../src/editor/useActiveKeyboardHeight.ts";
import {
  CaptureAccessoryToolbar,
  type CaptureToolbarCommand,
} from "../src/features/capture/CaptureAccessoryToolbar.tsx";
import { CaptureTriggerBar } from "../src/features/capture/CaptureTriggerBar.tsx";
import { KeyboardStickyAdapter } from "../src/features/capture/KeyboardStickyAdapter.tsx";
import {
  applyMarkdownInlineWrap,
  applyTriggerSuggestion,
  detectCaptureTrigger,
  insertBlockquoteLine,
  insertChecklistLine,
  insertTriggerPrefix,
  insertVoiceTranscriptToggle,
  type CaptureEditResult,
  type CaptureSelection,
} from "../src/features/capture/capture-helpers.ts";
import { CAPTURE_TARGETS, type CaptureTarget } from "../src/lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../src/lib/haptics.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../src/theme/tokens.ts";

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

function resolveNextCaptureTarget(current: CaptureTarget): CaptureTarget {
  const index = CAPTURE_TARGETS.indexOf(current);
  const nextIndex = index >= 0 ? (index + 1) % CAPTURE_TARGETS.length : 0;
  return CAPTURE_TARGETS[nextIndex] ?? "daily";
}

export default function CaptureModalScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const params = useLocalSearchParams<{
    target?: string;
    url?: string;
    text?: string;
    title?: string;
    spaceId?: string;
    voice?: string;
  }>();

  const isVoiceMode = params.voice === "1" || params.voice === "true";

  const [isPreview, setIsPreview] = useState(false);
  const [optionsExpanded, setOptionsExpanded] = useState(false);
  const [selection, setSelection] = useState<CaptureSelection>({ start: 0, end: 0 });
  const [triggerDismissedAt, setTriggerDismissedAt] = useState<number | null>(null);
  const contentInputRef = useRef<React.ComponentRef<typeof TextInput> | null>(null);
  const didAutoFocusRef = useRef(false);
  const keyboardHeight = useActiveKeyboardHeight();

  useEffect(() => {
    if (connection.status === "unconfigured" || connection.status === "error") {
      router.replace("/connect");
    }
  }, [connection.status]);

  const dismissCapture = useCallback((): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/daily");
    }
  }, []);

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

  const shouldAutoFocusContent = form.target !== "clip" && !isPreview && !hasIncomingUrl && !hasIncomingText;

  useEffect(() => {
    if (!shouldAutoFocusContent || didAutoFocusRef.current) return;
    didAutoFocusRef.current = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const rafId = requestAnimationFrame(() => {
      timer = setTimeout(() => {
        contentInputRef.current?.focus();
      }, 120);
    });
    return () => {
      cancelAnimationFrame(rafId);
      if (timer !== null) {
        clearTimeout(timer);
      }
    };
  }, [shouldAutoFocusContent]);

  const activeTrigger = useMemo(() => {
    if (isPreview || form.target === "clip") return null;
    const match = detectCaptureTrigger(form.content, selection.end);
    if (!match) return null;
    if (triggerDismissedAt !== null && match.rangeFrom === triggerDismissedAt) {
      return null;
    }
    return match;
  }, [form.content, form.target, isPreview, selection.end, triggerDismissedAt]);

  const applyEditResult = useCallback(
    (result: CaptureEditResult): void => {
      setField("content", result.text);
      setSelection(result.selection);
      setTriggerDismissedAt(null);
      contentInputRef.current?.focus();
    },
    [setField],
  );

  const handleToolbarCommand = useCallback(
    (command: CaptureToolbarCommand): void => {
      switch (command) {
        case "bold":
          applyEditResult(applyMarkdownInlineWrap(form.content, selection, "**"));
          return;
        case "italic":
          applyEditResult(applyMarkdownInlineWrap(form.content, selection, "*"));
          return;
        case "checklist":
          applyEditResult(insertChecklistLine(form.content, selection));
          return;
        case "blockquote":
          applyEditResult(insertBlockquoteLine(form.content, selection));
          return;
        case "wikilink":
          applyEditResult(insertTriggerPrefix(form.content, selection, "[["));
          return;
        case "tag":
          applyEditResult(insertTriggerPrefix(form.content, selection, "#"));
          return;
        case "voiceToggle":
          applyEditResult(
            insertVoiceTranscriptToggle(
              form.content,
              selection,
              t("mobile.capture.voiceTranscript"),
            ),
          );
          return;
      }
    },
    [applyEditResult, form.content, selection, t],
  );

  const handleSelectTriggerSuggestion = useCallback(
    (value: string): void => {
      if (!activeTrigger) return;
      applyEditResult(applyTriggerSuggestion(form.content, activeTrigger, value));
    },
    [activeTrigger, applyEditResult, form.content],
  );

  const canSave =
    !submitting &&
    connection.status === "connected" &&
    (form.target === "clip" ? form.url.trim().length > 0 : form.content.trim().length > 0);

  const selectedSpace = useMemo(
    () => visibleSpaces.find((sp) => sp.id === defaultSpaceId) ?? null,
    [defaultSpaceId, visibleSpaces],
  );

  const handleSelectCaptureTarget = useCallback(
    (key: CaptureTarget): void => {
      setIsPreview(false);
      if (key === "daily") {
        setOptionsExpanded(false);
      }
      selectTarget(key);
    },
    [selectTarget],
  );

  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;
  const submitCircleRadius = theme.radii.pill === 0 ? 0 : 20;
  let scrollPaddingBottom = Math.max(insets.bottom, 16) + 124;
  if (form.target === "clip") {
    scrollPaddingBottom = Math.max(insets.bottom, 16) + 28;
  } else if (keyboardHeight > 0) {
    scrollPaddingBottom = keyboardHeight + 132;
  }

  const bottomStickyOverlay: React.ReactNode =
    form.target !== "clip" ? (
      <View pointerEvents="box-none" style={styles.floatingBottomOverlay}>
        <KeyboardStickyAdapter offset={{ closed: 0, opened: insets.bottom }}>
          <View
            pointerEvents="box-none"
            style={{
              paddingBottom: insets.bottom,
            }}
          >
            <CaptureTriggerBar
              trigger={activeTrigger}
              onSelectValue={handleSelectTriggerSuggestion}
              onDismiss={() => {
                if (activeTrigger) {
                  setTriggerDismissedAt(activeTrigger.rangeFrom);
                }
              }}
            />
            <CaptureAccessoryToolbar
              target={form.target}
              selectedSpaceName={selectedSpace?.name}
              selectedSpaceColor={resolveSpaceColor(selectedSpace?.color)}
              optionsExpanded={optionsExpanded}
              isPreview={isPreview}
              onSelectTarget={handleSelectCaptureTarget}
              onToggleSpaceOptions={() => setOptionsExpanded((prev) => !prev)}
              onCommand={handleToolbarCommand}
              onTogglePreview={() => setIsPreview((prev) => !prev)}
            />
          </View>
        </KeyboardStickyAdapter>
      </View>
    ) : null;

  return (
    <NativeGlassCanvasHost
      style={[styles.container, { backgroundColor: theme.colors.canvas }]}
      overlay={bottomStickyOverlay}
    >
      <View
        style={[
          styles.header,
          {
            paddingTop: Math.max(insets.top + 8, 14),
            backgroundColor: theme.colors.canvas,
          },
        ]}
      >
        <Pressable
          testID="capture-cancel-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.cancel")}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            dismissCapture();
          }}
          style={({ pressed }) => [
            styles.topCircleTouchLeft,
            pressed
              ? {
                  opacity: 0.82,
                  transform: [{ scale: pressScale }],
                }
              : undefined,
          ]}
        >
          <NativeGlassSurface borderRadius={20} interactive style={styles.topCircleGlass}>
            <CloseIcon size={18} color={theme.colors.foreground} />
          </NativeGlassSurface>
        </Pressable>

        <View style={styles.headerCenter}>
          <Pressable
            testID="capture-target-switcher-btn"
            accessibilityRole="button"
            accessibilityLabel={`${t("mobile.capture.targetLabel")}: ${t(TARGET_LABEL_KEYS[form.target])}`}
            onPress={() => handleSelectCaptureTarget(resolveNextCaptureTarget(form.target))}
            style={({ pressed }) => [
              styles.destPillTouchWrap,
              pressed
                ? {
                    opacity: 0.82,
                    transform: [{ scale: pressScale }],
                  }
                : undefined,
            ]}
          >
            <NativeGlassSurface borderRadius={18} interactive style={styles.destPillGlass}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.2}
                style={[styles.destPillText, { color: theme.colors.foreground }]}
              >
                {t(TARGET_LABEL_KEYS[form.target])}
              </Text>
              <AltArrowDownIcon size={14} color={theme.colors.mutedForeground} />
            </NativeGlassSurface>
          </Pressable>
        </View>

        <Pressable
          testID="capture-submit-btn"
          accessibilityRole="button"
          accessibilityLabel={
            submitting ? t("mobile.capture.submittingBtn") : t("mobile.capture.submitBtn")
          }
          accessibilityState={{ disabled: !canSave }}
          disabled={!canSave}
          onPress={() => void handleSubmit()}
          style={({ pressed }) => [
            styles.topCircleTouchRight,
            pressed && canSave ? { transform: [{ scale: pressScale }] } : undefined,
          ]}
        >
          {({ pressed }) => (
            <View
              style={[
                styles.submitCircleBtn,
                {
                  backgroundColor: canSave ? theme.colors.actionTint : theme.colors.subtleSurface,
                  borderColor: canSave ? "transparent" : theme.colors.surfaceRim,
                  borderWidth: canSave ? 0 : StyleSheet.hairlineWidth,
                  borderRadius: submitCircleRadius,
                  opacity: pressed && canSave ? 0.86 : 1,
                },
              ]}
            >
              {submitting ? (
                <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
              ) : (
                <ArrowUpIcon
                  size={19}
                  color={canSave ? theme.colors.actionTintOnSolid : theme.colors.mutedForeground}
                />
              )}
            </View>
          )}
        </Pressable>
      </View>

      {form.target === "clip" ? (
        <View
          accessibilityLabel={t("mobile.capture.targetLabel")}
          style={[
            styles.chipsBar,
            {
              backgroundColor: theme.colors.canvas,
            },
          ]}
        >
          <ScrollView
            horizontal
            keyboardShouldPersistTaps="handled"
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.chipsScroll}
          >
            {CAPTURE_TARGETS.map((key) => (
              <MobileChip
                key={key}
                testID={`capture-dock-target-${key}`}
                label={t(TARGET_LABEL_KEYS[key])}
                selected={form.target === key}
                onPress={() => handleSelectCaptureTarget(key)}
              />
            ))}

            <MobileChip
              testID="capture-dock-space-pill"
              dotColor={resolveSpaceColor(selectedSpace?.color)}
              label={selectedSpace?.name ?? t("mobile.capture.spaceLabel")}
              selected={optionsExpanded}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                setOptionsExpanded((prev) => !prev);
              }}
            />
          </ScrollView>
        </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingBottom: scrollPaddingBottom,
          },
        ]}
      >
        {!isOnline ? (
          <View
            accessibilityRole="alert"
            style={[
              styles.noticeBanner,
              {
                backgroundColor: theme.colors.warningSubtle,
                borderColor: theme.colors.surfaceRim,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <CloudOffIcon size={16} color={theme.colors.warning} />
            <Text style={[styles.noticeText, { color: theme.colors.warning }]}>
              {t("mobile.capture.offlineBadge")}
            </Text>
          </View>
        ) : null}

        {isVoiceMode && form.target !== "clip" ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.capture.voiceTranscript")}
            onPress={() => handleToolbarCommand("voiceToggle")}
            style={({ pressed }) => [
              styles.noticeBanner,
              {
                backgroundColor: theme.colors.actionTintSubtle,
                borderColor: theme.colors.surfaceRim,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.82 : 1,
                transform: [{ scale: pressed ? pressScale : 1 }],
              },
            ]}
          >
            <Microphone2Icon size={17} color={theme.colors.actionTint} />
            <Text style={[styles.noticeText, { color: theme.colors.actionTint }]}>
              {t("mobile.capture.voiceHint")}
            </Text>
          </Pressable>
        ) : null}

        {clipboardUrl && form.target !== "clip" ? (
          <Pressable
            accessibilityRole="button"
            onPress={applyClipboardUrl}
            style={({ pressed }) => [
              styles.clipDetectCard,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderColor: theme.colors.surfaceRim,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.82 : 1,
                transform: [{ scale: pressed ? pressScale : 1 }],
              },
            ]}
          >
            <LinkIcon size={16} color={theme.colors.actionTint} />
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

        {optionsExpanded ? (
          <View
            style={[
              styles.optionsCard,
              {
                backgroundColor: theme.colors.subtleSurface,
                borderColor: theme.colors.surfaceRim,
                borderWidth: StyleSheet.hairlineWidth,
                borderRadius: theme.radii.card,
              },
            ]}
          >
            {form.target !== "daily" ? (
              <SpacePickerChips
                spaces={visibleSpaces}
                selectedSpaceId={defaultSpaceId}
                onSelect={setSelectedSpaceId}
              />
            ) : null}

            {form.target === "clip" ? (
              <View style={styles.field}>
                <Text style={[styles.fieldLabel, { color: theme.colors.mutedForeground }]}>
                  {t("mobile.capture.titleLabel")}
                </Text>
                <TextInput
                  value={form.title}
                  onChangeText={(next) => setField("title", next)}
                  placeholder={t("mobile.capture.titlePlaceholder")}
                  placeholderTextColor={theme.colors.mutedForeground}
                  cursorColor={theme.colors.actionTint}
                  keyboardAppearance={theme.isDark ? "dark" : "light"}
                  style={[
                    styles.metaInput,
                    {
                      color: theme.colors.foreground,
                      backgroundColor: theme.colors.canvas,
                      borderColor: theme.colors.hairline,
                      borderRadius: theme.radii.control,
                    },
                  ]}
                />
              </View>
            ) : null}

            <View style={styles.field}>
              <Text style={[styles.fieldLabel, { color: theme.colors.mutedForeground }]}>
                {t("mobile.capture.tagsLabel")}
              </Text>
              <TextInput
                value={form.tagsRaw}
                onChangeText={(next) => setField("tagsRaw", next)}
                placeholder={t("mobile.capture.tagsPlaceholder")}
                placeholderTextColor={theme.colors.mutedForeground}
                cursorColor={theme.colors.actionTint}
                keyboardAppearance={theme.isDark ? "dark" : "light"}
                autoCapitalize="none"
                style={[
                  styles.metaInput,
                  {
                    color: theme.colors.foreground,
                    backgroundColor: theme.colors.canvas,
                    borderColor: theme.colors.hairline,
                    borderRadius: theme.radii.control,
                  },
                ]}
              />
            </View>
          </View>
        ) : null}

        {form.target === "clip" ? (
          <View style={styles.field}>
            <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
              {t("mobile.capture.urlLabel")}
            </Text>
            <TextInput
              value={form.url}
              onChangeText={(next) => setField("url", next)}
              placeholder={t("mobile.capture.urlPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.actionTint}
              keyboardAppearance={theme.isDark ? "dark" : "light"}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
              autoFocus={!hasIncomingUrl}
              style={[
                styles.urlInput,
                {
                  color: theme.colors.foreground,
                  backgroundColor: theme.colors.subtleSurface,
                  borderColor: theme.colors.surfaceRim,
                  borderWidth: StyleSheet.hairlineWidth,
                  borderRadius: theme.radii.control,
                },
              ]}
            />
          </View>
        ) : null}

        {form.target !== "clip" && isPreview ? (
          <View style={[styles.previewSurface, { backgroundColor: theme.colors.canvas }]}>
            {form.content.trim().length > 0 ? (
              <NativeRichText markdown={form.content} usePaperPalette={false} />
            ) : (
              <Text style={[styles.previewEmpty, { color: theme.colors.mutedForeground }]}>
                {t("mobile.capture.contentPlaceholder")}
              </Text>
            )}
          </View>
        ) : null}

        {form.target === "inbox" && !isPreview ? (
          <TextInput
            testID="capture-inline-title-input"
            accessibilityLabel={t("mobile.capture.titleLabel")}
            value={form.title}
            onChangeText={(next) => setField("title", next)}
            placeholder={t("mobile.capture.titlePlaceholder")}
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.actionTint}
            keyboardAppearance={theme.isDark ? "dark" : "light"}
            returnKeyType="next"
            onSubmitEditing={() => contentInputRef.current?.focus()}
            style={[
              styles.inlineTitleInput,
              {
                color: theme.colors.foreground,
              },
            ]}
          />
        ) : null}

        {form.target !== "clip" && !isPreview ? (
          <TextInput
            ref={contentInputRef}
            accessibilityLabel={t("mobile.capture.contentLabel")}
            accessibilityHint={t("mobile.capture.subtitle")}
            value={form.content}
            onChangeText={(next) => {
              setField("content", next);
              setTriggerDismissedAt(null);
            }}
            onSelectionChange={(event) => {
              const nextSel = event.nativeEvent.selection;
              setSelection({ start: nextSel.start, end: nextSel.end });
            }}
            placeholder={
              isVoiceMode
                ? t("mobile.capture.voiceHint")
                : t("mobile.capture.contentPlaceholder")
            }
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.actionTint}
            keyboardAppearance={theme.isDark ? "dark" : "light"}
            multiline
            autoFocus={!hasIncomingUrl && !hasIncomingText}
            textAlignVertical="top"
            style={[
              styles.editorInput,
              {
                color: theme.colors.foreground,
              },
            ]}
          />
        ) : null}
      </ScrollView>
    </NativeGlassCanvasHost>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  floatingBottomOverlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingBottom: 8,
    gap: 10,
  },
  topCircleTouchLeft: {
    width: 48,
    height: 48,
    marginLeft: -4,
    alignItems: "center",
    justifyContent: "center",
  },
  topCircleTouchRight: {
    width: 48,
    height: 48,
    marginRight: -4,
    alignItems: "center",
    justifyContent: "center",
  },
  topCircleGlass: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  headerCenter: {
    flex: 1,
    alignItems: "center",
  },
  destPillTouchWrap: {
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  destPillGlass: {
    height: 36,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 5,
  },
  destPillText: {
    fontSize: 14.5,
    lineHeight: 19,
    fontWeight: "600",
  },
  submitCircleBtn: {
    width: 40,
    height: 40,
    alignItems: "center",
    justifyContent: "center",
  },
  chipsBar: {
    paddingVertical: 6,
  },
  chipsScroll: {
    paddingHorizontal: 16,
    alignItems: "center",
    gap: 8,
  },
  scroll: {
    flex: 1,
  },
  scrollContent: {
    padding: 16,
    gap: 14,
    flexGrow: 1,
  },
  noticeBanner: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 10,
  },
  noticeText: {
    flex: 1,
    fontSize: 13.5,
    lineHeight: 19,
    fontWeight: "600",
  },
  clipDetectCard: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    padding: 12,
  },
  clipDetectBody: {
    flex: 1,
    gap: 2,
  },
  clipDetectTitle: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "600",
  },
  clipDetectUrl: {
    fontSize: 13,
    lineHeight: 17,
  },
  optionsCard: {
    padding: 14,
    gap: 12,
  },
  field: {
    gap: 6,
  },
  fieldLabel: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  metaInput: {
    minHeight: 46,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 12,
    paddingVertical: 10,
    fontSize: 15,
  },
  urlInput: {
    minHeight: 48,
    paddingHorizontal: 13,
    paddingVertical: 12,
    fontSize: 15.5,
  },
  inlineTitleInput: {
    fontSize: 21,
    lineHeight: 28,
    fontWeight: "700",
    letterSpacing: -0.3,
    paddingVertical: 2,
  },
  editorInput: {
    flex: 1,
    minHeight: 220,
    fontSize: 16.5,
    lineHeight: 26,
    paddingVertical: 4,
  },
  previewSurface: {
    minHeight: 220,
    paddingVertical: 4,
  },
  previewEmpty: {
    fontSize: 16.5,
    lineHeight: 26,
  },
});
