import type { HighlightColor, MobileCanvasSelectionState } from "@inkade/core";
import React from "react";
import { Platform, Pressable, StyleSheet, Text, View, type ViewStyle } from "react-native";
import { Path, Svg } from "react-native-svg";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";

export const FORMAT_MATRIX_HIGHLIGHT_COLORS: readonly HighlightColor[] = [
  "amber",
  "emerald",
  "blue",
  "rose",
] as const;

const HIGHLIGHT_COLOR_SET: ReadonlySet<string> = new Set(FORMAT_MATRIX_HIGHLIGHT_COLORS);

export const HIGHLIGHT_COLOR_LABEL_KEYS: Readonly<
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
  if (!marks || marks.length === 0) return null;
  for (const mark of marks) {
    if (mark.startsWith("highlight:")) {
      const candidate = mark.slice("highlight:".length);
      if (HIGHLIGHT_COLOR_SET.has(candidate)) {
        return candidate as HighlightColor;
      }
    }
  }
  if (marks.includes("highlight")) return lastPickedColor;
  return null;
}

export interface MatrixTileProps {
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

export function BentReturnIcon({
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

export function MatrixTile({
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
          caption ? keycapStyles.labeledTile : keycapStyles.tile,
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
          caption ? keycapStyles.labeledTileContent : keycapStyles.tileContent,
          contentStyleOverride,
          disabled ? keycapStyles.disabledContent : undefined,
        ]}
      >
        {children}
        {caption ? (
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.15}
            style={[keycapStyles.tileCaption, { color: resolvedCaptionColor }]}
          >
            {caption}
          </Text>
        ) : null}
      </View>
    </Pressable>
  );
}

export const keycapStyles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "stretch", gap: 6 },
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
  tileContent: { alignItems: "center", justifyContent: "center" },
  labeledTileContent: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 4,
    maxWidth: "100%",
  },
  disabledContent: { opacity: 0.34 },
  headingGlyph: { fontSize: 15, lineHeight: 19, fontWeight: "700" },
  boldGlyph: { fontSize: 16, lineHeight: 20, fontWeight: "800" },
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
  strikeGlyph: { fontSize: 16, lineHeight: 20, fontWeight: "700" },
  strikeBar: { position: "absolute", width: 16, height: 1.75, borderRadius: 1 },
  tileCaption: { fontSize: 13, lineHeight: 17, fontWeight: "500", flexShrink: 1 },
});
