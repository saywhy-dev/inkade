import type {
  DocumentKind,
  MobileCanvasSelectionState,
  MobileEditorCommand,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArrowDownIcon } from "@solar-icons/react-native/linear/arrow-down";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CodeIcon } from "@solar-icons/react-native/linear/code";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { KeyboardOffIcon } from "@solar-icons/react-native/linear/keyboard-off";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { ListCollapseIcon } from "@solar-icons/react-native/linear/list-collapse";
import { ListIndentDecreaseIcon } from "@solar-icons/react-native/linear/list-indent-decrease";
import { ListIndentIncreaseIcon } from "@solar-icons/react-native/linear/list-indent-increase";
import { QuoteIcon } from "@solar-icons/react-native/linear/quote";
import { SlashSquareIcon } from "@solar-icons/react-native/linear/slash-square";
import { TextBoldIcon } from "@solar-icons/react-native/linear/text-bold";
import { TextHeadingIcon } from "@solar-icons/react-native/linear/text-heading";
import { TextItalicIcon } from "@solar-icons/react-native/linear/text-italic";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import { UndoRightRoundIcon } from "@solar-icons/react-native/linear/undo-right-round";
import React, { useMemo } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  resolveEditorToolbarSpec,
  type EditorToolbarItemId,
  type EditorToolbarItemSpec,
} from "./editor-canvas-protocol.ts";
import { resolveKeyboardStickyView } from "./keyboard-sticky-adapter.ts";
import { useActiveKeyboardHeight } from "./useActiveKeyboardHeight.ts";

export {
  resolveKeyboardStickyView,
  type KeyboardStickyViewProps,
  type NativeKeyboardStickyViewComponent,
} from "./keyboard-sticky-adapter.ts";

export interface MobileEditorKeyboardToolbarProps {
  readonly docKind: DocumentKind;
  readonly selection: MobileCanvasSelectionState | null;
  readonly keyboardVisible?: boolean | undefined;
  readonly formatMatrixOpen?: boolean | undefined;
  readonly onToggleFormatMatrix?: (() => void) | undefined;
  readonly onExecCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly onOpenTrigger: (kind: "wikilink" | "tag" | "slash") => void;
  readonly onDismissKeyboard: () => void;
  readonly testID?: string | undefined;
}

function renderToolbarIcon(
  id: EditorToolbarItemId,
  color: string,
  aaGlyph: string,
): React.ReactElement {
  const size = 20;
  switch (id) {
    case "formatMatrix":
      return (
        <Text maxFontSizeMultiplier={1.15} style={[styles.aaGlyph, { color }]}>
          {aaGlyph}
        </Text>
      );
    case "blockMenu":
      return <SlashSquareIcon size={size} color={color} />;
    case "wikilink":
      return <LinkIcon size={size} color={color} />;
    case "tag":
      return <HashtagIcon size={size} color={color} />;
    case "heading":
      return <TextHeadingIcon size={size} color={color} />;
    case "taskList":
      return <ChecklistMinimalisticIcon size={size} color={color} />;
    case "blockquote":
      return <QuoteIcon size={size} color={color} />;
    case "code":
      return <CodeIcon size={size} color={color} />;
    case "bold":
      return <TextBoldIcon size={size} color={color} />;
    case "italic":
      return <TextItalicIcon size={size} color={color} />;
    case "undo":
      return <UndoLeftRoundIcon size={size} color={color} />;
    case "redo":
      return <UndoRightRoundIcon size={size} color={color} />;
    case "outdent":
      return <ListIndentDecreaseIcon size={size} color={color} />;
    case "indent":
      return <ListIndentIncreaseIcon size={size} color={color} />;
    case "moveUp":
      return <ArrowUpIcon size={size} color={color} />;
    case "moveDown":
      return <ArrowDownIcon size={size} color={color} />;
    case "zoomIn":
      return <ListCollapseIcon size={size} color={color} />;
    case "dismissKeyboard":
      return <KeyboardOffIcon size={size} color={color} />;
  }
}

export function MobileEditorKeyboardToolbar({
  docKind,
  selection,
  keyboardVisible,
  formatMatrixOpen = false,
  onToggleFormatMatrix,
  onExecCommand,
  onOpenTrigger,
  onDismissKeyboard,
  testID,
}: MobileEditorKeyboardToolbarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const measuredKeyboardHeight = useActiveKeyboardHeight();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const isKeyboardOpen = keyboardVisible ?? measuredKeyboardHeight > 0;
  const showPinnedDismiss = isKeyboardOpen || formatMatrixOpen;
  const touchSize = Math.max(48, theme.spacing.touchTarget);
  const spec = useMemo(
    () => resolveEditorToolbarSpec(docKind, selection, { formatMatrixOpen }),
    [docKind, formatMatrixOpen, selection],
  );
  const StickyView = resolveKeyboardStickyView();
  const aaGlyph = t("mobile.doc.typographyGlyph");

  const handlePressItem = (item: EditorToolbarItemSpec): void => {
    if (item.disabled) return;
    void triggerSelectionHaptic(hapticsEnabled);
    if (item.kind === "dismiss") {
      Keyboard.dismiss();
      onDismissKeyboard();
      return;
    }
    if (item.kind === "formatMatrix") {
      onToggleFormatMatrix?.();
      return;
    }
    if (item.kind === "blockMenu" || item.kind === "trigger") {
      onOpenTrigger(item.triggerKind ?? "slash");
      return;
    }
    if (item.command) {
      onExecCommand(item.command);
    }
  };

  const barContent = (
    <View
      testID={testID}
      style={[
        styles.bar,
        {
          backgroundColor: theme.colors.popover || theme.colors.card,
          borderTopColor: theme.colors.border,
          borderTopWidth: Math.max(StyleSheet.hairlineWidth, theme.borderWidth),
          paddingBottom: formatMatrixOpen ? 4 : insets.bottom + 4,
        },
      ]}
    >
      <ScrollView
        horizontal
        keyboardShouldPersistTaps="always"
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
        style={styles.scrollWrap}
      >
        {spec.scrollableItems.map((item) => {
          const iconColor = item.active ? theme.colors.primary : theme.colors.foreground;
          const activeBg = item.active ? theme.colors.subtle : "transparent";
          const activeBorder = item.active ? theme.colors.primary : "transparent";
          return (
            <Pressable
              key={item.id}
              testID={`editor-toolbar-${item.id}`}
              accessibilityRole="button"
              accessibilityLabel={t(item.labelKey)}
              accessibilityState={{ selected: item.active, disabled: item.disabled }}
              disabled={item.disabled}
              onPress={() => handlePressItem(item)}
              style={({ pressed }) => [
                styles.toolBtn,
                {
                  minWidth: touchSize,
                  minHeight: touchSize,
                  borderRadius: theme.radii.control,
                  backgroundColor: pressed ? theme.colors.surfaceActive : activeBg,
                  borderColor: activeBorder,
                  borderWidth: item.active ? Math.max(1, theme.borderWidth) : 0,
                  opacity: item.disabled ? 0.34 : 1,
                },
              ]}
            >
              {renderToolbarIcon(item.id, iconColor, aaGlyph)}
            </Pressable>
          );
        })}
      </ScrollView>

      {showPinnedDismiss ? (
        <View style={styles.pinnedRightSlot}>
          <View style={[styles.divider, { backgroundColor: theme.colors.border }]} />

          <Pressable
            testID="editor-toolbar-dismissKeyboard"
            accessibilityRole="button"
            accessibilityLabel={t(spec.dismissItem.labelKey)}
            onPress={() => handlePressItem(spec.dismissItem)}
            style={({ pressed }) => [
              styles.dismissBtn,
              {
                minWidth: touchSize,
                minHeight: touchSize,
                borderRadius: theme.radii.control,
                backgroundColor: pressed ? theme.colors.surfaceActive : "transparent",
              },
            ]}
          >
            {renderToolbarIcon("dismissKeyboard", theme.colors.mutedForeground, aaGlyph)}
          </Pressable>
        </View>
      ) : null}
    </View>
  );

  if (StickyView && !formatMatrixOpen) {
    return (
      <StickyView
        offset={{ closed: 0, opened: insets.bottom }}
        style={styles.stickyRoot}
      >
        {barContent}
      </StickyView>
    );
  }

  return (
    <View
      style={[
        styles.fallbackRoot,
        !formatMatrixOpen
          ? { marginBottom: Math.max(0, measuredKeyboardHeight - insets.bottom) }
          : undefined,
      ]}
    >
      {barContent}
    </View>
  );
}

const styles = StyleSheet.create({
  stickyRoot: {
    width: "100%",
  },
  fallbackRoot: {
    width: "100%",
  },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 6,
    paddingLeft: 8,
    paddingRight: 6,
    minHeight: 56,
  },
  scrollWrap: {
    flex: 1,
  },
  scrollContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingRight: 8,
  },
  toolBtn: {
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  aaGlyph: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: "700",
  },
  pinnedRightSlot: {
    flexDirection: "row",
    alignItems: "center",
    flexShrink: 0,
  },
  divider: {
    width: 1,
    height: 24,
    marginHorizontal: 4,
  },
  dismissBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
  },
});
