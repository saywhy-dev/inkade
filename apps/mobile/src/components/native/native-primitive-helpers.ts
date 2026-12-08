import { stripLeadingDuplicateExcerptTitle } from "@inkade/core";
import { isVisibleReadingProgress } from "../../storage/reading-progress.ts";
import type { MobileTheme } from "../../theme/tokens.ts";

export type MobileChipTone = "default" | "accent" | "warning" | "destructive";
export type MobileRowSurface = "canvas" | "card" | "popover" | "ground";
export type MobileSegmentedControlVariant = "underline" | "pill";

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

export interface InlineMarkdownSpanPalette {
  readonly baseColor: string;
  readonly codeColor: string;
  readonly codeBackgroundColor: string | undefined;
  readonly wikilinkColor: string;
  readonly wikilinkUnderline: boolean;
  readonly tagColor: string;
  readonly blockrefColor: string;
  readonly linkColor: string;
  readonly linkUnderline: boolean;
  readonly highlightBackgroundColor: string | undefined;
  readonly citationColor: string;
}

function parseHexRgb(color: string): readonly [number, number, number] | null {
  const trimmed = color.trim();
  const shortMatch = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/i.exec(trimmed);
  if (shortMatch) {
    return [
      Number.parseInt(shortMatch[1]! + shortMatch[1]!, 16),
      Number.parseInt(shortMatch[2]! + shortMatch[2]!, 16),
      Number.parseInt(shortMatch[3]! + shortMatch[3]!, 16),
    ];
  }
  const fullMatch = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(trimmed);
  if (fullMatch) {
    return [
      Number.parseInt(fullMatch[1]!, 16),
      Number.parseInt(fullMatch[2]!, 16),
      Number.parseInt(fullMatch[3]!, 16),
    ];
  }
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

const EXCERPT_TERMINAL_PUNCT_RE = /[.。!！?？:：;；·•—–\-]$/;

/**
 * Formats a document excerpt for compact 2-line mobile rows:
 * strips duplicate leading titles and residual heading `#` prefixes, and joins multi-line
 * heading/prose lines with `" · "` whenever the preceding line lacks terminal punctuation.
 */
export function formatDocumentExcerptPreview(
  excerpt: string | null | undefined,
  title: string,
): string | undefined {
  if (!excerpt) return undefined;
  const stripped = stripLeadingDuplicateExcerptTitle(excerpt, title);
  if (!stripped) return undefined;

  const lines = stripped
    .replace(/\r\n?/g, "\n")
    .split(/\n|\s+#{2,6}\s+/)
    .map((line) => line.replace(/^#{1,6}\s+/, "").replace(/\s+/g, " ").trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) return undefined;

  let result = lines[0]!;
  for (let i = 1; i < lines.length; i += 1) {
    const nextLine = lines[i]!;
    const separator = EXCERPT_TERMINAL_PUNCT_RE.test(result) ? " " : " · ";
    result = `${result}${separator}${nextLine}`;
  }

  return result || undefined;
}

/**
 * Formats the `MobileHeader` metadata line by joining sync status text and subtitle with `" · "`.
 */
export function formatMobileHeaderMetaText(
  resolvedSyncText: string | null | undefined,
  subtitle: string | null | undefined,
): string {
  const parts: string[] = [];
  const cleanSync = resolvedSyncText?.trim();
  const cleanSubtitle = subtitle?.trim();
  if (cleanSync) parts.push(cleanSync);
  if (cleanSubtitle) parts.push(cleanSubtitle);
  return parts.join(" · ");
}

/**
 * Pure helper computing `MobileHeader` top padding so top safe-area inset is never doubled
 * underneath an active top status banner.
 */
export function resolveMobileHeaderTopPadding(input: {
  readonly includeTopInset: boolean;
  readonly topSafeAreaConsumed: boolean;
  readonly insetTop: number;
}): number {
  if (!input.includeTopInset || input.topSafeAreaConsumed) {
    return 10;
  }
  return Math.max(input.insetTop + 8, 14);
}

/**
 * Resolves `MobileHeader` bottom hairline visibility.
 * Defaults to `false` on both `root` and `detail` variants for Style 1 borderless continuity.
 */
export function resolveMobileHeaderBorderVisible(bordered: boolean | undefined): boolean {
  return bordered ?? false;
}

/**
 * Resolves the elevated borderless surface fill for `MobileBottomSheet`:
 * pure `canvas` in light mode and matte charcoal `#1A1B1F` in default dark mode.
 */
export function resolveBottomSheetSurfaceColor(theme: MobileTheme): string {
  if (!theme.isDark) {
    return theme.colors.canvas;
  }
  if (theme.uiSkinId === "inkade" || theme.uiSkinId === "minimal") {
    return "#1A1B1F";
  }
  return theme.colors.popover || "#1A1B1F";
}

export interface SegmentedIndicatorMetrics {
  readonly trackPadding: number;
  readonly segmentWidth: number;
  readonly targetX: number;
}

/**
 * Resolves animated indicator geometry for `MobileSegmentedControl` across both
 * borderless `"underline"` tabs (default) and compact `"pill"` tracks.
 */
export function resolveSegmentedIndicatorMetrics(input: {
  readonly variant: MobileSegmentedControlVariant;
  readonly trackWidth: number;
  readonly optionCount: number;
  readonly selectedIndex: number;
}): SegmentedIndicatorMetrics {
  const trackPadding = input.variant === "pill" ? 3 : 0;
  const usableWidth = input.trackWidth - trackPadding * 2;
  const segmentWidth =
    input.optionCount > 0 && usableWidth > 0 ? usableWidth / input.optionCount : 0;
  const targetX = input.selectedIndex >= 0 ? input.selectedIndex * segmentWidth : 0;
  return { trackPadding, segmentWidth, targetX };
}

/**
 * Resolves the opaque resting container background for a `MobileRow` surface variant.
 * Defaults to Style 1 pure `canvas` and never returns `"transparent"` so swipe action trays
 * behind rows cannot bleed through.
 */
export function resolveRowSurfaceColor(
  theme: MobileTheme,
  surface: MobileRowSurface = "canvas",
): string {
  if (surface === "popover") {
    return theme.colors.popover || theme.colors.canvas;
  }
  if (surface === "ground") {
    return theme.colors.ground;
  }
  if (surface === "card") {
    return theme.colors.card;
  }
  return theme.colors.canvas;
}

/**
 * Resolves the foreground `Pressable` background color for `MobileRow`.
 * Uses pure `canvas` at rest (zero alternating row tint), quiet `subtleSurface` on press,
 * and `actionTintSubtle` when selected over the opaque row wrapper.
 */
export function resolveRowBackground(
  theme: MobileTheme,
  selected: boolean,
  pressed: boolean,
  surface: MobileRowSurface = "canvas",
): string {
  if (pressed) return theme.colors.subtleSurface;
  if (selected) return theme.colors.actionTintSubtle;
  return resolveRowSurfaceColor(theme, surface);
}

/**
 * Resolves Style 1 quiet borderless chip colors: flat `subtleSurface` with `mutedForeground`
 * when unselected, and soft `actionTintSubtle` wash with crisp `actionTint` ink when selected
 * (zero heavy border walls or loud solid black bricks).
 */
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
    borderColor: "transparent",
    textColor: theme.colors.mutedForeground,
  };
}

/**
 * Resolves swatch dot color and subtle ring border for `MobileChip`.
 * Keeps swatch dots clearly visible in both unselected and selected states across light/dark
 * surfaces, flipping the dot when a solid hex fill would swallow it and applying a subtle
 * hairline ring whenever contrast against the chip backdrop is low.
 */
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
        borderColor: chipIsLight ? "rgba(15, 23, 42, 0.18)" : "rgba(255, 255, 255, 0.28)",
        borderWidth: 1,
      };
    }
    return {
      backgroundColor: dotColor,
      borderColor: "transparent",
      borderWidth: 0,
    };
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
  const ringColor = chipIsLight ? "rgba(15, 23, 42, 0.20)" : "rgba(255, 255, 255, 0.36)";

  return {
    backgroundColor: blendsWithOpaqueChip ? colors.textColor : dotColor,
    borderColor: ringColor,
    borderWidth: 1,
  };
}

/**
 * Computes outer opaque safe-area bottom padding on the `MobileBottomSheet` container so its
 * `ScrollView` viewport clips cleanly above the system gesture bar when no footer is rendered.
 */
export function resolveBottomSheetOuterBottomPadding(input: {
  readonly insetBottom: number;
  readonly hasFooter: boolean;
  readonly scrollable: boolean;
}): number {
  if (input.hasFooter) {
    return 0;
  }
  if (!input.scrollable) {
    return Math.max(input.insetBottom, 16);
  }
  return Math.max(input.insetBottom, 12) + 8;
}

/**
 * Computes modest tail padding inside `MobileBottomSheet`'s `ScrollView` now that the outer
 * opaque sheet container clears `insets.bottom` above the system gesture bar.
 */
export function resolveBottomSheetScrollBottomPadding(input: {
  readonly insetBottom: number;
  readonly hasFooter: boolean;
}): number {
  return input.hasFooter ? 16 : 20;
}

/**
 * Returns WCAG AA (>= 5.0:1) blockquote text color tuned for light, dark, and sepia palettes.
 */
export function resolveBlockquoteTextColor(
  theme: MobileTheme,
  usePaperPalette: boolean,
): string {
  const isSepia = usePaperPalette && theme.paperMode === "sepia";
  if (theme.isDark) {
    return isSepia ? "#cfc6b2" : "#c2c6ce";
  }
  return isSepia ? "#4a4035" : "#45484f";
}

/**
 * Resolves clean, slab-free inline markdown colors for `NativeInlineMarkdown`.
 * When `muted` is true (e.g. completed tasks), forces every inline span to `mutedForeground`,
 * strips all backgrounds, and omits underline overrides so parent strikethrough renders uniformly.
 */
export function resolveInlineMarkdownSpanPalette(
  theme: MobileTheme,
  options: {
    readonly muted?: boolean | undefined;
    readonly baseColor?: string | undefined;
  } = {},
): InlineMarkdownSpanPalette {
  const mutedColor = theme.colors.mutedForeground;
  if (options.muted) {
    return {
      baseColor: mutedColor,
      codeColor: mutedColor,
      codeBackgroundColor: undefined,
      wikilinkColor: mutedColor,
      wikilinkUnderline: false,
      tagColor: mutedColor,
      blockrefColor: mutedColor,
      linkColor: mutedColor,
      linkUnderline: false,
      highlightBackgroundColor: undefined,
      citationColor: mutedColor,
    };
  }

  const isMutedBase = options.baseColor === mutedColor;

  return {
    baseColor: options.baseColor ?? theme.colors.foreground,
    codeColor: isMutedBase ? mutedColor : theme.colors.codeForeground,
    codeBackgroundColor: undefined,
    wikilinkColor: theme.colors.primary,
    wikilinkUnderline: true,
    tagColor: theme.accentPreset === "mono" ? mutedColor : theme.colors.primary,
    blockrefColor: theme.colors.info,
    linkColor: theme.colors.primary,
    linkUnderline: true,
    highlightBackgroundColor: theme.colors.highlights.amber.bg,
    citationColor: theme.colors.info,
  };
}

export interface MobileSwipeTileMetrics {
  readonly borderRadius: number;
  readonly marginVertical: number;
  readonly marginHorizontal: number;
  readonly trayPaddingHorizontal: number;
  readonly trayPaddingVertical: number;
  readonly trayGap: number;
  readonly minWidth: number;
  readonly minHeight: number;
  readonly labelFontSize: number;
  readonly labelFontWeight: "600";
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
  readonly left: 6;
  readonly top: 19;
}

export interface FloatingFabShadowSpec {
  readonly shadowColor: string;
  readonly shadowOpacity: number;
  readonly shadowRadius: number;
  readonly elevation: number;
}

/**
 * Resolves `MobileFloatingFab` drop-shadow parameters:
 * uses a subtle neutral `#000000` shadow in dark mode so the Magic Plus FAB never exhibits a
 * colored neon outer halo on Amie Dark canvases.
 */
export function resolveFloatingFabShadow(
  theme: Pick<MobileTheme, "isDark"> & {
    readonly colors: Pick<MobileTheme["colors"], "actionTint">;
  },
): FloatingFabShadowSpec {
  if (theme.isDark) {
    return {
      shadowColor: "#000000",
      shadowOpacity: 0.28,
      shadowRadius: 10,
      elevation: 4,
    };
  }
  return {
    shadowColor: theme.colors.actionTint,
    shadowOpacity: 0.28,
    shadowRadius: 14,
    elevation: 6,
  };
}

/**
 * Resolves Linear + Readwise Reader-style inset rounded swipe tile geometry for `MobileRow`.
 * Uses uniform container padding & gap on the swipe tray (`8dp` outer & inner gutters, `6dp`
 * vertical padding) with zero per-tile horizontal margins so multi-tile trays never double gutters.
 * Respects zero-radius retro skins (`theme.radii.pill === 0`) while keeping standard skins at 12dp.
 */
export function resolveSwipeTileMetrics(
  theme: Pick<MobileTheme, "radii">,
): MobileSwipeTileMetrics {
  return {
    borderRadius: theme.radii.pill === 0 ? 0 : 12,
    marginVertical: 0,
    marginHorizontal: 0,
    trayPaddingHorizontal: 8,
    trayPaddingVertical: 6,
    trayGap: 8,
    minWidth: 74,
    minHeight: 48,
    labelFontSize: 13,
    labelFontWeight: "600",
  };
}

/**
 * Resolves the Apple Mail / Readwise Reader outer margin gutter unread dot geometry for `MobileRow`.
 * Positioned strictly inside `[0, screenX)` (`6×6px`, `left: 6`, `6dp edge — 6dp dot — 6dp gap`
 * optical symmetry inside `screenX: 18`, centered with title line 1) so read and unread rows
 * share an identical vertical left text axis with `0px` horizontal shift.
 */
export function resolveRowUnreadDotLayout(): RowUnreadDotLayoutSpec {
  return {
    size: 6,
    borderRadius: 3,
    left: 6,
    top: 19,
  };
}

/**
 * Resolves the 2px bottom-hairline reading progress overlay bar for `MobileRow`.
 * Returns `null` outside `(0.05, 0.98)` so untouched or completed items stay visually silent.
 */
export function resolveRowReadingProgressBar(
  readingProgress: number | undefined,
): RowReadingProgressBarSpec | null {
  if (readingProgress === undefined || !isVisibleReadingProgress(readingProgress)) {
    return null;
  }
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

/**
 * Resolves flush `bottom: 0` horizontal insets for `MobileRow`'s reading progress track so it aligns
 * directly with the row's content margin (`screenX`) without magic leading offsets or double-hairline stacking.
 */
export function resolveRowReadingProgressTrackInsets(
  screenX: number,
): RowReadingProgressTrackInsets {
  return {
    left: screenX,
    right: screenX,
    bottom: 0,
  };
}

/**
 * Suppresses the separate bottom hairline divider whenever the flush `bottom: 0` reading progress
 * track is active so rows never exhibit a double-hairline artifact.
 */
export function shouldRenderRowDivider(
  showDivider: boolean,
  hasReadingProgress: boolean,
): boolean {
  return showDivider && !hasReadingProgress;
}

export interface UndoToastTimerController {
  readonly schedule: (durationMs: number, onExpire: () => void) => void;
  readonly cancel: () => void;
  readonly handleUndo: (onUndo: (() => void | Promise<void>) | undefined) => void;
}

/**
 * Manages the auto-dismiss timer for `MobileUndoToast`.
 * Tapping Undo cancels the pending auto-dismiss timer and invokes ONLY `onUndo` — never `onDismiss`.
 */
export function createUndoToastTimerController(
  setTimer: typeof setTimeout = setTimeout,
  clearTimer: typeof clearTimeout = clearTimeout,
): UndoToastTimerController {
  let activeTimer: ReturnType<typeof setTimeout> | null = null;

  const cancel = (): void => {
    if (activeTimer !== null) {
      clearTimer(activeTimer);
      activeTimer = null;
    }
  };

  const schedule = (durationMs: number, onExpire: () => void): void => {
    cancel();
    if (durationMs <= 0) return;
    activeTimer = setTimer(() => {
      activeTimer = null;
      onExpire();
    }, durationMs);
  };

  const handleUndo = (onUndo: (() => void | Promise<void>) | undefined): void => {
    cancel();
    if (onUndo) {
      void onUndo();
    }
  };

  return { schedule, cancel, handleUndo };
}
