import { useInkadeTranslation } from "@inkade/i18n";
import { CheckSquareIcon } from "@solar-icons/react-native/linear/check-square";
import { EyeIcon } from "@solar-icons/react-native/linear/eye";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { Microphone2Icon } from "@solar-icons/react-native/linear/microphone-2";
import { Pen2Icon } from "@solar-icons/react-native/linear/pen-2";
import { QuoteIcon } from "@solar-icons/react-native/linear/quote";
import React from "react";
import {
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { MobileChip, NativeGlassSurface } from "../../components/native/index.ts";
import { CAPTURE_TARGETS, type CaptureTarget } from "../../lib/capture-intent.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export type CaptureToolbarCommand =
  | "bold"
  | "italic"
  | "checklist"
  | "blockquote"
  | "wikilink"
  | "tag"
  | "voiceToggle";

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

export interface CaptureAccessoryToolbarProps {
  readonly target: CaptureTarget;
  readonly selectedSpaceName?: string | undefined;
  readonly selectedSpaceColor?: string | undefined;
  readonly optionsExpanded: boolean;
  readonly isPreview: boolean;
  readonly onSelectTarget: (target: CaptureTarget) => void;
  readonly onToggleSpaceOptions: () => void;
  readonly onCommand: (command: CaptureToolbarCommand) => void;
  readonly onTogglePreview: () => void;
}

interface FormatIconItem {
  readonly key: string;
  readonly label: string;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly icon: React.ReactNode;
  readonly onPress: () => void;
}

/**
 * Linear 03 Dual-Rail Sticky Quick Capture dock floating cleanly above the soft keyboard:
 * - Upper borderless rail: scrollable destination target chips, Space dot pill (hidden on Daily),
 *   and quick `#` tag browse chip.
 * - Lower floating `<NativeGlassSurface>` formatting capsule separating Markdown formatting tools
 *   from trigger shortcuts (`[[`, `#`, Voice) with a crisp vertical hairline divider.
 */
export function CaptureAccessoryToolbar({
  target,
  selectedSpaceName,
  selectedSpaceColor,
  optionsExpanded,
  isPreview,
  onSelectTarget,
  onToggleSpaceOptions,
  onCommand,
  onTogglePreview,
}: CaptureAccessoryToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const iconColor = theme.colors.foreground;
  const mutedIconColor = theme.colors.mutedForeground;
  const activeColor = theme.colors.actionTint;
  const pressedTint = theme.isDark ? "rgba(255, 255, 255, 0.09)" : "rgba(15, 23, 42, 0.06)";
  const verticalDividerColor = theme.isDark
    ? "rgba(255, 255, 255, 0.14)"
    : "rgba(15, 23, 42, 0.10)";
  const toolBtnRadius = theme.radii.pill === 0 ? 0 : 14;

  const fire = (fn: () => void): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    fn();
  };

  const formattingItems: readonly FormatIconItem[] = [
    {
      key: "bold",
      label: t("mobile.doc.toolbarBold"),
      disabled: isPreview,
      icon: (
        <Text
          maxFontSizeMultiplier={1.15}
          style={[styles.boldGlyph, { color: isPreview ? mutedIconColor : iconColor }]}
        >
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
        <Text
          maxFontSizeMultiplier={1.15}
          style={[styles.italicGlyph, { color: isPreview ? mutedIconColor : iconColor }]}
        >
          I
        </Text>
      ),
      onPress: () => fire(() => onCommand("italic")),
    },
    {
      key: "checklist",
      label: t("mobile.doc.toolbarChecklist"),
      disabled: isPreview,
      icon: <CheckSquareIcon size={18} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("checklist")),
    },
    {
      key: "blockquote",
      label: t("editor.blockquote"),
      disabled: isPreview,
      icon: <QuoteIcon size={18} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("blockquote")),
    },
    {
      key: "preview",
      label: isPreview ? t("mobile.doc.editMode") : t("editor.codeMermaidPreview"),
      active: isPreview,
      icon: isPreview ? (
        <Pen2Icon size={18} color={activeColor} />
      ) : (
        <EyeIcon size={18} color={iconColor} />
      ),
      onPress: () => fire(onTogglePreview),
    },
  ];

  const triggerItems: readonly FormatIconItem[] = [
    {
      key: "wikilink",
      label: t("mobile.doc.toolbarLink"),
      disabled: isPreview,
      icon: <LinkIcon size={18} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("wikilink")),
    },
    {
      key: "tag",
      label: t("mobile.doc.toolbarTag"),
      disabled: isPreview,
      icon: <HashtagIcon size={18} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("tag")),
    },
    {
      key: "voiceToggle",
      label: t("mobile.capture.voiceTranscript"),
      disabled: isPreview,
      icon: <Microphone2Icon size={18} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("voiceToggle")),
    },
  ];

  const renderCapsuleButton = (item: FormatIconItem): React.ReactElement => (
    <Pressable
      key={item.key}
      testID={`capture-tool-${item.key}`}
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
        if (item.disabled) {
          opacity = 0.38;
        } else if (pressed) {
          opacity = 0.78;
        }
        let bg = "transparent";
        if (item.active) {
          bg = theme.colors.actionTintSubtle;
        } else if (pressed && !item.disabled) {
          bg = pressedTint;
        }
        return [
          styles.toolBtn,
          {
            borderRadius: toolBtnRadius,
            backgroundColor: bg,
            opacity,
          },
        ];
      }}
    >
      {item.icon}
    </Pressable>
  );

  return (
    <View testID="capture-dual-layer-dock" pointerEvents="box-none" style={styles.dock}>
      {/* Upper rail: scrollable property pills (destination targets, Space dot & quick tag browse) */}
      <View accessibilityLabel={t("mobile.capture.targetLabel")} style={styles.pillRowWrap}>
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.pillScrollContent}
        >
          {CAPTURE_TARGETS.map((key) => (
            <MobileChip
              key={key}
              testID={`capture-dock-target-${key}`}
              label={t(TARGET_LABEL_KEYS[key])}
              selected={target === key}
              onPress={() => onSelectTarget(key)}
            />
          ))}

          <View
            style={[styles.pillSeparator, { backgroundColor: theme.colors.surfaceRim }]}
          />

          {target !== "daily" ? (
            <MobileChip
              testID="capture-dock-space-pill"
              dotColor={selectedSpaceColor}
              label={selectedSpaceName ?? t("mobile.capture.spaceLabel")}
              selected={optionsExpanded}
              onPress={() => fire(onToggleSpaceOptions)}
            />
          ) : null}

          <MobileChip
            testID="capture-dock-tag-browse-pill"
            icon={<HashtagIcon size={14} color={theme.colors.statusIconForeground} />}
            label={t("mobile.doc.toolbarTag")}
            disabled={isPreview}
            onPress={() => fire(() => onCommand("tag"))}
          />
        </ScrollView>
      </View>

      {/* Lower rail: floating frosted glass capsule separating formatting tools from trigger shortcuts */}
      <NativeGlassSurface
        testID="capture-format-capsule"
        borderRadius={20}
        strong
        style={styles.formatCapsule}
      >
        <View style={styles.formatGroup}>
          {formattingItems.map(renderCapsuleButton)}
        </View>

        <View
          pointerEvents="none"
          style={[styles.capsuleDivider, { backgroundColor: verticalDividerColor }]}
        />

        <View style={styles.triggerGroup}>
          {triggerItems.map(renderCapsuleButton)}
        </View>
      </NativeGlassSurface>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    width: "100%",
  },
  pillRowWrap: {
    paddingBottom: 6,
  },
  pillScrollContent: {
    paddingHorizontal: 14,
    alignItems: "center",
    gap: 8,
  },
  pillSeparator: {
    width: StyleSheet.hairlineWidth,
    height: 18,
    marginHorizontal: 2,
  },
  formatCapsule: {
    marginHorizontal: 12,
    marginBottom: 6,
    minHeight: 48,
    paddingHorizontal: 5,
    paddingVertical: 2,
    flexDirection: "row",
    alignItems: "center",
  },
  formatGroup: {
    flex: 5,
    flexDirection: "row",
    alignItems: "center",
  },
  triggerGroup: {
    flex: 3,
    flexDirection: "row",
    alignItems: "center",
  },
  capsuleDivider: {
    width: StyleSheet.hairlineWidth,
    height: 20,
    marginHorizontal: 4,
  },
  toolBtn: {
    flex: 1,
    minWidth: 36,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  boldGlyph: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: "800",
  },
  italicGlyph: {
    fontSize: 16,
    lineHeight: 20,
    fontStyle: "italic",
    fontWeight: "600",
    fontFamily: Platform.select({ ios: "Georgia", android: "serif", default: "serif" }),
  },
});
