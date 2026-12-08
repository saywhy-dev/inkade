import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { Microphone2Icon } from "@solar-icons/react-native/linear/microphone-2";
import React from "react";
import { Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { CaptureFormState } from "../../capture/useCaptureSubmission.ts";
import { SpacePickerChips } from "../../components/SpacePickerChips.tsx";
import { MobileChip, NativeRichText } from "../../components/native/index.ts";
import { CAPTURE_TARGETS, type CaptureTarget } from "../../lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSpaceColor } from "../../theme/tokens.ts";
import type { CaptureSelection } from "./capture-helpers.ts";
import { CAPTURE_TARGET_LABEL_KEYS } from "./CaptureModalHeader.tsx";

export interface CaptureComposerBodyProps {
  readonly form: CaptureFormState;
  readonly isOnline: boolean;
  readonly isVoiceMode: boolean;
  readonly isPreview: boolean;
  readonly optionsExpanded: boolean;
  readonly clipboardUrl: string | null;
  readonly visibleSpaces: readonly Space[];
  readonly selectedSpace: Space | null;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly hasIncomingUrl: boolean;
  readonly hasIncomingText: boolean;
  readonly scrollPaddingBottom: number;
  readonly contentInputRef: React.RefObject<React.ComponentRef<typeof TextInput> | null>;
  readonly onSetField: <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => void;
  readonly onSelectTarget: (target: CaptureTarget) => void;
  readonly onToggleOptions: () => void;
  readonly onSelectSpace: (spaceId: SpaceId) => void;
  readonly onApplyClipboardUrl: () => void;
  readonly onVoiceToggle: () => void;
  readonly onChangeContent: (next: string) => void;
  readonly onChangeSelection: (selection: CaptureSelection) => void;
}

function CaptureNotices({
  isOnline,
  isVoiceMode,
  target,
  clipboardUrl,
  onVoiceToggle,
  onApplyClipboardUrl,
}: {
  readonly isOnline: boolean;
  readonly isVoiceMode: boolean;
  readonly target: CaptureTarget;
  readonly clipboardUrl: string | null;
  readonly onVoiceToggle: () => void;
  readonly onApplyClipboardUrl: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;

  return (
    <>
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

      {isVoiceMode && target !== "clip" ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t("mobile.capture.voiceTranscript")}
          onPress={onVoiceToggle}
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

      {clipboardUrl && target !== "clip" ? (
        <Pressable
          accessibilityRole="button"
          onPress={onApplyClipboardUrl}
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
            <Text numberOfLines={1} style={[styles.clipDetectUrl, { color: theme.colors.mutedForeground }]}>
              {clipboardUrl}
            </Text>
          </View>
        </Pressable>
      ) : null}
    </>
  );
}

function CaptureOptionsCard({
  form,
  visibleSpaces,
  defaultSpaceId,
  onSelectSpace,
  onSetField,
}: {
  readonly form: CaptureFormState;
  readonly visibleSpaces: readonly Space[];
  readonly defaultSpaceId: SpaceId | undefined;
  readonly onSelectSpace: (spaceId: SpaceId) => void;
  readonly onSetField: <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const metaInputColors = {
    color: theme.colors.foreground,
    backgroundColor: theme.colors.canvas,
    borderColor: theme.colors.hairline,
    borderRadius: theme.radii.control,
  };

  return (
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
        <SpacePickerChips spaces={visibleSpaces} selectedSpaceId={defaultSpaceId} onSelect={onSelectSpace} />
      ) : null}

      {form.target === "clip" ? (
        <View style={styles.field}>
          <Text style={[styles.fieldLabel, { color: theme.colors.mutedForeground }]}>
            {t("mobile.capture.titleLabel")}
          </Text>
          <TextInput
            value={form.title}
            onChangeText={(next) => onSetField("title", next)}
            placeholder={t("mobile.capture.titlePlaceholder")}
            placeholderTextColor={theme.colors.mutedForeground}
            cursorColor={theme.colors.actionTint}
            keyboardAppearance={theme.isDark ? "dark" : "light"}
            style={[styles.metaInput, metaInputColors]}
          />
        </View>
      ) : null}

      <View style={styles.field}>
        <Text style={[styles.fieldLabel, { color: theme.colors.mutedForeground }]}>
          {t("mobile.capture.tagsLabel")}
        </Text>
        <TextInput
          value={form.tagsRaw}
          onChangeText={(next) => onSetField("tagsRaw", next)}
          placeholder={t("mobile.capture.tagsPlaceholder")}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          autoCapitalize="none"
          style={[styles.metaInput, metaInputColors]}
        />
      </View>
    </View>
  );
}

function CaptureEditorFields(props: CaptureComposerBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { form, isPreview, isVoiceMode, hasIncomingUrl, hasIncomingText, contentInputRef } = props;

  return (
    <>
      {form.target === "clip" ? (
        <View style={styles.field}>
          <Text style={[styles.fieldLabel, { color: theme.colors.foreground }]}>
            {t("mobile.capture.urlLabel")}
          </Text>
          <TextInput
            value={form.url}
            onChangeText={(next) => props.onSetField("url", next)}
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
          onChangeText={(next) => props.onSetField("title", next)}
          placeholder={t("mobile.capture.titlePlaceholder")}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          returnKeyType="next"
          onSubmitEditing={() => contentInputRef.current?.focus()}
          style={[styles.inlineTitleInput, { color: theme.colors.foreground }]}
        />
      ) : null}

      {form.target !== "clip" && !isPreview ? (
        <TextInput
          ref={contentInputRef}
          accessibilityLabel={t("mobile.capture.contentLabel")}
          accessibilityHint={t("mobile.capture.subtitle")}
          value={form.content}
          onChangeText={props.onChangeContent}
          onSelectionChange={(event) => {
            const nextSel = event.nativeEvent.selection;
            props.onChangeSelection({ start: nextSel.start, end: nextSel.end });
          }}
          placeholder={
            isVoiceMode ? t("mobile.capture.voiceHint") : t("mobile.capture.contentPlaceholder")
          }
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.actionTint}
          keyboardAppearance={theme.isDark ? "dark" : "light"}
          multiline
          autoFocus={!hasIncomingUrl && !hasIncomingText}
          textAlignVertical="top"
          style={[styles.editorInput, { color: theme.colors.foreground }]}
        />
      ) : null}
    </>
  );
}

export function CaptureComposerBody(props: CaptureComposerBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  return (
    <>
      {props.form.target === "clip" ? (
        <View
          accessibilityLabel={t("mobile.capture.targetLabel")}
          style={[styles.chipsBar, { backgroundColor: theme.colors.canvas }]}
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
                label={t(CAPTURE_TARGET_LABEL_KEYS[key])}
                selected={props.form.target === key}
                onPress={() => props.onSelectTarget(key)}
              />
            ))}
            <MobileChip
              testID="capture-dock-space-pill"
              dotColor={resolveSpaceColor(props.selectedSpace?.color)}
              label={props.selectedSpace?.name ?? t("mobile.capture.spaceLabel")}
              selected={props.optionsExpanded}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                props.onToggleOptions();
              }}
            />
          </ScrollView>
        </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[styles.scrollContent, { paddingBottom: props.scrollPaddingBottom }]}
      >
        <CaptureNotices
          isOnline={props.isOnline}
          isVoiceMode={props.isVoiceMode}
          target={props.form.target}
          clipboardUrl={props.clipboardUrl}
          onVoiceToggle={props.onVoiceToggle}
          onApplyClipboardUrl={props.onApplyClipboardUrl}
        />
        {props.optionsExpanded ? (
          <CaptureOptionsCard
            form={props.form}
            visibleSpaces={props.visibleSpaces}
            defaultSpaceId={props.defaultSpaceId}
            onSelectSpace={props.onSelectSpace}
            onSetField={props.onSetField}
          />
        ) : null}
        <CaptureEditorFields {...props} />
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  chipsBar: { paddingVertical: 6 },
  chipsScroll: { paddingHorizontal: 16, alignItems: "center", gap: 8 },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, gap: 14, flexGrow: 1 },
  noticeBanner: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  noticeText: { flex: 1, fontSize: 13.5, lineHeight: 19, fontWeight: "600" },
  clipDetectCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12 },
  clipDetectBody: { flex: 1, gap: 2 },
  clipDetectTitle: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  clipDetectUrl: { fontSize: 13, lineHeight: 17 },
  optionsCard: { padding: 14, gap: 12 },
  field: { gap: 6 },
  fieldLabel: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  metaInput: { minHeight: 46, borderWidth: StyleSheet.hairlineWidth, paddingHorizontal: 12, paddingVertical: 10, fontSize: 15 },
  urlInput: { minHeight: 48, paddingHorizontal: 13, paddingVertical: 12, fontSize: 15.5 },
  inlineTitleInput: { fontSize: 21, lineHeight: 28, fontWeight: "700", letterSpacing: -0.3, paddingVertical: 2 },
  editorInput: { flex: 1, minHeight: 220, fontSize: 16.5, lineHeight: 26, paddingVertical: 4 },
  previewSurface: { minHeight: 220, paddingVertical: 4 },
  previewEmpty: { fontSize: 16.5, lineHeight: 26 },
});
