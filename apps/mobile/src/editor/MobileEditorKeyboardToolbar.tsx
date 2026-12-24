import type { DocumentKind } from "@inkade/core";
import type {
  MobileCanvasSelectionState,
  MobileCanvasTriggerKind,
  MobileEditorCommand,
} from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import { AddSquareIcon } from "@solar-icons/react-native/linear/add-square";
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
import { TextHeadingIcon } from "@solar-icons/react-native/linear/text-heading";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import { UndoRightRoundIcon } from "@solar-icons/react-native/linear/undo-right-round";
import React, { useMemo } from "react";
import {
  Keyboard,
  Platform,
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
  resolveEditBottomDockState,
  resolveEditorToolbarSpec,
  type EditorToolbarItemId,
  type EditorToolbarItemSpec,
} from "./editor-canvas-protocol.ts";
import { resolveKeyboardStickyView } from "./keyboard-sticky-adapter.ts";
import { useActiveKeyboardHeight } from "./useActiveKeyboardHeight.ts";
import { MOBILE_CANVAS_MODES } from "@inkade/core/pure";

export {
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
  readonly onOpenTrigger: (
    kind:
      | Extract<MobileCanvasTriggerKind, "wikilink">
      | Extract<MobileCanvasTriggerKind, "tag">
      | Extract<MobileCanvasTriggerKind, "slash">,
  ) => void;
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
      return <Text maxFontSizeMultiplier={1.15} style={[styles.aaGlyph, { color }]}>{aaGlyph}</Text>;
    case "blockMenu":
      return <AddSquareIcon size={size} color={color} />;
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
      return <Text maxFontSizeMultiplier={1.15} style={[styles.boldGlyph, { color }]}>B</Text>;
    case "italic":
      return <Text maxFontSizeMultiplier={1.15} style={[styles.italicGlyph, { color }]}>I</Text>;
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

function ToolbarScrollItem({
  item,
  aaGlyph,
  onPress,
}: {
  readonly item: EditorToolbarItemSpec;
  readonly aaGlyph: string;
  readonly onPress: (item: EditorToolbarItemSpec) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const iconColor = item.active ? theme.colors.actionTint : theme.colors.foreground;
  const activeBg = item.active ? theme.colors.actionTintSubtle : "transparent";

  return (
    <Pressable
      testID={`editor-toolbar-${item.id}`}
      accessibilityRole="button"
      accessibilityLabel={t(item.labelKey)}
      accessibilityState={{ selected: item.active, disabled: item.disabled }}
      disabled={item.disabled}
      hitSlop={{ top: 4, bottom: 4, left: 1, right: 1 }}
      onPress={() => onPress(item)}
      style={({ pressed }) => [
        styles.toolBtn,
        {
          borderRadius: theme.radii.control,
          backgroundColor: pressed ? theme.colors.subtleSurface : activeBg,
          opacity: item.disabled ? 0.34 : 1,
        },
      ]}
    >
      {renderToolbarIcon(item.id, iconColor, aaGlyph)}
    </Pressable>
  );
}

function ToolbarPinnedDismiss({
  item,
  aaGlyph,
  onPress,
}: {
  readonly item: EditorToolbarItemSpec;
  readonly aaGlyph: string;
  readonly onPress: (item: EditorToolbarItemSpec) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={styles.pinnedRightSlot}>
      <View style={[styles.divider, { backgroundColor: theme.colors.hairline }]} />
      <Pressable
        testID="editor-toolbar-dismissKeyboard"
        accessibilityRole="button"
        accessibilityLabel={t(item.labelKey)}
        hitSlop={4}
        onPress={() => onPress(item)}
        style={({ pressed }) => [
          styles.dismissBtn,
          {
            borderRadius: theme.radii.control,
            backgroundColor: pressed ? theme.colors.subtleSurface : "transparent",
          },
        ]}
      >
        {renderToolbarIcon("dismissKeyboard", theme.colors.statusIconForeground, aaGlyph)}
      </Pressable>
    </View>
  );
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
  const spec = useMemo(
    () => resolveEditorToolbarSpec(docKind, selection, { formatMatrixOpen }),
    [docKind, formatMatrixOpen, selection],
  );
  const StickyView = resolveKeyboardStickyView();
  const dockState = resolveEditBottomDockState({
    mode: MOBILE_CANVAS_MODES.byKey.Edit,
    findOpen: false,
    formatMatrixOpen,
    keyboardHeight: isKeyboardOpen ? Math.max(measuredKeyboardHeight, 1) : 0,
    insetBottom: insets.bottom,
    usesNativeSticky: StickyView !== null,
  });
  const aaGlyph = t("mobile.doc.typographyGlyph");

  const handlePressItem = (item: EditorToolbarItemSpec): void => {
    if (item.disabled) return;
    void triggerSelectionHaptic(hapticsEnabled);
    if (item.kind === "dismiss") {
      onDismissKeyboard();
      Keyboard.dismiss();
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
    if (item.command) onExecCommand(item.command);
  };

  const barContent = (
    <View
      testID={testID}
      style={[
        styles.bar,
        {
          backgroundColor: theme.colors.canvas,
          borderTopColor: theme.colors.hairline,
          borderTopWidth: StyleSheet.hairlineWidth,
          paddingLeft: Math.max(insets.left, 8),
          paddingRight: Math.max(insets.right, 6),
          paddingBottom: formatMatrixOpen && !isKeyboardOpen ? 4 : insets.bottom + 4,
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
        {spec.scrollableItems.map((item) => (
          <ToolbarScrollItem key={item.id} item={item} aaGlyph={aaGlyph} onPress={handlePressItem} />
        ))}
      </ScrollView>
      {isKeyboardOpen || formatMatrixOpen ? (
        <ToolbarPinnedDismiss item={spec.dismissItem} aaGlyph={aaGlyph} onPress={handlePressItem} />
      ) : null}
    </View>
  );

  if (StickyView && dockState.toolbarUseSticky) {
    return (
      <StickyView offset={{ closed: 0, opened: insets.bottom }} style={styles.stickyRoot}>
        {barContent}
      </StickyView>
    );
  }

  return (
    <View
      style={[
        styles.fallbackRoot,
        dockState.toolbarFallbackMarginBottom > 0
          ? { marginBottom: dockState.toolbarFallbackMarginBottom }
          : undefined,
      ]}
    >
      {barContent}
    </View>
  );
}

const styles = StyleSheet.create({
  stickyRoot: { width: "100%" },
  fallbackRoot: { width: "100%" },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    paddingTop: 6,
    paddingLeft: 8,
    paddingRight: 6,
    minHeight: 54,
  },
  scrollWrap: { flex: 1 },
  scrollContent: { flexDirection: "row", alignItems: "center", gap: 3, paddingRight: 12 },
  toolBtn: { minWidth: 46, height: 42, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  aaGlyph: { fontSize: 16, lineHeight: 20, fontWeight: "700" },
  boldGlyph: { fontSize: 16, lineHeight: 20, fontWeight: "800" },
  italicGlyph: {
    fontSize: 16,
    lineHeight: 20,
    fontStyle: "italic",
    fontWeight: "600",
    fontFamily: Platform.select({ ios: "Georgia", android: "serif", default: "serif" }),
  },
  pinnedRightSlot: { flexDirection: "row", alignItems: "center", flexShrink: 0 },
  divider: { width: 1, height: 24, marginLeft: 6, marginRight: 4 },
  dismissBtn: { minWidth: 44, height: 42, alignItems: "center", justifyContent: "center" },
});
