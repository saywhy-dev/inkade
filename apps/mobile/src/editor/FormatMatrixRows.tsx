import type {
  HighlightColor,
  MobileCanvasSelectionState,
  MobileEditorCommand,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { BackspaceIcon } from "@solar-icons/react-native/linear/backspace";
import { CalendarDateIcon } from "@solar-icons/react-native/linear/calendar-date";
import { ChecklistMinimalisticIcon } from "@solar-icons/react-native/linear/checklist-minimalistic";
import { CodeIcon } from "@solar-icons/react-native/linear/code";
import { HighlighterIcon } from "@solar-icons/react-native/linear/highlighter";
import { InfoCircleIcon } from "@solar-icons/react-native/linear/info-circle";
import { LinkIcon } from "@solar-icons/react-native/linear/link";
import { ListIndentDecreaseIcon } from "@solar-icons/react-native/linear/list-indent-decrease";
import { ListIndentIncreaseIcon } from "@solar-icons/react-native/linear/list-indent-increase";
import { ListOrderedIcon } from "@solar-icons/react-native/linear/list-ordered";
import { ListUnorderedIcon } from "@solar-icons/react-native/linear/list-unordered";
import { MinusIcon } from "@solar-icons/react-native/linear/minus";
import { QuoteIcon } from "@solar-icons/react-native/linear/quote";
import { TableIcon } from "@solar-icons/react-native/linear/table";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import { UndoRightRoundIcon } from "@solar-icons/react-native/linear/undo-right-round";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import {
  BentReturnIcon,
  FORMAT_MATRIX_HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_LABEL_KEYS,
  keycapStyles,
  MatrixTile,
} from "./FormatMatrixKeycap.tsx";

type FireCommandFn = (
  command: MobileEditorCommand,
  payload?: Readonly<Record<string, unknown>>,
) => void;

const HEADING_MATRIX_TILES = [
  { cmd: "heading1" as const, testID: "format-matrix-h1", glyph: "H1", labelKey: "editor.heading1" as const },
  { cmd: "heading2" as const, testID: "format-matrix-h2", glyph: "H2", labelKey: "editor.heading2" as const },
  { cmd: "heading3" as const, testID: "format-matrix-h3", glyph: "H3", labelKey: "editor.heading3" as const },
] as const;

export function FormatMatrixInlineRow({
  activeBlock,
  activeMarks,
  onFireCommand,
}: {
  readonly activeBlock: string | null;
  readonly activeMarks: ReadonlySet<string>;
  readonly onFireCommand: FireCommandFn;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const iconColor = (active: boolean): string =>
    active ? theme.colors.actionTint : theme.colors.foreground;

  return (
    <View style={keycapStyles.row}>
      {HEADING_MATRIX_TILES.map((tile) => {
        const active = activeBlock === tile.cmd;
        return (
          <MatrixTile
            key={tile.cmd}
            testID={tile.testID}
            label={t(tile.labelKey)}
            zone="inner"
            active={active}
            onPress={() => onFireCommand(tile.cmd)}
          >
            <Text maxFontSizeMultiplier={1.15} style={[keycapStyles.headingGlyph, { color: iconColor(active) }]}>
              {tile.glyph}
            </Text>
          </MatrixTile>
        );
      })}
      <MatrixTile testID="format-matrix-bold" label={t("mobile.doc.toolbarBold")} zone="inner" active={activeMarks.has("bold")} onPress={() => onFireCommand("bold")}>
        <Text maxFontSizeMultiplier={1.15} style={[keycapStyles.boldGlyph, { color: iconColor(activeMarks.has("bold")) }]}>B</Text>
      </MatrixTile>
      <MatrixTile testID="format-matrix-italic" label={t("mobile.doc.toolbarItalic")} zone="inner" active={activeMarks.has("italic")} onPress={() => onFireCommand("italic")}>
        <Text maxFontSizeMultiplier={1.15} style={[keycapStyles.italicGlyph, { color: iconColor(activeMarks.has("italic")) }]}>I</Text>
      </MatrixTile>
      <MatrixTile testID="format-matrix-strike" label={t("editor.strike")} zone="inner" active={activeMarks.has("strike")} onPress={() => onFireCommand("strike")}>
        <View style={keycapStyles.strikeGlyphWrap}>
          <Text maxFontSizeMultiplier={1.15} style={[keycapStyles.strikeGlyph, { color: iconColor(activeMarks.has("strike")) }]}>S</Text>
          <View pointerEvents="none" style={[keycapStyles.strikeBar, { backgroundColor: iconColor(activeMarks.has("strike")) }]} />
        </View>
      </MatrixTile>
    </View>
  );
}

export function FormatMatrixBlocksRow({
  activeBlock,
  activeMarks,
  onFireCommand,
  onOpenWikilink,
}: {
  readonly activeBlock: string | null;
  readonly activeMarks: ReadonlySet<string>;
  readonly onFireCommand: FireCommandFn;
  readonly onOpenWikilink: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const iconColor = (active: boolean): string =>
    active ? theme.colors.actionTint : theme.colors.foreground;

  return (
    <View style={keycapStyles.row}>
      <MatrixTile testID="format-matrix-bulletList" label={t("editor.bulletList")} zone="inner" active={activeBlock === "bulletList"} onPress={() => onFireCommand("bulletList")}>
        <ListUnorderedIcon size={19} color={iconColor(activeBlock === "bulletList")} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-orderedList" label={t("editor.orderedList")} zone="inner" active={activeBlock === "orderedList"} onPress={() => onFireCommand("orderedList")}>
        <ListOrderedIcon size={19} color={iconColor(activeBlock === "orderedList")} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-taskList" label={t("mobile.doc.toolbarChecklist")} zone="inner" active={activeBlock === "taskList"} onPress={() => onFireCommand("taskList")}>
        <ChecklistMinimalisticIcon size={19} color={iconColor(activeBlock === "taskList")} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-blockquote" label={t("editor.blockquote")} zone="inner" active={activeBlock === "blockquote"} onPress={() => onFireCommand("blockquote")}>
        <QuoteIcon size={19} color={iconColor(activeBlock === "blockquote")} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-code" label={t("mobile.doc.toolbarCode")} zone="inner" active={activeMarks.has("code")} onPress={() => onFireCommand("code")}>
        <CodeIcon size={19} color={iconColor(activeMarks.has("code"))} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-wikilink" label={t("mobile.doc.toolbarLink")} zone="inner" onPress={onOpenWikilink}>
        <LinkIcon size={19} color={theme.colors.foreground} />
      </MatrixTile>
    </View>
  );
}

export function FormatMatrixInsertRow({
  onFireCommand,
}: {
  readonly onFireCommand: FireCommandFn;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View style={keycapStyles.row}>
      <MatrixTile testID="format-matrix-table" label={t("mobile.editor.insertTable")} caption={t("mobile.editor.insertTable")} zone="outer" onPress={() => onFireCommand("insert_table")}>
        <TableIcon size={16} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-callout" label={t("mobile.editor.insertCallout")} caption={t("mobile.editor.insertCallout")} zone="outer" onPress={() => onFireCommand("insert_callout", { kind: "note" })}>
        <InfoCircleIcon size={16} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-divider" label={t("mobile.editor.insertDivider")} caption={t("mobile.editor.insertDivider")} zone="outer" onPress={() => onFireCommand("insert_divider")}>
        <MinusIcon size={16} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile
        testID="format-matrix-date"
        label={t("mobile.editor.insertDate")}
        caption={t("mobile.editor.insertDate")}
        zone="outer"
        styleOverride={rowStyles.dateTile}
        contentStyleOverride={rowStyles.dateTileContent}
        onPress={() => onFireCommand("insert_date")}
      >
        <CalendarDateIcon size={15} color={theme.colors.foreground} />
      </MatrixTile>
    </View>
  );
}

export function FormatMatrixHighlightRow({
  activeHighlightColor,
  onSelectHighlight,
  onToggleHighlight,
}: {
  readonly activeHighlightColor: HighlightColor | null;
  readonly onSelectHighlight: (color: HighlightColor) => void;
  readonly onToggleHighlight: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const activeSwatch = activeHighlightColor ? theme.colors.highlights[activeHighlightColor] : null;
  const swatchWellBg = theme.isDark ? "#191B22" : "#DFE2E8";
  const keycapRadius = theme.radii.pill === 0 ? 0 : 9;

  return (
    <View testID="format-matrix-highlight-group" style={keycapStyles.row}>
      <MatrixTile
        testID="format-matrix-highlight-toggle"
        label={t("mobile.editor.highlightColor")}
        caption={t("mobile.editor.highlightColor")}
        zone="inner"
        active={activeHighlightColor !== null}
        captionColorOverride={activeSwatch ? theme.colors.foreground : undefined}
        styleOverride={
          activeSwatch
            ? {
                flex: 0,
                minWidth: 92,
                paddingHorizontal: 11,
                backgroundColor: activeSwatch.bg,
                borderBottomColor: activeSwatch.border,
              }
            : rowStyles.highlightKeycapFixed
        }
        onPress={onToggleHighlight}
      >
        <HighlighterIcon size={16} color={activeSwatch ? activeSwatch.border : theme.colors.foreground} />
      </MatrixTile>

      <View
        style={[
          rowStyles.highlightWell,
          {
            backgroundColor: swatchWellBg,
            borderRadius: keycapRadius,
            borderBottomColor: theme.isDark ? "rgba(0, 0, 0, 0.52)" : "rgba(15, 23, 42, 0.15)",
            borderTopWidth: theme.isDark ? StyleSheet.hairlineWidth : 0,
            borderTopColor: theme.isDark ? "rgba(255, 255, 255, 0.05)" : "transparent",
          },
        ]}
      >
        {FORMAT_MATRIX_HIGHLIGHT_COLORS.map((color) => {
          const swatch = theme.colors.highlights[color];
          const isSelected = activeHighlightColor === color;
          return (
            <Pressable
              key={color}
              testID={`format-matrix-highlight-${color}`}
              accessibilityRole="button"
              accessibilityLabel={`${t("mobile.editor.highlightColor")} ${t(HIGHLIGHT_COLOR_LABEL_KEYS[color])}`}
              accessibilityState={{ selected: isSelected }}
              hitSlop={4}
              onPress={() => onSelectHighlight(color)}
              style={({ pressed }) => [
                rowStyles.highlightSwatchBtn,
                { borderRadius: keycapRadius, opacity: pressed ? 0.78 : 1 },
              ]}
            >
              {isSelected ? (
                <View style={[rowStyles.highlightActiveRing, { borderColor: swatch.border }]}>
                  <View style={[rowStyles.highlightDot, { backgroundColor: swatch.bg, borderColor: swatch.border }]} />
                </View>
              ) : (
                <View style={[rowStyles.highlightDot, { backgroundColor: swatch.bg, borderColor: swatch.border }]} />
              )}
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

export function FormatMatrixKeyLoopRow({
  selection,
  onFireCommand,
}: {
  readonly selection: MobileCanvasSelectionState | null;
  readonly onFireCommand: FireCommandFn;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const canOutdent = selection ? selection.canOutdent : true;
  const canIndent = selection ? selection.canIndent : true;
  const canUndo = selection ? selection.canUndo : true;
  const canRedo = selection ? selection.canRedo : true;

  return (
    <View style={keycapStyles.row}>
      <MatrixTile testID="format-matrix-outdent" label={t("mobile.doc.toolbarOutdent")} zone="outer" disabled={!canOutdent} onPress={() => onFireCommand("outdent")}>
        <ListIndentDecreaseIcon size={19} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-indent" label={t("mobile.doc.toolbarIndent")} zone="outer" disabled={!canIndent} onPress={() => onFireCommand("indent")}>
        <ListIndentIncreaseIcon size={19} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-undo" label={t("outline.undo")} zone="inner" disabled={!canUndo} onPress={() => onFireCommand("undo")}>
        <UndoLeftRoundIcon size={19} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-redo" label={t("outline.redo")} zone="inner" disabled={!canRedo} onPress={() => onFireCommand("redo")}>
        <UndoRightRoundIcon size={19} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-backspace" label={t("mobile.editor.backspace")} zone="outer" onPress={() => onFireCommand("backspace")}>
        <BackspaceIcon size={19} color={theme.colors.foreground} />
      </MatrixTile>
      <MatrixTile testID="format-matrix-newline" label={t("mobile.editor.newline")} zone="accent" onPress={() => onFireCommand("insert_newline")}>
        <BentReturnIcon size={19} color={theme.colors.actionTintOnSolid} />
      </MatrixTile>
    </View>
  );
}

const rowStyles = StyleSheet.create({
  dateTile: { flex: 1.24, paddingHorizontal: 6 },
  dateTileContent: { gap: 3 },
  highlightKeycapFixed: { flex: 0, minWidth: 92, paddingHorizontal: 11 },
  highlightWell: {
    flex: 1,
    minHeight: 46,
    borderBottomWidth: 1.5,
    paddingHorizontal: 4,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 2,
  },
  highlightSwatchBtn: { flex: 1, minWidth: 44, minHeight: 44, alignItems: "center", justifyContent: "center" },
  highlightActiveRing: { width: 30, height: 30, borderRadius: 15, borderWidth: 2, alignItems: "center", justifyContent: "center" },
  highlightDot: { width: 22, height: 22, borderRadius: 11, borderWidth: 1.5 },
});
