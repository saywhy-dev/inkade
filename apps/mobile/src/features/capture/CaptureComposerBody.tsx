import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { Microphone3Icon } from "@solar-icons/react-native/linear/microphone-3";
import React from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import type { CaptureContentInputRef } from "../../capture/capture-editor-types.ts";
import type { CaptureMediaAction } from "../../capture/native-media-adapter.ts";
import type { CaptureFormState } from "../../capture/useCaptureSubmission.ts";
import {
  MobileCard,
  MobileEmptyState,
  MobileInput,
  NativeRichText,
  SpacePickerChips,
} from "../../components/native/index.ts";
import { isCaptureClipUrlMode, type CaptureTarget } from "../../lib/capture-intent.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { CaptureSelection } from "./capture-helpers.ts";
import { CaptureTemplateStrip } from "./CaptureTemplateStrip.tsx";
import type { CaptureTemplateId } from "./capture-templates.ts";
import { MOBILE_CAPTURE_TARGETS } from "@inkade/core";

export interface CaptureComposerBodyProps {
  readonly form: CaptureFormState;
  readonly isOnline: boolean;
  readonly isPreview: boolean;
  readonly optionsExpanded: boolean;
  readonly clipboardUrl: string | null;
  readonly visibleSpaces: readonly Space[];
  readonly selectedSpace: Space | null;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly hasIncomingUrl: boolean;
  readonly hasIncomingText: boolean;
  readonly scrollPaddingBottom: number;
  readonly mediaBusyAction: CaptureMediaAction | null;
  readonly isVoiceRecording: boolean;
  readonly hasQueuedVoice?: boolean | undefined;
  readonly contentInputRef: CaptureContentInputRef;
  readonly onSetField: <K extends keyof CaptureFormState>(field: K, value: CaptureFormState[K]) => void;
  readonly onToggleOptions: () => void;
  readonly onSelectSpace: (spaceId: SpaceId) => void;
  readonly onApplyClipboardUrl: () => void;
  readonly onChangeContent: (next: string) => void;
  readonly onChangeSelection: (selection: CaptureSelection) => void;
  readonly onSelectTemplate: (templateId: CaptureTemplateId) => void;
  readonly onDiscardQueuedVoice?: (() => void) | undefined;
}

function mediaStatusLabel(
  mediaBusyAction: CaptureMediaAction | null,
  isVoiceRecording: boolean,
  hasDraftNotes: boolean,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string | null {
  if (isVoiceRecording) {
    return hasDraftNotes
      ? t("mobile.capture.voiceRecordingMerge")
      : t("mobile.capture.voiceRecording");
  }
  if (mediaBusyAction === "voice") {
    return hasDraftNotes
      ? t("mobile.capture.voiceTranscribingMerge")
      : t("mobile.capture.voiceTranscribing");
  }
  if (mediaBusyAction !== null) return t("mobile.capture.mediaImporting");
  return null;
}

function CaptureMediaStatus({
  mediaBusyAction,
  isVoiceRecording,
  hasDraftNotes,
}: {
  readonly mediaBusyAction: CaptureMediaAction | null;
  readonly isVoiceRecording: boolean;
  readonly hasDraftNotes: boolean;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const label = mediaStatusLabel(mediaBusyAction, isVoiceRecording, hasDraftNotes, t);
  if (!label) return null;
  return (
    <View
      testID="capture-media-status"
      accessibilityRole="alert"
      style={[
        styles.mediaStatus,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderColor: theme.colors.surfaceRim,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      <ActivityIndicator size="small" color={theme.colors.actionTint} />
      <Text style={[styles.mediaStatusText, { color: theme.colors.mutedForeground }]}>
        {label}
      </Text>
    </View>
  );
}

function CaptureQueuedVoiceBanner({
  hasQueuedVoice,
  hasDraftNotes,
  isVoiceRecording,
  mediaBusyAction,
  onDiscardQueuedVoice,
}: {
  readonly hasQueuedVoice: boolean;
  readonly hasDraftNotes: boolean;
  readonly isVoiceRecording: boolean;
  readonly mediaBusyAction: CaptureMediaAction | null;
  readonly onDiscardQueuedVoice?: (() => void) | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  if (!hasQueuedVoice || isVoiceRecording || mediaBusyAction === "voice") return null;
  return (
    <View
      testID="capture-voice-queued-banner"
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
      <Microphone3Icon size={16} color={theme.colors.warning} />
      <Text style={[styles.noticeText, { color: theme.colors.warning }]}>
        {hasDraftNotes
          ? t("mobile.capture.voiceOfflineQueuedMerge")
          : t("mobile.capture.voiceOfflineQueued")}
      </Text>
      {onDiscardQueuedVoice ? (
        <Pressable
          testID="capture-voice-queued-discard"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.capture.voiceDiscardQueued")}
          onPress={onDiscardQueuedVoice}
          style={({ pressed }) => [styles.discardQueuedBtn, { opacity: pressed ? 0.7 : 1 }]}
        >
          <Text style={[styles.discardQueuedText, { color: theme.colors.warning }]}>
            {t("mobile.capture.voiceDiscardQueued")}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

function CaptureNotices({
  isOnline,
  target,
  mode,
  clipboardUrl,
  onApplyClipboardUrl,
}: {
  readonly isOnline: boolean;
  readonly target: CaptureTarget;
  readonly mode: CaptureFormState["mode"];
  readonly clipboardUrl: string | null;
  readonly onApplyClipboardUrl: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.96;
  const clipUrlMode = isCaptureClipUrlMode(mode, target);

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

      {clipboardUrl && !clipUrlMode ? (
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
  const clipUrlMode = isCaptureClipUrlMode(form.mode, form.target);
  const showSpacePicker = form.mode !== "note" || form.target !== MOBILE_CAPTURE_TARGETS.byKey.Daily;

  return (
    <MobileCard
      surface="trough"
      padding={14}
      style={styles.optionsCard}
      testID="capture-options-card"
    >
      {showSpacePicker ? (
        <SpacePickerChips
          spaces={visibleSpaces}
          selectedSpaceId={defaultSpaceId}
          onSelect={onSelectSpace}
        />
      ) : null}

      {clipUrlMode ? (
        <MobileInput
          testID="capture-title-input"
          label={t("mobile.capture.titleLabel")}
          value={form.title}
          onChangeText={(next) => onSetField("title", next)}
          placeholder={t("mobile.capture.titlePlaceholder")}
          containerTestID="capture-title-input-container"
        />
      ) : null}

      <MobileInput
        testID="capture-tags-input"
        label={t("mobile.capture.tagsLabel")}
        value={form.tagsRaw}
        onChangeText={(next) => onSetField("tagsRaw", next)}
        placeholder={t("mobile.capture.tagsPlaceholder")}
        autoCapitalize="none"
        containerTestID="capture-tags-input-container"
        inputStyle={{ color: theme.colors.foreground }}
      />
    </MobileCard>
  );
}

function CaptureEditorFields(props: CaptureComposerBodyProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const { form, isPreview, hasIncomingUrl, hasIncomingText, contentInputRef } = props;
  const clipUrlMode = isCaptureClipUrlMode(form.mode, form.target);

  return (
    <>
      {clipUrlMode ? (
        <MobileInput
          testID="capture-url-input"
          label={t("mobile.capture.urlLabel")}
          value={form.url}
          onChangeText={(next) => props.onSetField("url", next)}
          placeholder={t("mobile.capture.urlPlaceholder")}
          autoCapitalize="none"
          autoCorrect={false}
          keyboardType="url"
          autoFocus={!hasIncomingUrl}
          containerTestID="capture-url-input-container"
          inputStyle={styles.urlInputText}
        />
      ) : null}

      {!clipUrlMode && isPreview ? (
        <View style={[styles.previewSurface, { backgroundColor: theme.colors.canvas }]}>
          {form.content.trim().length > 0 ? (
            <NativeRichText markdown={form.content} usePaperPalette={false} />
          ) : (
            <MobileEmptyState compact title={t("mobile.capture.contentPlaceholder")} />
          )}
        </View>
      ) : null}

      {form.mode === "note" && form.target === MOBILE_CAPTURE_TARGETS.byKey.Inbox && !isPreview ? (
        <MobileInput
          testID="capture-inline-title-input"
          variant="borderless"
          accessibilityLabel={t("mobile.capture.titleLabel")}
          value={form.title}
          onChangeText={(next) => props.onSetField("title", next)}
          placeholder={t("mobile.capture.titlePlaceholder")}
          returnKeyType="next"
          onSubmitEditing={() => contentInputRef.current?.focus()}
          inputStyle={styles.inlineTitleInput}
        />
      ) : null}

      {!clipUrlMode && !isPreview ? (
        <MobileInput
          testID="capture-content-input"
          variant="borderless"
          inputRef={contentInputRef}
          accessibilityLabel={t("mobile.capture.contentLabel")}
          accessibilityHint={t("mobile.capture.subtitle")}
          value={form.content}
          onChangeText={props.onChangeContent}
          onSelectionChange={props.onChangeSelection}
          placeholder={t("mobile.capture.contentPlaceholder")}
          multiline
          autoFocus={!hasIncomingUrl && !hasIncomingText}
          containerTestID="capture-content-input-container"
          style={styles.editorField}
          inputStyle={styles.editorInput}
        />
      ) : null}
    </>
  );
}

export function CaptureComposerBody(props: CaptureComposerBodyProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const clipUrlMode = isCaptureClipUrlMode(props.form.mode, props.form.target);

  return (
    <ScrollView
      style={styles.scroll}
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={[
        styles.scrollContent,
        { paddingBottom: props.scrollPaddingBottom },
      ]}
    >
      {!clipUrlMode ? (
        <CaptureTemplateStrip
          horizontalPadding={theme.spacing.screenX}
          onSelectTemplate={props.onSelectTemplate}
        />
      ) : null}
      <View style={{ paddingHorizontal: theme.spacing.screenX }}>
        <MobileCard
          surface="elevated"
          padding={16}
          style={styles.composerCard}
          testID="capture-composer-card"
        >
          <CaptureNotices
            isOnline={props.isOnline}
            target={props.form.target}
            mode={props.form.mode}
            clipboardUrl={props.clipboardUrl}
            onApplyClipboardUrl={props.onApplyClipboardUrl}
          />
          <CaptureMediaStatus
            mediaBusyAction={props.mediaBusyAction}
            isVoiceRecording={props.isVoiceRecording}
            hasDraftNotes={props.form.content.trim().length > 0}
          />
          <CaptureQueuedVoiceBanner
            hasQueuedVoice={Boolean(props.hasQueuedVoice)}
            hasDraftNotes={props.form.content.trim().length > 0}
            isVoiceRecording={props.isVoiceRecording}
            mediaBusyAction={props.mediaBusyAction}
            onDiscardQueuedVoice={props.onDiscardQueuedVoice}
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
        </MobileCard>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  scrollContent: { paddingTop: 6, flexGrow: 1, gap: 10 },
  composerCard: { gap: 12 },
  noticeBanner: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 12, paddingVertical: 10 },
  noticeText: { flex: 1, fontSize: 13.5, lineHeight: 19, fontWeight: "600" },
  discardQueuedBtn: { paddingHorizontal: 8, paddingVertical: 4 },
  discardQueuedText: { fontSize: 12.5, lineHeight: 17, fontWeight: "700" },
  mediaStatus: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderWidth: StyleSheet.hairlineWidth,
  },
  mediaStatusText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "600" },
  clipDetectCard: { flexDirection: "row", alignItems: "center", gap: 10, padding: 12 },
  clipDetectBody: { flex: 1, gap: 2 },
  clipDetectTitle: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
  clipDetectUrl: { fontSize: 13, lineHeight: 17 },
  optionsCard: { gap: 12 },
  urlInputText: { fontSize: 15.5, lineHeight: 21 },
  inlineTitleInput: { fontSize: 21, lineHeight: 28, fontWeight: "700", letterSpacing: -0.3 },
  editorField: { flexGrow: 1 },
  editorInput: { flex: 1, minHeight: 220, fontSize: 16.5, lineHeight: 26 },
  previewSurface: { minHeight: 220, paddingVertical: 4 },
});
