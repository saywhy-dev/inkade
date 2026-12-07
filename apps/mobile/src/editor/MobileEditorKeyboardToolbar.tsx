import type {
  DocumentKind,
  MobileCanvasSelectionState,
  MobileEditorCommand,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { AddIcon } from "@solar-icons/react-native/linear/add";
import { ArrowDownIcon } from "@solar-icons/react-native/linear/arrow-down";
import { ArrowUpIcon } from "@solar-icons/react-native/linear/arrow-up";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CodeIcon } from "@solar-icons/react-native/linear/code";
import { HashtagIcon } from "@solar-icons/react-native/linear/hashtag";
import { KeyboardOffIcon } from "@solar-icons/react-native/linear/keyboard-off";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { ListIndentDecreaseIcon } from "@solar-icons/react-native/linear/list-indent-decrease";
import { ListIndentIncreaseIcon } from "@solar-icons/react-native/linear/list-indent-increase";
import { TargetIcon } from "@solar-icons/react-native/linear/target";
import { TextBoldIcon } from "@solar-icons/react-native/linear/text-bold";
import { TextItalicIcon } from "@solar-icons/react-native/linear/text-italic";
import React, { useMemo } from "react";
import {
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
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
  readonly onExecCommand: (command: MobileEditorCommand) => void;
  readonly onOpenTrigger: (kind: "wikilink" | "tag" | "slash") => void;
  readonly onDismissKeyboard: () => void;
  readonly testID?: string | undefined;
}

function renderToolbarIcon(id: EditorToolbarItemId, color: string): React.ReactElement {
  const size = 20;
  switch (id) {
    case "blockMenu":
      return <AddIcon size={size} color={color} />;
    case "bold":
      return <TextBoldIcon size={size} color={color} />;
    case "italic":
      return <TextItalicIcon size={size} color={color} />;
    case "code":
      return <CodeIcon size={size} color={color} />;
    case "taskList":
      return <ChecklistMinimalisticIcon size={size} color={color} />;
    case "wikilink":
      return <LinkIcon size={size} color={color} />;
    case "tag":
      return <HashtagIcon size={size} color={color} />;
    case "outdent":
      return <ListIndentDecreaseIcon size={size} color={color} />;
    case "indent":
      return <ListIndentIncreaseIcon size={size} color={color} />;
    case "moveUp":
      return <ArrowUpIcon size={size} color={color} />;
    case "moveDown":
      return <ArrowDownIcon size={size} color={color} />;
    case "zoomIn":
      return <TargetIcon size={size} color={color} />;
    case "dismissKeyboard":
      return <KeyboardOffIcon size={size} color={color} />;
  }
}

export function MobileEditorKeyboardToolbar({
  docKind,
  selection,
  keyboardVisible,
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
  const touchSize = Math.max(44, theme.spacing.touchTarget);
  const spec = useMemo(() => resolveEditorToolbarSpec(docKind, selection), [docKind, selection]);
  const StickyView = resolveKeyboardStickyView();

  const handlePressItem = (item: EditorToolbarItemSpec): void => {
    if (item.disabled) return;
    void triggerSelectionHaptic(hapticsEnabled);
    if (item.kind === "dismiss") {
      Keyboard.dismiss();
      onDismissKeyboard();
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
          paddingBottom: insets.bottom + 4,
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
                  borderWidth: item.active ? theme.borderWidth : 0,
                  opacity: item.disabled ? 0.34 : 1,
                },
              ]}
            >
              {renderToolbarIcon(item.id, iconColor)}
            </Pressable>
          );
        })}
      </ScrollView>

      {isKeyboardOpen ? (
        <>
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
            {renderToolbarIcon("dismissKeyboard", theme.colors.mutedForeground)}
          </Pressable>
        </>
      ) : null}
    </View>
  );

  if (StickyView) {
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
        { marginBottom: Math.max(0, measuredKeyboardHeight - insets.bottom) },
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
    minHeight: 54,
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
    minWidth: 44,
    minHeight: 44,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  divider: {
    width: StyleSheet.hairlineWidth,
    height: 24,
    marginHorizontal: 4,
  },
  dismissBtn: {
    minWidth: 48,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
});
