import { useInkadeTranslation } from "@inkade/i18n";
import { CheckSquareIcon } from "@solar-icons/react-native/linear/check-square";
import { EyeIcon } from "@solar-icons/react-native/linear/eye";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { KeyboardIcon } from "@solar-icons/react-native/linear/keyboard";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { Microphone2Icon } from "@solar-icons/react-native/linear/microphone-2";
import { Pen2Icon } from "@solar-icons/react-native/linear/pen-2";
import { TextBoldIcon } from "@solar-icons/react-native/linear/text-bold";
import { TextItalicIcon } from "@solar-icons/react-native/linear/text-italic";
import React from "react";
import { Keyboard, Pressable, ScrollView, StyleSheet, View } from "react-native";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export type CaptureToolbarCommand =
  | "bold"
  | "italic"
  | "checklist"
  | "wikilink"
  | "tag"
  | "voiceToggle";

export interface CaptureAccessoryToolbarProps {
  readonly isPreview: boolean;
  readonly voiceActive?: boolean | undefined;
  readonly keyboardVisible?: boolean | undefined;
  readonly onCommand: (command: CaptureToolbarCommand) => void;
  readonly onTogglePreview: () => void;
}

interface ToolbarItem {
  readonly key: string;
  readonly label: string;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly icon: React.ReactNode;
  readonly onPress: () => void;
}

/**
 * Thumb-friendly 44x44 native keyboard accessory toolbar for Quick Capture
 * (`B`, `I`, `☑`, `[[`, `#`, Voice Toggle, Preview, Dismiss Keyboard).
 */
export function CaptureAccessoryToolbar({
  isPreview,
  voiceActive = false,
  keyboardVisible = true,
  onCommand,
  onTogglePreview,
}: CaptureAccessoryToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const touchSize = Math.max(44, theme.spacing.touchTarget);

  const iconColor = theme.colors.foreground;
  const mutedIconColor = theme.colors.mutedForeground;
  const activeColor = theme.colors.primary;

  const fire = (fn: () => void): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    fn();
  };

  let voiceIconColor = iconColor;
  if (voiceActive) {
    voiceIconColor = activeColor;
  } else if (isPreview) {
    voiceIconColor = mutedIconColor;
  }

  const items: readonly ToolbarItem[] = [
    {
      key: "bold",
      label: t("mobile.doc.toolbarBold"),
      disabled: isPreview,
      icon: <TextBoldIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("bold")),
    },
    {
      key: "italic",
      label: t("mobile.doc.toolbarItalic"),
      disabled: isPreview,
      icon: <TextItalicIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("italic")),
    },
    {
      key: "checklist",
      label: t("mobile.doc.toolbarChecklist"),
      disabled: isPreview,
      icon: <CheckSquareIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("checklist")),
    },
    {
      key: "wikilink",
      label: t("mobile.doc.toolbarLink"),
      disabled: isPreview,
      icon: <LinkIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("wikilink")),
    },
    {
      key: "tag",
      label: t("mobile.doc.toolbarTag"),
      disabled: isPreview,
      icon: <HashtagIcon size={19} color={isPreview ? mutedIconColor : iconColor} />,
      onPress: () => fire(() => onCommand("tag")),
    },
    {
      key: "voiceToggle",
      label: t("mobile.capture.voiceTranscript"),
      active: voiceActive,
      disabled: isPreview,
      icon: <Microphone2Icon size={19} color={voiceIconColor} />,
      onPress: () => fire(() => onCommand("voiceToggle")),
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
      style={[
        styles.bar,
        {
          backgroundColor: theme.colors.background,
          borderTopWidth: Math.max(StyleSheet.hairlineWidth, theme.borderWidth),
          borderTopColor: theme.colors.border,
        },
      ]}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        style={styles.scrollFlex}
        contentContainerStyle={[
          styles.scrollRow,
          !keyboardVisible ? styles.scrollRowEven : undefined,
        ]}
      >
        {items.map((item) => (
          <Pressable
            key={item.key}
            accessibilityRole="button"
            accessibilityLabel={item.label}
            accessibilityState={{
              selected: Boolean(item.active),
              disabled: Boolean(item.disabled),
            }}
            disabled={item.disabled}
            onPress={item.onPress}
            style={({ pressed }) => {
              let opacity = 1;
              if (item.disabled) {
                opacity = 0.42;
              } else if (pressed) {
                opacity = 0.72;
              }
              return [
                styles.toolBtn,
                {
                  width: touchSize,
                  height: touchSize,
                  borderRadius: theme.radii.control,
                  backgroundColor: item.active ? theme.colors.subtle : "transparent",
                  opacity,
                },
              ];
            }}
          >
            {item.icon}
          </Pressable>
        ))}
      </ScrollView>

      {keyboardVisible ? (
        <>
          <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

          <Pressable
            accessibilityRole="button"
            accessibilityLabel={t("mobile.doc.toolbarDismissKeyboard")}
            onPress={() => fire(() => Keyboard.dismiss())}
            style={({ pressed }) => [
              styles.toolBtn,
              {
                width: touchSize,
                height: touchSize,
                borderRadius: theme.radii.control,
                opacity: pressed ? 0.72 : 1,
              },
            ]}
          >
            <KeyboardIcon size={20} color={theme.colors.mutedForeground} />
          </Pressable>
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  bar: {
    flexDirection: "row",
    alignItems: "center",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    paddingVertical: 4,
    gap: 4,
  },
  scrollFlex: {
    flex: 1,
  },
  scrollRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  scrollRowEven: {
    flexGrow: 1,
    justifyContent: "space-between",
    paddingHorizontal: 4,
  },
  toolBtn: {
    width: 44,
    height: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  divider: {
    width: StyleSheet.hairlineWidth,
    height: 24,
    marginHorizontal: 2,
  },
});
