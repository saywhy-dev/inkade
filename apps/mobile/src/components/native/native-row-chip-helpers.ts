import { isVisibleReadingProgress } from "../../storage/reading-progress.ts";
import {
  MOBILE_CHIP_DOT_RING_COLORS,
  MOBILE_SWIPE_ACTION_BG_COLORS,
  type MobileTheme,
} from "../../theme/tokens.ts";

export type MobileChipTone = "default" | "accent" | "warning" | "destructive";
export type MobileRowSurface = "canvas" | "card" | "popover" | "ground" | "trough" | "elevated";

export interface ChipColors {
  readonly backgroundColor: string;
  readonly borderColor: string;
  readonly textColor: string;
}

export interface ChipDotStyle {
  readonly backgroundColor: string;
  readonly borderColor: string;
  readonly borderWidth: number;
}

export interface MobileSwipeTileMetrics {
  readonly circleSize: number;
  readonly borderRadius: number;
  readonly slotSize: number;
  readonly trayPaddingHorizontal: number;
  readonly trayPaddingVertical: number;
  readonly trayGap: number;
  readonly iconSize: number;
}

export interface MobileSwipeCircleColors {
  readonly bg: string;
  readonly fg: string;
}

export interface RowReadingProgressBarSpec {
  readonly visible: true;
  readonly percent: number;
  readonly widthPercent: `${number}%`;
  readonly height: 2;
  readonly borderRadius: number;
  readonly bottom: 0;
}

export interface RowReadingProgressTrackInsets {
  readonly left: number;
  readonly right: number;
  readonly bottom: 0;
}

export interface RowUnreadDotLayoutSpec {
  readonly size: 6;
  readonly borderRadius: 3;
  readonly left: 7;
  readonly top: 20;
}

function parseHexTriplet(
  match: RegExpExecArray,
  duplicateNibble: boolean,
): readonly [number, number, number] | null {
  const [, first, second, third] = match;
  if (first === undefined || second === undefined || third === undefined) return null;
  if (duplicateNibble) {
    return [
      Number.parseInt(first + first, 16),
      Number.parseInt(second + second, 16),
      Number.parseInt(third + third, 16),
    ];
  }
  return [
    Number.parseInt(first, 16),
    Number.parseInt(second, 16),
    Number.parseInt(third, 16),
  ];
}

function parseHexRgb(color: string): readonly [number, number, number] | null {
  const trimmed = color.trim();
  const shortMatch = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(trimmed);
  if (shortMatch) return parseHexTriplet(shortMatch, true);
  const fullMatch = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(trimmed);
  if (fullMatch) return parseHexTriplet(fullMatch, false);
  return null;
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatioHex(colorA: string, colorB: string): number | null {
  const rgbA = parseHexRgb(colorA);
  const rgbB = parseHexRgb(colorB);
  if (!rgbA || !rgbB) return null;
  const lumA = relativeLuminance(rgbA);
  const lumB = relativeLuminance(rgbB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export function resolveRowSurfaceColor(
  theme: MobileTheme,
  surface: MobileRowSurface = "canvas",
): string {
  if (surface === "popover") return theme.colors.popover || theme.colors.canvas;
  if (surface === "ground") return theme.colors.ground;
  if (surface === "card") return theme.colors.card;
  if (surface === "trough") return theme.colors.trough;
  if (surface === "elevated") return theme.colors.elevated;
  return theme.colors.canvas;
}

export function resolveRowBackground(
  theme: MobileTheme,
  selected: boolean,
  pressed: boolean,
  surface: MobileRowSurface = "canvas",
): string {
  if (pressed) {
    return theme.colors.rowPressWash;
  }
  if (selected) return theme.colors.actionTintSubtle;
  return resolveRowSurfaceColor(theme, surface);
}

export function resolveChipColors(
  theme: MobileTheme,
  selected: boolean,
  tone: MobileChipTone,
): ChipColors {
  if (tone === "warning") {
    return {
      backgroundColor: theme.colors.warningSubtle,
      borderColor: "transparent",
      textColor: theme.colors.warning,
    };
  }
  if (tone === "destructive") {
    return {
      backgroundColor: theme.colors.destructiveSubtle,
      borderColor: "transparent",
      textColor: theme.colors.destructive,
    };
  }
  if (selected || tone === "accent") {
    return {
      backgroundColor: theme.colors.actionTintSubtle,
      borderColor: "transparent",
      textColor: theme.colors.actionTint,
    };
  }
  return {
    backgroundColor: theme.colors.subtleSurface,
    borderColor: theme.isDark ? theme.colors.surfaceRim : "transparent",
    textColor: theme.colors.mutedForeground,
  };
}

export function resolveChipDotStyle(
  dotColor: string,
  colors: ChipColors,
  selected: boolean,
): ChipDotStyle {
  const ratio = contrastRatioHex(dotColor, colors.backgroundColor);
  const bgRgb = parseHexRgb(colors.backgroundColor);

  if (!selected) {
    if (ratio !== null && ratio < 1.6 && bgRgb !== null) {
      const chipIsLight = relativeLuminance(bgRgb) > 0.5;
      return {
        backgroundColor: dotColor,
        borderColor: chipIsLight
          ? MOBILE_CHIP_DOT_RING_COLORS.lightIdle
          : MOBILE_CHIP_DOT_RING_COLORS.darkIdle,
        borderWidth: 1,
      };
    }
    return { backgroundColor: dotColor, borderColor: "transparent", borderWidth: 0 };
  }

  const exactMatch =
    dotColor.trim().toLowerCase() === colors.backgroundColor.trim().toLowerCase();
  const blendsWithOpaqueChip = exactMatch || (ratio !== null && ratio < 1.8);

  let chipIsLight: boolean;
  if (bgRgb !== null) {
    chipIsLight = relativeLuminance(bgRgb) > 0.5;
  } else {
    const textRgb = parseHexRgb(colors.textColor);
    chipIsLight = textRgb !== null ? relativeLuminance(textRgb) < 0.25 : true;
  }
  const ringColor = chipIsLight
    ? MOBILE_CHIP_DOT_RING_COLORS.lightSelected
    : MOBILE_CHIP_DOT_RING_COLORS.darkSelected;

  return {
    backgroundColor: blendsWithOpaqueChip ? colors.textColor : dotColor,
    borderColor: ringColor,
    borderWidth: 1,
  };
}

export function resolveSwipeTileMetrics(
  _theme: Pick<MobileTheme, "radii">,
): MobileSwipeTileMetrics {
  return {
    circleSize: 42,
    borderRadius: 21,
    slotSize: 54,
    trayPaddingHorizontal: 10,
    trayPaddingVertical: 6,
    trayGap: 4,
    iconSize: 20,
  };
}

export function resolveSwipeCircleColors(
  theme: Pick<MobileTheme, "isDark" | "colors">,
  tone: "default" | "primary" | "success" | "warning" | "destructive" | undefined,
): MobileSwipeCircleColors {
  switch (tone) {
    case "primary":
      return {
        bg: theme.isDark
          ? MOBILE_SWIPE_ACTION_BG_COLORS.primaryDark
          : MOBILE_SWIPE_ACTION_BG_COLORS.primaryLight,
        fg: theme.colors.actionTint,
      };
    case "success":
      return { bg: MOBILE_SWIPE_ACTION_BG_COLORS.success, fg: theme.colors.success };
    case "warning":
      return { bg: MOBILE_SWIPE_ACTION_BG_COLORS.warning, fg: theme.colors.warning };
    case "destructive":
      return { bg: MOBILE_SWIPE_ACTION_BG_COLORS.destructive, fg: theme.colors.destructive };
    default:
      return {
        bg: theme.isDark
          ? MOBILE_SWIPE_ACTION_BG_COLORS.defaultDark
          : MOBILE_SWIPE_ACTION_BG_COLORS.defaultLight,
        fg: theme.colors.statusIconForeground,
      };
  }
}

export function resolveRowUnreadDotLayout(): RowUnreadDotLayoutSpec {
  return { size: 6, borderRadius: 3, left: 7, top: 20 };
}

export function resolveRowReadingProgressBar(
  readingProgress: number | undefined,
): RowReadingProgressBarSpec | null {
  if (readingProgress === undefined || !isVisibleReadingProgress(readingProgress)) return null;
  const percent = Math.max(1, Math.min(99, Math.round(readingProgress * 100)));
  return {
    visible: true,
    percent,
    widthPercent: `${percent}%`,
    height: 2,
    borderRadius: 1,
    bottom: 0,
  };
}

export function resolveRowReadingProgressTrackInsets(
  screenX: number,
): RowReadingProgressTrackInsets {
  return { left: screenX, right: screenX, bottom: 0 };
}

export function shouldRenderRowDivider(
  showDivider: boolean,
  hasReadingProgress: boolean,
): boolean {
  return showDivider && !hasReadingProgress;
}
