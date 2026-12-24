import { useInkadeTranslation } from "@inkade/i18n";
import { CameraMinimalisticIcon } from "@solar-icons/react-native/linear/camera-minimalistic";
import { CheckSquareIcon } from "@solar-icons/react-native/linear/check-square";
import { EyeIcon } from "@solar-icons/react-native/linear/eye";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { Microphone3Icon } from "@solar-icons/react-native/linear/microphone-3";
import { PaperclipRoundedIcon } from "@solar-icons/react-native/linear/paperclip-rounded";
import { Pen2Icon } from "@solar-icons/react-native/linear/pen-2";
import { QuoteIcon } from "@solar-icons/react-native/linear/quote";
import { StopCircleIcon } from "@solar-icons/react-native/linear/stop-circle";
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View } from "react-native";
import { MobileChip, NativeGlassSurface } from "../../components/native/index.ts";
import {
  isCaptureClipUrlMode,
  type CaptureMorphMode,
  type CaptureTarget,
} from "../../lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { CaptureMediaAction } from "../../capture/native-media-adapter.ts";
import { MOBILE_CAPTURE_MORPH_MODES } from "@inkade/core";
import { MOBILE_CAPTURE_TARGETS } from "@inkade/core/pure";

export type CaptureToolbarCommand =
  | "bold"
  | "italic"
  | "checklist"
  | "blockquote"
  | "wikilink"
  | "tag";

export interface CaptureAccessoryToolbarProps {
  readonly mode: CaptureMorphMode;
  readonly target: CaptureTarget;
  readonly selectedSpaceName?: string | undefined;
  readonly selectedSpaceColor?: string | undefined;
  readonly optionsExpanded: boolean;
  readonly isPreview: boolean;
  readonly mediaBusyAction: CaptureMediaAction | null;
  readonly isVoiceRecording: boolean;
  readonly onToggleSpaceOptions: () => void;
  readonly onCommand: (command: CaptureToolbarCommand) => void;
  readonly onTogglePreview: () => void;
  readonly onPickPhoto: () => void;
  readonly onPickFile: () => void;
  readonly onToggleVoice: () => void;
}

interface FormatIconItem {
  readonly key: string;
  readonly label: string;
  readonly testID?: string | undefined;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly icon: React.ReactNode;
  readonly onPress: () => void;
}

function CapsuleToolButton({
  item,
  toolBtnRadius,
  pressedTint,
  activeSubtleBg,
}: {
  readonly item: FormatIconItem;
  readonly toolBtnRadius: number;
  readonly pressedTint: string;
  readonly activeSubtleBg: string;
}): React.ReactElement {
  return (
    <Pressable
      testID={item.testID ?? `capture-tool-${item.key}`}
      accessibilityRole="button"
      accessibilityLabel={item.label}
      accessibilityState={{
        selected: Boolean(item.active),
        disabled: Boolean(item.disabled),
      }}
      disabled={item.disabled}
      hitSlop={4}
      onPress={item.onPress}
      style={({ pressed }) => {
        let opacity = 1;
        if (item.disabled) opacity = 0.38;
        else if (pressed) opacity = 0.78;
        let bg = "transparent";
        if (item.active) bg = activeSubtleBg;
        else if (pressed && !item.disabled) bg = pressedTint;
        return [styles.toolBtn, { borderRadius: toolBtnRadius, backgroundColor: bg, opacity }];
      }}
    >
      {item.icon}
    </Pressable>
  );
}

function buildMediaItems(params: {
  readonly isVoiceRecording: boolean;
  readonly mediaBusyAction: CaptureMediaAction | null;
  readonly destructive: string;
  readonly iconColor: string;
  readonly mutedIconColor: string;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly fire: (fn: () => void) => void;
  readonly onPickPhoto: () => void;
  readonly onPickFile: () => void;
  readonly onToggleVoice: () => void;
}): readonly FormatIconItem[] {
  const {
    isVoiceRecording,
    mediaBusyAction,
    destructive,
    iconColor,
    mutedIconColor,
    t,
    fire,
    onPickPhoto,
    onPickFile,
    onToggleVoice,
  } = params;
  const mediaBusy = mediaBusyAction !== null;
  const otherMediaDisabled = mediaBusy || isVoiceRecording;
  const voiceDisabled = mediaBusy && !isVoiceRecording;
  const mediaIconColor = mediaBusy ? mutedIconColor : iconColor;

  return [
    {
      key: "media-photo",
      testID: "capture-media-photo",
      label: t("mobile.capture.mediaPhoto"),
      disabled: otherMediaDisabled,
      icon: <CameraMinimalisticIcon size={18} color={otherMediaDisabled ? mutedIconColor : mediaIconColor} />,
      onPress: () => fire(onPickPhoto),
    },
    {
      key: "media-file",
      testID: "capture-media-file",
      label: t("mobile.capture.mediaFile"),
      disabled: otherMediaDisabled,
      icon: <PaperclipRoundedIcon size={18} color={otherMediaDisabled ? mutedIconColor : mediaIconColor} />,
      onPress: () => fire(onPickFile),
    },
    {
      key: "media-voice",
      testID: "capture-media-voice",
      label: isVoiceRecording ? t("mobile.capture.voiceStop") : t("mobile.capture.mediaVoice"),
      active: isVoiceRecording,
      disabled: voiceDisabled,
      icon: isVoiceRecording ? (
        <StopCircleIcon size={18} color={destructive} />
      ) : (
        <Microphone3Icon size={18} color={voiceDisabled ? mutedIconColor : mediaIconColor} />
      ),
      onPress: () => fire(onToggleVoice),
    },
  ];
}

function buildFormattingItems(params: {
  readonly isPreview: boolean;
  readonly iconColor: string;
  readonly mutedIconColor: string;
  readonly activeColor: string;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly fire: (fn: () => void) => void;
  readonly onCommand: (cmd: CaptureToolbarCommand) => void;
  readonly onTogglePreview: () => void;
}): readonly FormatIconItem[] {
  const { isPreview, iconColor, mutedIconColor, activeColor, t, fire, onCommand, onTogglePreview } =
    params;
  const fg = isPreview ? mutedIconColor : iconColor;
  return [
    {
      key: "bold",
      label: t("mobile.doc.toolbarBold"),
      disabled: isPreview,
      icon: (
        <Text maxFontSizeMultiplier={1.15} style={[styles.boldGlyph, { color: fg }]}>
          B
        </Text>
      ),
      onPress: () => fire(() => onCommand("bold")),
    },
    {
      key: "italic",
      label: t("mobile.doc.toolbarItalic"),
      disabled: isPreview,
      icon: (
        <Text maxFontSizeMultiplier={1.15} style={[styles.italicGlyph, { color: fg }]}>
          I
        </Text>
      ),
      onPress: () => fire(() => onCommand("italic")),
    },
    {
      key: "checklist",
      label: t("mobile.doc.toolbarChecklist"),
      disabled: isPreview,
      icon: <CheckSquareIcon size={18} color={fg} />,
      onPress: () => fire(() => onCommand("checklist")),
    },
    {
      key: "blockquote",
      label: t("editor.blockquote"),
      disabled: isPreview,
      icon: <QuoteIcon size={18} color={fg} />,
      onPress: () => fire(() => onCommand("blockquote")),
    },
    {
      key: "preview",
      label: isPreview ? t("mobile.doc.editMode") : t("editor.codeMermaidPreview"),
      active: isPreview,
      icon: isPreview ? <Pen2Icon size={18} color={activeColor} /> : <EyeIcon size={18} color={iconColor} />,
      onPress: () => fire(onTogglePreview),
    },
  ];
}

function buildTriggerItems(params: {
  readonly isPreview: boolean;
  readonly iconColor: string;
  readonly mutedIconColor: string;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly fire: (fn: () => void) => void;
  readonly onCommand: (cmd: CaptureToolbarCommand) => void;
}): readonly FormatIconItem[] {
  const { isPreview, iconColor, mutedIconColor, t, fire, onCommand } = params;
  const fg = isPreview ? mutedIconColor : iconColor;
  return [
    {
      key: "wikilink",
      label: t("mobile.doc.toolbarLink"),
      disabled: isPreview,
      icon: <LinkIcon size={18} color={fg} />,
      onPress: () => fire(() => onCommand("wikilink")),
    },
    {
      key: "tag",
      label: t("mobile.doc.toolbarTag"),
      disabled: isPreview,
      icon: <HashtagIcon size={18} color={fg} />,
      onPress: () => fire(() => onCommand("tag")),
    },
  ];
}

export function CaptureAccessoryToolbar({
  mode,
  target,
  selectedSpaceName,
  selectedSpaceColor,
  optionsExpanded,
  isPreview,
  mediaBusyAction,
  isVoiceRecording,
  onToggleSpaceOptions,
  onCommand,
  onTogglePreview,
  onPickPhoto,
  onPickFile,
  onToggleVoice,
}: CaptureAccessoryToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const isClipTarget = isCaptureClipUrlMode(mode, target);
  const showSpaceSlot =
    mode !== MOBILE_CAPTURE_MORPH_MODES.byKey.Note ||
    target !== MOBILE_CAPTURE_TARGETS.byKey.Daily;

  const pressedTint = theme.colors.pressWashStrong;
  const verticalDividerColor = theme.colors.sheetTopRim;
  const toolBtnRadius = 14;
  const fire = (fn: () => void): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    fn();
  };

  const formattingItems = buildFormattingItems({
    isPreview,
    iconColor: theme.colors.foreground,
    mutedIconColor: theme.colors.mutedForeground,
    activeColor: theme.colors.actionTint,
    t,
    fire,
    onCommand,
    onTogglePreview,
  });
  const triggerItems = buildTriggerItems({
    isPreview,
    iconColor: theme.colors.foreground,
    mutedIconColor: theme.colors.mutedForeground,
    t,
    fire,
    onCommand,
  });
  const mediaItems = buildMediaItems({
    isVoiceRecording,
    mediaBusyAction,
    destructive: theme.colors.destructive,
    iconColor: theme.colors.foreground,
    mutedIconColor: theme.colors.mutedForeground,
    t,
    fire,
    onPickPhoto,
    onPickFile,
    onToggleVoice,
  });
  const spacePill = (
    <MobileChip
      testID="capture-dock-space-pill"
      dotColor={selectedSpaceColor}
      label={selectedSpaceName ?? t("mobile.capture.spaceLabel")}
      selected={optionsExpanded}
      onPress={onToggleSpaceOptions}
    />
  );

  return (
    <View testID="capture-single-layer-dock" pointerEvents="box-none" style={styles.dock}>
      <NativeGlassSurface
        testID="capture-media-capsule"
        borderRadius={22}
        strong
        style={styles.mediaCapsule}
      >
        {mediaItems.map((item) => (
          <CapsuleToolButton
            key={item.key}
            item={item}
            toolBtnRadius={toolBtnRadius}
            pressedTint={pressedTint}
            activeSubtleBg={theme.colors.actionTintSubtle}
          />
        ))}
      </NativeGlassSurface>
      {isClipTarget ? (
        <NativeGlassSurface borderRadius={20} strong style={styles.clipSpaceDock}>
          {spacePill}
        </NativeGlassSurface>
      ) : (
        <NativeGlassSurface
          testID="capture-format-capsule"
          borderRadius={22}
          strong
          style={styles.formatCapsule}
        >
          {showSpaceSlot ? <View style={styles.spaceSlot}>{spacePill}</View> : null}
          <View style={styles.formatGroup}>
            {formattingItems.map((item) => (
              <CapsuleToolButton
                key={item.key}
                item={item}
                toolBtnRadius={toolBtnRadius}
                pressedTint={pressedTint}
                activeSubtleBg={theme.colors.actionTintSubtle}
              />
            ))}
          </View>
          <View
            pointerEvents="none"
            style={[styles.capsuleDivider, { backgroundColor: verticalDividerColor }]}
          />
          <View style={styles.triggerGroup}>
            {triggerItems.map((item) => (
              <CapsuleToolButton
                key={item.key}
                item={item}
                toolBtnRadius={toolBtnRadius}
                pressedTint={pressedTint}
                activeSubtleBg={theme.colors.actionTintSubtle}
              />
            ))}
          </View>
        </NativeGlassSurface>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  dock: { width: "100%", gap: 6 },
  mediaCapsule: {
    marginHorizontal: 10,
    minHeight: 40,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    alignSelf: "flex-end",
    width: 148,
  },
  clipSpaceDock: {
    marginHorizontal: 12,
    marginBottom: 6,
    minHeight: 44,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
  },
  formatCapsule: {
    marginHorizontal: 10,
    marginBottom: 6,
    minHeight: 46,
    paddingHorizontal: 4,
    paddingVertical: 2,
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  spaceSlot: { flexShrink: 1, maxWidth: 112, marginLeft: 4 },
  formatGroup: { flex: 5, flexDirection: "row", alignItems: "center", minWidth: 0 },
  triggerGroup: { flex: 3, flexDirection: "row", alignItems: "center", minWidth: 0 },
  capsuleDivider: { width: StyleSheet.hairlineWidth, height: 18, marginHorizontal: 3 },
  toolBtn: { flex: 1, minWidth: 30, minHeight: 38, alignItems: "center", justifyContent: "center" },
  boldGlyph: { fontSize: 16, lineHeight: 20, fontWeight: "800" },
  italicGlyph: {
    fontSize: 16,
    lineHeight: 20,
    fontStyle: "italic",
    fontWeight: "600",
    fontFamily: Platform.select({ ios: "Georgia", android: "serif", default: "serif" }),
  },
});
