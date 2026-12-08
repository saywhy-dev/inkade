import type {
  HighlightColor,
  MobileCanvasSelectionState,
  MobileEditorCommand,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { ArrowLeftDownIcon } from "@solar-icons/react-native/linear/arrow-left-down";
import { BackspaceIcon } from "@solar-icons/react-native/linear/backspace";
import { CalendarDateIcon } from "@solar-icons/react-native/linear/calendar-date";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CloseIcon } from "@solar-icons/react-native/linear/close";
import { CodeIcon } from "@solar-icons/react-native/linear/code";
import { InfoCircleIcon } from "@solar-icons/react-native/linear/info-circle";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { ListIndentDecreaseIcon } from "@solar-icons/react-native/linear/list-indent-decrease";
import { ListIndentIncreaseIcon } from "@solar-icons/react-native/linear/list-indent-increase";
import { ListOrderedIcon } from "@solar-icons/react-native/linear/list-ordered";
import { ListUnorderedIcon } from "@solar-icons/react-native/linear/list-unordered";
import { MinusIcon } from "@solar-icons/react-native/linear/minus";
import { QuoteIcon } from "@solar-icons/react-native/linear/quote";
import { TableIcon } from "@solar-icons/react-native/linear/table";
import { TextBoldIcon } from "@solar-icons/react-native/linear/text-bold";
import { TextCrossIcon } from "@solar-icons/react-native/linear/text-cross";
import { TextItalicIcon } from "@solar-icons/react-native/linear/text-italic";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import { UndoRightRoundIcon } from "@solar-icons/react-native/linear/undo-right-round";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";

export const FORMAT_MATRIX_HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  "amber",
  "emerald",
  "blue",
  "rose",
] as const;

const HIGHLIGHT_COLOR_LABEL_KEYS: Readonly<
  Record<
    HighlightColor,
    | "mobile.highlights.colorAmber"
    | "mobile.highlights.colorEmerald"
    | "mobile.highlights.colorBlue"
    | "mobile.highlights.colorRose"
  >
> = {
  amber: "mobile.highlights.colorAmber",
  emerald: "mobile.highlights.colorEmerald",
  blue: "mobile.highlights.colorBlue",
  rose: "mobile.highlights.colorRose",
};

export type FormatMatrixTileZone = "inner" | "outer" | "accent";

export interface MobileEditorFormatMatrixProps {
  readonly visible: boolean;
  readonly selection: MobileCanvasSelectionState | null;
  readonly onExecCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly onOpenTrigger: (kind: "wikilink" | "tag" | "slash") => void;
  readonly onClose: () => void;
  readonly testID?: string | undefined;
}

interface MatrixTileProps {
  readonly testID: string;
  readonly label: string;
  readonly caption?: string | undefined;
  readonly zone: FormatMatrixTileZone;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly onPress: () => void;
  readonly children: React.ReactNode;
}

function MatrixTile({
  testID,
  label,
  caption,
  zone,
  active = false,
  disabled = false,
  onPress,
  children,
}: MatrixTileProps): React.ReactElement {
  const { theme } = useMobileTheme();

  let bgColor = theme.colors.card;
  if (active) {
    bgColor = theme.colors.subtle;
  } else if (zone === "outer") {
    bgColor = theme.colors.muted;
  } else if (zone === "accent") {
    bgColor = theme.colors.primary;
  }

  let borderColor = theme.colors.border;
  if (active || zone === "accent") {
    borderColor = theme.colors.primary;
  }

  const captionColor = zone === "accent" ? theme.colors.onPrimary : theme.colors.mutedForeground;

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => {
        let opacity = 1;
        if (disabled) {
          opacity = 0.36;
        } else if (pressed) {
          opacity = 0.78;
        }
        return [
          styles.tile,
          {
            backgroundColor: bgColor,
            borderColor,
            borderWidth: active ? Math.max(1, theme.borderWidth) : StyleSheet.hairlineWidth,
            borderRadius: theme.radii.control,
            opacity,
          },
        ];
      }}
    >
      {children}
      {caption ? (
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.1}
          style={[styles.tileCaption, { color: active ? theme.colors.primary : captionColor }]}
        >
          {caption}
        </Text>
      ) : null}
    </Pressable>
  );
}

/**
 * Bear 2 inspired 4x6 color-zoned touch format matrix docked flush at the bottom of Edit Mode.
 * Outer structure/action keys sit on a soft shaded surface while inner formatting keys stay crisp.
 */
export function MobileEditorFormatMatrix({
  visible,
  selection,
  onExecCommand,
  onOpenTrigger,
  onClose,
  testID,
}: MobileEditorFormatMatrixProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  if (!visible) return null;

  const activeMarks = new Set(selection?.activeMarks ?? []);
  const activeBlock = selection?.activeBlock ?? null;
  const canOutdent = selection ? selection.canOutdent : true;
  const canIndent = selection ? selection.canIndent : true;
  const canUndo = selection ? selection.canUndo : true;
  const canRedo = selection ? selection.canRedo : true;

  const fireCommand = (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onExecCommand(command, payload);
  };

  const iconColor = (active: boolean): string =>
    active ? theme.colors.primary : theme.colors.foreground;

  return (
    <View
      testID={testID ?? "editor-format-matrix"}
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.background,
          borderTopColor: theme.colors.border,
          paddingBottom: Math.max(insets.bottom, 10),
        },
      ]}
    >
      <View style={styles.headerStrip}>
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.headerTitle, { color: theme.colors.mutedForeground }]}
        >
          {t("mobile.editor.formatMatrixTitle")}
        </Text>
        <Pressable
          testID="editor-format-matrix-close"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.common.close")}
          hitSlop={8}
          onPress={() => {
            void triggerSelectionHaptic(hapticsEnabled);
            onClose();
          }}
          style={({ pressed }) => [
            styles.closeBtn,
            {
              borderRadius: theme.radii.control,
              backgroundColor: pressed ? theme.colors.surfaceActive : "transparent",
            },
          ]}
        >
          <CloseIcon size={18} color={theme.colors.mutedForeground} />
        </Pressable>
      </View>

      <View style={styles.grid}>
        {/* Row 1: Headings & Structure */}
        <View style={styles.row}>
          <MatrixTile
            testID="format-matrix-h1"
            label={t("editor.heading1")}
            zone="inner"
            active={activeBlock === "heading1"}
            onPress={() => fireCommand("heading1")}
          >
            <Text
              maxFontSizeMultiplier={1.15}
              style={[styles.headingGlyph, { color: iconColor(activeBlock === "heading1") }]}
            >
              H1
            </Text>
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-h2"
            label={t("editor.heading2")}
            zone="inner"
            active={activeBlock === "heading2"}
            onPress={() => fireCommand("heading2")}
          >
            <Text
              maxFontSizeMultiplier={1.15}
              style={[styles.headingGlyph, { color: iconColor(activeBlock === "heading2") }]}
            >
              H2
            </Text>
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-h3"
            label={t("editor.heading3")}
            zone="inner"
            active={activeBlock === "heading3"}
            onPress={() => fireCommand("heading3")}
          >
            <Text
              maxFontSizeMultiplier={1.15}
              style={[styles.headingGlyph, { color: iconColor(activeBlock === "heading3") }]}
            >
              H3
            </Text>
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-table"
            label={t("mobile.editor.insertTable")}
            caption={t("mobile.editor.insertTable")}
            zone="outer"
            onPress={() => fireCommand("insert_table")}
          >
            <TableIcon size={18} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-callout"
            label={t("mobile.editor.insertCallout")}
            caption={t("mobile.editor.insertCallout")}
            zone="outer"
            onPress={() => fireCommand("insert_callout", { kind: "note" })}
          >
            <InfoCircleIcon size={18} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-divider"
            label={t("mobile.editor.insertDivider")}
            caption={t("mobile.editor.insertDivider")}
            zone="outer"
            onPress={() => fireCommand("insert_divider")}
          >
            <MinusIcon size={18} color={theme.colors.foreground} />
          </MatrixTile>
        </View>

        {/* Row 2: Inline Styles */}
        <View style={styles.row}>
          <MatrixTile
            testID="format-matrix-bold"
            label={t("mobile.doc.toolbarBold")}
            zone="inner"
            active={activeMarks.has("bold")}
            onPress={() => fireCommand("bold")}
          >
            <TextBoldIcon size={19} color={iconColor(activeMarks.has("bold"))} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-italic"
            label={t("mobile.doc.toolbarItalic")}
            zone="inner"
            active={activeMarks.has("italic")}
            onPress={() => fireCommand("italic")}
          >
            <TextItalicIcon size={19} color={iconColor(activeMarks.has("italic"))} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-strike"
            label={t("editor.strike")}
            zone="inner"
            active={activeMarks.has("strike")}
            onPress={() => fireCommand("strike")}
          >
            <TextCrossIcon size={19} color={iconColor(activeMarks.has("strike"))} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-code"
            label={t("mobile.doc.toolbarCode")}
            zone="inner"
            active={activeMarks.has("code")}
            onPress={() => fireCommand("code")}
          >
            <CodeIcon size={19} color={iconColor(activeMarks.has("code"))} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-wikilink"
            label={t("mobile.doc.toolbarLink")}
            zone="outer"
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenTrigger("wikilink");
            }}
          >
            <LinkIcon size={19} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-date"
            label={t("mobile.editor.insertDate")}
            caption={t("mobile.editor.insertDate")}
            zone="outer"
            onPress={() => fireCommand("insert_date")}
          >
            <CalendarDateIcon size={18} color={theme.colors.foreground} />
          </MatrixTile>
        </View>

        {/* Row 3: Lists & 4-Color Highlight Swatches */}
        <View style={styles.row}>
          <MatrixTile
            testID="format-matrix-bulletList"
            label={t("editor.bulletList")}
            zone="inner"
            active={activeBlock === "bulletList"}
            onPress={() => fireCommand("bulletList")}
          >
            <ListUnorderedIcon size={19} color={iconColor(activeBlock === "bulletList")} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-orderedList"
            label={t("editor.orderedList")}
            zone="inner"
            active={activeBlock === "orderedList"}
            onPress={() => fireCommand("orderedList")}
          >
            <ListOrderedIcon size={19} color={iconColor(activeBlock === "orderedList")} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-taskList"
            label={t("mobile.doc.toolbarChecklist")}
            zone="inner"
            active={activeBlock === "taskList"}
            onPress={() => fireCommand("taskList")}
          >
            <ChecklistMinimalisticIcon size={19} color={iconColor(activeBlock === "taskList")} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-blockquote"
            label={t("editor.blockquote")}
            zone="inner"
            active={activeBlock === "blockquote"}
            onPress={() => fireCommand("blockquote")}
          >
            <QuoteIcon size={19} color={iconColor(activeBlock === "blockquote")} />
          </MatrixTile>

          <View
            testID="format-matrix-highlight-group"
            style={[
              styles.highlightGroup,
              {
                backgroundColor: theme.colors.card,
                borderColor: theme.colors.border,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.05}
              style={[styles.highlightCaption, { color: theme.colors.mutedForeground }]}
            >
              {t("mobile.editor.highlightColor")}
            </Text>
            <View style={styles.highlightDotsRow}>
              {FORMAT_MATRIX_HIGHLIGHT_COLORS.map((color) => {
                const swatch = theme.colors.highlights[color];
                const colorLabel = t(HIGHLIGHT_COLOR_LABEL_KEYS[color]);
                return (
                  <Pressable
                    key={color}
                    testID={`format-matrix-highlight-${color}`}
                    accessibilityRole="button"
                    accessibilityLabel={`${t("mobile.editor.highlightColor")} ${colorLabel}`}
                    hitSlop={6}
                    onPress={() => fireCommand("toggle_highlight", { color })}
                    style={({ pressed }) => [
                      styles.highlightDotBtn,
                      { opacity: pressed ? 0.7 : 1 },
                    ]}
                  >
                    <View
                      style={[
                        styles.highlightDotOuter,
                        { backgroundColor: swatch.bg, borderColor: swatch.border },
                      ]}
                    >
                      <View
                        style={[styles.highlightDotInner, { backgroundColor: swatch.border }]}
                      />
                    </View>
                  </Pressable>
                );
              })}
            </View>
          </View>
        </View>

        {/* Row 4: Key Loop (Outdent, Indent, Undo, Redo, Backspace, Newline) */}
        <View style={styles.row}>
          <MatrixTile
            testID="format-matrix-outdent"
            label={t("mobile.doc.toolbarOutdent")}
            zone="outer"
            disabled={!canOutdent}
            onPress={() => fireCommand("outdent")}
          >
            <ListIndentDecreaseIcon size={19} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-indent"
            label={t("mobile.doc.toolbarIndent")}
            zone="outer"
            disabled={!canIndent}
            onPress={() => fireCommand("indent")}
          >
            <ListIndentIncreaseIcon size={19} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-undo"
            label={t("outline.undo")}
            zone="inner"
            disabled={!canUndo}
            onPress={() => fireCommand("undo")}
          >
            <UndoLeftRoundIcon size={19} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-redo"
            label={t("outline.redo")}
            zone="inner"
            disabled={!canRedo}
            onPress={() => fireCommand("redo")}
          >
            <UndoRightRoundIcon size={19} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-backspace"
            label={t("mobile.editor.backspace")}
            caption={t("mobile.editor.backspace")}
            zone="outer"
            onPress={() => fireCommand("backspace")}
          >
            <BackspaceIcon size={18} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-newline"
            label={t("mobile.editor.newline")}
            caption={t("mobile.editor.newline")}
            zone="accent"
            onPress={() => fireCommand("insert_newline")}
          >
            <ArrowLeftDownIcon size={18} color={theme.colors.onPrimary} />
          </MatrixTile>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    width: "100%",
    borderTopWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 10,
    paddingTop: 6,
    gap: 6,
  },
  headerStrip: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 4,
    minHeight: 34,
  },
  headerTitle: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  closeBtn: {
    minWidth: 44,
    minHeight: 34,
    alignItems: "center",
    justifyContent: "center",
  },
  grid: {
    gap: 6,
  },
  row: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: 6,
  },
  tile: {
    flex: 1,
    minHeight: 48,
    paddingHorizontal: 2,
    paddingVertical: 4,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
  },
  headingGlyph: {
    fontSize: 15,
    lineHeight: 19,
    fontWeight: "700",
  },
  tileCaption: {
    fontSize: 10.5,
    lineHeight: 13,
    fontWeight: "500",
    textAlign: "center",
  },
  highlightGroup: {
    flex: 2.15,
    minHeight: 48,
    borderWidth: StyleSheet.hairlineWidth,
    paddingHorizontal: 6,
    paddingVertical: 4,
    justifyContent: "center",
    gap: 3,
  },
  highlightCaption: {
    fontSize: 10,
    lineHeight: 12,
    fontWeight: "600",
    textAlign: "center",
  },
  highlightDotsRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-around",
  },
  highlightDotBtn: {
    minWidth: 26,
    minHeight: 26,
    alignItems: "center",
    justifyContent: "center",
  },
  highlightDotOuter: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: "center",
    justifyContent: "center",
  },
  highlightDotInner: {
    width: 10,
    height: 10,
    borderRadius: 5,
  },
});
