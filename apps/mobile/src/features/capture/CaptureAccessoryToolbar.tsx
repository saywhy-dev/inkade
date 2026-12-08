import { useInkadeTranslation } from "@inkade/i18n";
import { CheckSquareIcon } from "@solar-icons/react-native/linear/check-square";
import { EyeIcon } from "@solar-icons/react-native/linear/eye";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { Pen2Icon } from "@solar-icons/react-native/linear/pen-2";
import { QuoteIcon } from "@solar-icons/react-native/linear/quote";
import React from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { MobileChip } from "../../components/native/index.ts";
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
  readonly canSave: boolean;
  readonly submitting: boolean;
  readonly onSelectTarget: (target: CaptureTarget) => void;
  readonly onToggleSpaceOptions: () => void;
  readonly onCommand: (command: CaptureToolbarCommand) => void;
  readonly onTogglePreview: () => void;
  readonly onSubmit: () => void;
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
 * Linear + Flomo inspired Dual-Layer Sticky Quick Capture dock sitting flush (0dp seam)
 * above the soft keyboard:
 * - Upper slim pill row: destination target toggles cleanly separated from Space dot pill
 *   (hidden when `target === "daily"`) and `#` tag quick-browse.
 * - Lower 5-icon formatting strip (`[[`, Bold, `☑`, Quote, Preview) + right-aligned primary Save pill.
 */
export function CaptureAccessoryToolbar({
  target,
  selectedSpaceName,
  selectedSpaceColor,
  optionsExpanded,
  isPreview,
  canSave,
  submitting,
  onSelectTarget,
  onToggleSpaceOptions,
  onCommand,
  onTogglePreview,
  onSubmit,
}: CaptureAccessoryToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const iconColor = theme.colors.foreground;
  const mutedIconColor = theme.colors.mutedForeground;
  const activeColor = theme.colors.actionTint;
  const pressScale = theme.effectiveReducedMotion ? 1 : 0.97;

  const fire = (fn: () => void): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    fn();
  };

  const formatItems: readonly FormatIconItem[] = [
    {
      key: "wikilink",
      label: t("mobile.doc.toolbarLink"),
      disabled: isPreview,
      icon: <LinkIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("wikilink")),
    },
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
      key: "checklist",
      label: t("mobile.doc.toolbarChecklist"),
      disabled: isPreview,
      icon: <CheckSquareIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("checklist")),
    },
    {
      key: "blockquote",
      label: t("editor.blockquote"),
      disabled: isPreview,
      icon: <QuoteIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("blockquote")),
    },
    {
      key: "preview",
      label: isPreview ? t("mobile.doc.editMode") : t("editor.codeMermaidPreview"),
      active: isPreview,
      icon: isPreview ? (
        <Pen2Icon size={19} color={activeColor} />
      ) : (
        <EyeIcon size={19} color={iconColor} />
      ),
      onPress: () => fire(onTogglePreview),
    },
  ];

  return (
    <View
      testID="capture-dual-layer-dock"
      style={[
        styles.dock,
        {
          backgroundColor: theme.colors.canvas,
          borderTopColor: theme.colors.hairline,
        },
      ]}
    >
      {/* Upper slim pill row (thumb-zone target, space dot & quick tag browse) */}
      <View
        accessibilityLabel={t("mobile.capture.targetLabel")}
        style={[styles.pillRowWrap, { borderBottomColor: theme.colors.hairline }]}
      >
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
            style={[styles.pillSeparator, { backgroundColor: theme.colors.hairline }]}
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

      {/* Lower 5-icon formatting strip + right-aligned primary Save pill */}
      <View style={styles.actionRow}>
        <View style={styles.iconsRow}>
          {formatItems.map((item) => (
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
                  opacity = 0.4;
                } else if (pressed) {
                  opacity = 0.72;
                }
                let bg = "transparent";
                if (item.active) {
                  bg = theme.colors.actionTintSubtle;
                } else if (pressed && !item.disabled) {
                  bg = theme.colors.subtleSurface;
                }
                return [
                  styles.toolBtn,
                  {
                    borderRadius: theme.radii.control,
                    backgroundColor: bg,
                    opacity,
                  },
                ];
              }}
            >
              {item.icon}
            </Pressable>
          ))}
        </View>

        <Pressable
          testID="capture-save-btn"
          accessibilityRole="button"
          accessibilityLabel={
            submitting ? t("mobile.capture.submittingBtn") : t("mobile.capture.submitBtn")
          }
          accessibilityState={{ disabled: !canSave }}
          disabled={!canSave}
          hitSlop={4}
          onPress={onSubmit}
          style={({ pressed }) => [
            styles.savePill,
            {
              backgroundColor: canSave ? theme.colors.actionTint : theme.colors.subtleSurface,
              borderRadius: theme.radii.pill,
              opacity: pressed && canSave ? 0.86 : 1,
              transform: [{ scale: pressed && canSave ? pressScale : 1 }],
            },
          ]}
        >
          {submitting ? (
            <ActivityIndicator size="small" color={theme.colors.actionTintOnSolid} />
          ) : (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[
                styles.savePillText,
                {
                  color: canSave
                    ? theme.colors.actionTintOnSolid
                    : theme.colors.mutedForeground,
                  opacity: canSave ? 1 : 0.45,
                },
              ]}
            >
              {t("mobile.common.save")}
            </Text>
          )}
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  dock: {
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  pillRowWrap: {
    paddingVertical: 7,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  pillScrollContent: {
    paddingHorizontal: 12,
    alignItems: "center",
    gap: 8,
  },
  pillSeparator: {
    width: 1,
    height: 18,
    marginHorizontal: 2,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 10,
    paddingVertical: 4,
    gap: 8,
  },
  iconsRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
    flexShrink: 1,
  },
  toolBtn: {
    minWidth: 44,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
  boldGlyph: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: "800",
  },
  savePill: {
    minWidth: 76,
    minHeight: 48,
    paddingHorizontal: 18,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  savePillText: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
});
