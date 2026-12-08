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
import React, { useState } from "react";
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Path, Svg } from "react-native-svg";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";

export const FORMAT_MATRIX_HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  "amber",
  "emerald",
  "blue",
  "rose",
] as const;

const HIGHLIGHT_COLOR_SET: ReadonlySet<string> = new Set(FORMAT_MATRIX_HIGHLIGHT_COLORS);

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

export interface FormatMatrixKeycapAppearance {
  readonly backgroundColor: string;
  readonly borderRadius: number;
  readonly borderBottomWidth: number;
  readonly borderBottomColor: string;
  readonly borderTopWidth: number;
  readonly borderTopColor: string;
}

/**
 * Resolves Bear 2 physical keycap geometry & surface tokens for inner, outer, and accent keys.
 */
export function resolveFormatMatrixKeycapAppearance(
  theme: Pick<MobileTheme, "isDark" | "radii" | "colors">,
  zone: FormatMatrixTileZone,
  active: boolean,
): FormatMatrixKeycapAppearance {
  const borderRadius = theme.radii.pill === 0 ? 0 : 9;

  if (zone === "accent") {
    return {
      backgroundColor: theme.colors.actionTint,
      borderRadius,
      borderBottomWidth: 1.5,
      borderBottomColor: "rgba(0, 0, 0, 0.24)",
      borderTopWidth: 0,
      borderTopColor: "transparent",
    };
  }

  if (zone === "outer") {
    const outerRestBg = theme.isDark ? "#191B22" : "#DFE2E8";
    return {
      backgroundColor: active ? theme.colors.actionTintSubtle : outerRestBg,
      borderRadius,
      borderBottomWidth: 1.5,
      borderBottomColor: theme.isDark ? "rgba(0, 0, 0, 0.52)" : "rgba(15, 23, 42, 0.15)",
      borderTopWidth: theme.isDark ? StyleSheet.hairlineWidth : 0,
      borderTopColor: theme.isDark ? "rgba(255, 255, 255, 0.05)" : "transparent",
    };
  }

  const innerRestBg = theme.isDark ? "#242730" : "#FFFFFF";
  return {
    backgroundColor: active ? theme.colors.actionTintSubtle : innerRestBg,
    borderRadius,
    borderBottomWidth: 1.5,
    borderBottomColor: theme.isDark ? "rgba(0, 0, 0, 0.58)" : "rgba(15, 23, 42, 0.14)",
    borderTopWidth: theme.isDark ? StyleSheet.hairlineWidth : 0,
    borderTopColor: theme.isDark ? "rgba(255, 255, 255, 0.08)" : "transparent",
  };
}

/**
 * Resolves the active highlight swatch color from TipTap `selection.activeMarks` paired with the
 * most recently picked highlight color so only the active swatch displays an offset outer ring.
 */
export function resolveActiveHighlightColor(
  selection: MobileCanvasSelectionState | null,
  lastPickedColor: HighlightColor,
): HighlightColor | null {
  const marks = selection?.activeMarks;
  if (!marks || marks.length === 0) {
    return null;
  }
  for (const mark of marks) {
    if (mark.startsWith("highlight:")) {
      const candidate = mark.slice("highlight:".length);
      if (HIGHLIGHT_COLOR_SET.has(candidate)) {
        return candidate as HighlightColor;
      }
    }
  }
  if (marks.includes("highlight")) {
    return lastPickedColor;
  }
  return null;
}

export interface MobileEditorFormatMatrixProps {
  readonly visible: boolean;
  readonly selection: MobileCanvasSelectionState | null;
  readonly onExecCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly onOpenTrigger: (kind: "wikilink" | "tag" | "slash") => void;
  readonly testID?: string | undefined;
}

interface MatrixTileProps {
  readonly testID: string;
  readonly label: string;
  readonly caption?: string | undefined;
  readonly zone: FormatMatrixTileZone;
  readonly active?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly captionColorOverride?: string | undefined;
  readonly styleOverride?: ViewStyle | undefined;
  readonly contentStyleOverride?: ViewStyle | undefined;
  readonly onPress: () => void;
  readonly children: React.ReactNode;
}

function BentReturnIcon({
  size,
  color,
}: {
  readonly size: number;
  readonly color: string;
}): React.ReactElement {
  return (
    <Svg width={size} height={size} viewBox="0 0 24 24" fill="none">
      <Path
        d="M19 6V13H5"
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <Path
        d="M9 9L5 13L9 17"
        stroke={color}
        strokeWidth={1.75}
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </Svg>
  );
}

function MatrixTile({
  testID,
  label,
  caption,
  zone,
  active = false,
  disabled = false,
  captionColorOverride,
  styleOverride,
  contentStyleOverride,
  onPress,
  children,
}: MatrixTileProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const keycap = resolveFormatMatrixKeycapAppearance(theme, zone, active);
  const baseCaptionColor =
    zone === "accent" ? theme.colors.actionTintOnSolid : theme.colors.foreground;
  let resolvedCaptionColor = active ? theme.colors.actionTint : baseCaptionColor;
  if (captionColorOverride) {
    resolvedCaptionColor = captionColorOverride;
  }

  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected: active, disabled }}
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => {
        const isDepressed = !disabled && pressed;
        const pressTransform =
          isDepressed && !theme.effectiveReducedMotion
            ? [{ translateY: 1 }, { scale: 0.98 }]
            : undefined;
        return [
          caption ? styles.labeledTile : styles.tile,
          {
            backgroundColor: keycap.backgroundColor,
            borderRadius: keycap.borderRadius,
            borderBottomWidth: keycap.borderBottomWidth,
            borderBottomColor: keycap.borderBottomColor,
            borderTopWidth: keycap.borderTopWidth,
            borderTopColor: keycap.borderTopColor,
            opacity: isDepressed ? 0.88 : 1,
            transform: pressTransform,
          },
          styleOverride,
        ];
      }}
    >
      <View
        style={[
          caption ? styles.labeledTileContent : styles.tileContent,
          contentStyleOverride,
          disabled ? styles.disabledContent : undefined,
        ]}
      >
        {children}
        {caption ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[
              styles.tileCaption,
              { color: resolvedCaptionColor },
            ]}
          >
            {caption}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

/**
 * Bear 2 tactile 4×6 physical keycap format deck docked flush beneath the keyboard toolbar
 * in Edit Mode. Preserves Bridge v2 IME suppression (`set_ime_suppressed`), protruding `S̶`
 * strikethrough bar, generous `>= 44×44dp` swatch hit targets, and single active swatch rings.
 */
export function MobileEditorFormatMatrix({
  visible,
  selection,
  onExecCommand,
  onOpenTrigger,
  testID,
}: MobileEditorFormatMatrixProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const [preferredHighlight, setPreferredHighlight] = useState<HighlightColor>("amber");

  if (!visible) return null;

  const activeMarks = new Set(selection?.activeMarks ?? []);
  const activeBlock = selection?.activeBlock ?? null;
  const canOutdent = selection ? selection.canOutdent : true;
  const canIndent = selection ? selection.canIndent : true;
  const canUndo = selection ? selection.canUndo : true;
  const canRedo = selection ? selection.canRedo : true;

  const activeHighlightColor = resolveActiveHighlightColor(selection, preferredHighlight);
  const activeHighlightSwatch = activeHighlightColor
    ? theme.colors.highlights[activeHighlightColor]
    : null;
  const deckBg = theme.isDark ? "#111215" : "#ECEEF2";
  const swatchWellBg = theme.isDark ? "#191B22" : "#DFE2E8";
  const keycapRadius = theme.radii.pill === 0 ? 0 : 9;

  const fireCommand = (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onExecCommand(command, payload);
  };

  const iconColor = (active: boolean): string =>
    active ? theme.colors.actionTint : theme.colors.foreground;

  return (
    <View
      testID={testID ?? "editor-format-matrix"}
      accessibilityLabel={t("mobile.editor.formatMatrixTitle")}
      style={[
        styles.container,
        {
          backgroundColor: deckBg,
          borderTopColor: theme.colors.surfaceRim,
          paddingBottom: Math.max(insets.bottom, 10),
        },
      ]}
    >
      <View style={styles.grid}>
        {/* Row 1: Headings & Inline Styles */}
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
            testID="format-matrix-bold"
            label={t("mobile.doc.toolbarBold")}
            zone="inner"
            active={activeMarks.has("bold")}
            onPress={() => fireCommand("bold")}
          >
            <Text
              maxFontSizeMultiplier={1.15}
              style={[styles.boldGlyph, { color: iconColor(activeMarks.has("bold")) }]}
            >
              B
            </Text>
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-italic"
            label={t("mobile.doc.toolbarItalic")}
            zone="inner"
            active={activeMarks.has("italic")}
            onPress={() => fireCommand("italic")}
          >
            <Text
              maxFontSizeMultiplier={1.15}
              style={[styles.italicGlyph, { color: iconColor(activeMarks.has("italic")) }]}
            >
              I
            </Text>
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-strike"
            label={t("editor.strike")}
            zone="inner"
            active={activeMarks.has("strike")}
            onPress={() => fireCommand("strike")}
          >
            <View style={styles.strikeGlyphWrap}>
              <Text
                maxFontSizeMultiplier={1.15}
                style={[styles.strikeGlyph, { color: iconColor(activeMarks.has("strike")) }]}
              >
                S
              </Text>
              <View
                pointerEvents="none"
                style={[
                  styles.strikeBar,
                  { backgroundColor: iconColor(activeMarks.has("strike")) },
                ]}
              />
            </View>
          </MatrixTile>
        </View>

        {/* Row 2: Lists, Quote, Code & Wikilink */}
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
            zone="inner"
            onPress={() => {
              void triggerSelectionHaptic(hapticsEnabled);
              onOpenTrigger("wikilink");
            }}
          >
            <LinkIcon size={19} color={theme.colors.foreground} />
          </MatrixTile>
        </View>

        {/* Row 3: Insert Blocks with crisp 13px labels */}
        <View style={styles.row}>
          <MatrixTile
            testID="format-matrix-table"
            label={t("mobile.editor.insertTable")}
            caption={t("mobile.editor.insertTable")}
            zone="outer"
            onPress={() => fireCommand("insert_table")}
          >
            <TableIcon size={16} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-callout"
            label={t("mobile.editor.insertCallout")}
            caption={t("mobile.editor.insertCallout")}
            zone="outer"
            onPress={() => fireCommand("insert_callout", { kind: "note" })}
          >
            <InfoCircleIcon size={16} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-divider"
            label={t("mobile.editor.insertDivider")}
            caption={t("mobile.editor.insertDivider")}
            zone="outer"
            onPress={() => fireCommand("insert_divider")}
          >
            <MinusIcon size={16} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-date"
            label={t("mobile.editor.insertDate")}
            caption={t("mobile.editor.insertDate")}
            zone="outer"
            styleOverride={styles.dateTile}
            contentStyleOverride={styles.dateTileContent}
            onPress={() => fireCommand("insert_date")}
          >
            <CalendarDateIcon size={15} color={theme.colors.foreground} />
          </MatrixTile>
        </View>

        {/* Row 4: Linked Highlight Keycap + Clean 4-Color Swatch Strip (active ring ONLY on selected) */}
        <View testID="format-matrix-highlight-group" style={styles.row}>
          <MatrixTile
            testID="format-matrix-highlight-toggle"
            label={t("mobile.editor.highlightColor")}
            caption={t("mobile.editor.highlightColor")}
            zone="inner"
            active={activeHighlightColor !== null}
            captionColorOverride={activeHighlightSwatch ? theme.colors.foreground : undefined}
            styleOverride={
              activeHighlightSwatch
                ? {
                    flex: 0,
                    minWidth: 92,
                    paddingHorizontal: 11,
                    backgroundColor: activeHighlightSwatch.bg,
                    borderBottomColor: activeHighlightSwatch.border,
                  }
                : styles.highlightKeycapFixed
            }
            onPress={() => fireCommand("toggle_highlight", { color: preferredHighlight })}
          >
            <HighlighterIcon
              size={16}
              color={
                activeHighlightSwatch
                  ? activeHighlightSwatch.border
                  : theme.colors.foreground
              }
            />
          </MatrixTile>

          <View
            style={[
              styles.highlightWell,
              {
                backgroundColor: swatchWellBg,
                borderRadius: keycapRadius,
                borderBottomColor: theme.isDark
                  ? "rgba(0, 0, 0, 0.52)"
                  : "rgba(15, 23, 42, 0.15)",
                borderTopWidth: theme.isDark ? StyleSheet.hairlineWidth : 0,
                borderTopColor: theme.isDark ? "rgba(255, 255, 255, 0.05)" : "transparent",
              },
            ]}
          >
            {FORMAT_MATRIX_HIGHLIGHT_COLORS.map((color) => {
              const swatch = theme.colors.highlights[color];
              const colorLabel = t(HIGHLIGHT_COLOR_LABEL_KEYS[color]);
              const isSelected = activeHighlightColor === color;
              return (
                <Pressable
                  key={color}
                  testID={`format-matrix-highlight-${color}`}
                  accessibilityRole="button"
                  accessibilityLabel={`${t("mobile.editor.highlightColor")} ${colorLabel}`}
                  accessibilityState={{ selected: isSelected }}
                  hitSlop={4}
                  onPress={() => {
                    setPreferredHighlight(color);
                    fireCommand("toggle_highlight", { color });
                  }}
                  style={({ pressed }) => [
                    styles.highlightSwatchBtn,
                    {
                      borderRadius: keycapRadius,
                      opacity: pressed ? 0.78 : 1,
                    },
                  ]}
                >
                  {isSelected ? (
                    <View
                      style={[
                        styles.highlightActiveRing,
                        { borderColor: swatch.border },
                      ]}
                    >
                      <View
                        style={[
                          styles.highlightDot,
                          { backgroundColor: swatch.bg, borderColor: swatch.border },
                        ]}
                      />
                    </View>
                  ) : (
                    <View
                      style={[
                        styles.highlightDot,
                        { backgroundColor: swatch.bg, borderColor: swatch.border },
                      ]}
                    />
                  )}
                </Pressable>
              );
            })}
          </View>
        </View>

        {/* Row 5: Key Loop (Outdent, Indent, Undo, Redo, Backspace, Newline) */}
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
            zone="outer"
            onPress={() => fireCommand("backspace")}
          >
            <BackspaceIcon size={19} color={theme.colors.foreground} />
          </MatrixTile>

          <MatrixTile
            testID="format-matrix-newline"
            label={t("mobile.editor.newline")}
            zone="accent"
            onPress={() => fireCommand("insert_newline")}
          >
            <BentReturnIcon size={19} color={theme.colors.actionTintOnSolid} />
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
    paddingTop: 8,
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
    minHeight: 46,
    paddingHorizontal: 4,
    paddingVertical: 4,
    alignItems: "center",
    justifyContent: "center",
  },
  labeledTile: {
    flex: 1,
    minHeight: 46,
    paddingHorizontal: 6,
    paddingVertical: 6,
    alignItems: "center",
    justifyContent: "center",
  },
  tileContent: {
    alignItems: "center",
    justifyContent: "center",
  },
  labeledTileContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    maxWidth: "100%",
  },
  dateTile: {
    flex: 1.24,
    paddingHorizontal: 6,
  },
  dateTileContent: {
    gap: 3,
  },
  disabledContent: {
    opacity: 0.34,
  },
  headingGlyph: {
    fontSize: 15,
    lineHeight: 19,
    fontWeight: "700",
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
  strikeGlyphWrap: {
    position: "relative",
    alignItems: "center",
    justifyContent: "center",
    width: 18,
    height: 20,
  },
  strikeGlyph: {
    fontSize: 16,
    lineHeight: 20,
    fontWeight: "700",
  },
  strikeBar: {
    position: "absolute",
    width: 16,
    height: 1.75,
    borderRadius: 1,
  },
  tileCaption: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
    flexShrink: 1,
  },
  highlightKeycapFixed: {
    flex: 0,
    minWidth: 92,
    paddingHorizontal: 11,
  },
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
  highlightSwatchBtn: {
    flex: 1,
    minWidth: 44,
    minHeight: 44,
    alignItems: "center",
    justifyContent: "center",
  },
  highlightActiveRing: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  highlightDot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
  },
});
