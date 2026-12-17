import { stripLeadingDuplicateExcerptTitle } from "@inkade/core";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  computeFloatingDockClearance,
  resolveActiveMobileTab,
} from "../../shell/tab-fab-visibility.ts";

export {
  resolveChipColors,
  resolveChipDotStyle,
  resolveRowBackground,
  resolveRowReadingProgressBar,
  resolveRowReadingProgressTrackInsets,
  resolveRowSurfaceColor,
  resolveRowUnreadDotLayout,
  resolveSwipeCircleColors,
  resolveSwipeTileMetrics,
  shouldRenderRowDivider,
  type ChipColors,
  type ChipDotStyle,
  type MobileChipTone,
  type MobileRowSurface,
  type MobileSwipeCircleColors,
  type MobileSwipeTileMetrics,
  type RowReadingProgressBarSpec,
  type RowReadingProgressTrackInsets,
  type RowUnreadDotLayoutSpec,
} from "./native-row-chip-helpers.ts";

export type MobileSegmentedControlVariant = "underline" | "pill" | "chips";
export type MobileHeaderSyncStatus = "synced" | "syncing" | "offline" | "conflicts";
export type MobileVisibleHeaderSyncStatus = Exclude<MobileHeaderSyncStatus, "synced">;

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

export interface SegmentedIndicatorMetrics {
  readonly trackPadding: number;
  readonly segmentWidth: number;
  readonly targetX: number;
}

export interface PillSegmentRadii {
  readonly trackRadius: number;
  readonly thumbRadius: number;
  readonly trackPadding: 3;
}

export interface UndoToastRadii {
  readonly containerRadius: number;
  readonly buttonRadius: number;
  readonly paddingRight: 5;
  readonly paddingVertical: 5;
}

const EXCERPT_TERMINAL_PUNCT_RE = /[.。!！?？:：;；·•—–\-]$/;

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

export function resolveVisibleHeaderSyncStatus(
  syncStatus: MobileHeaderSyncStatus | undefined,
): MobileVisibleHeaderSyncStatus | null {
  if (!syncStatus || syncStatus === "synced") return null;
  return syncStatus;
}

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

export function resolveMobileHeaderTopPadding(input: {
  readonly includeTopInset: boolean;
  readonly topSafeAreaConsumed: boolean;
  readonly insetTop: number;
}): number {
  if (!input.includeTopInset || input.topSafeAreaConsumed) return 10;
  return Math.max(input.insetTop + 8, 14);
}

export function resolveMobileHeaderBorderVisible(bordered: boolean | undefined): boolean {
  return bordered ?? false;
}

export const MOBILE_PRESS_SCALE = 0.97 as const;

/**
 * Centralized tactile press scale for every interactive mobile primitive. Reduced-motion
 * themes stay at 1 so press feedback never animates when motion is suppressed.
 */
export function resolveMobilePressScale(
  theme: Pick<MobileTheme, "effectiveReducedMotion">,
  pressed: boolean,
): number {
  return pressed && !theme.effectiveReducedMotion ? MOBILE_PRESS_SCALE : 1;
}

export interface MobileHitSlopInsets {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

/** Effective minimum touch target (>=44pt iOS, >=48dp Android from locked theme spacing). */
export function resolveMobileTouchTarget(theme: Pick<MobileTheme, "spacing">): number {
  return Math.max(44, theme.spacing.touchTarget);
}

/**
 * Computes symmetric touch-expansion insets so visually compact controls (32-38dp)
 * preserve the full platform hit area (>=44pt iOS / >=48dp Android) without vertical bloat.
 */
export function resolveCompactHitSlop(
  visualHeight: number,
  minTouch: number,
  horizontal = 4,
): MobileHitSlopInsets {
  const vertical = Math.max(0, Math.ceil((minTouch - visualHeight) / 2));
  return { top: vertical, bottom: vertical, left: horizontal, right: horizontal };
}

export function resolveBottomSheetSurfaceColor(theme: MobileTheme): string {
  return theme.isDark ? theme.colors.subtleSurface : theme.colors.canvas;
}

export function resolveBottomSheetOuterBottomPadding(input: {
  readonly insetBottom: number;
  readonly hasFooter: boolean;
  readonly scrollable: boolean;
}): number {
  if (input.hasFooter) return 0;
  if (!input.scrollable) return Math.max(input.insetBottom, 16);
  return Math.max(input.insetBottom, 12) + 8;
}

export function resolveBottomSheetScrollBottomPadding(input: {
  readonly insetBottom: number;
  readonly hasFooter: boolean;
}): number {
  return input.hasFooter ? 16 : 20;
}

export function resolvePillSegmentRadii(_theme: Pick<MobileTheme, "radii">): PillSegmentRadii {
  return { trackRadius: 11, thumbRadius: 8, trackPadding: 3 };
}

export function resolveUndoToastRadii(_theme: Pick<MobileTheme, "radii">): UndoToastRadii {
  return { containerRadius: 14, buttonRadius: 9, paddingRight: 5, paddingVertical: 5 };
}

/**
 * Computes global toast bottom clearance so floating tab docks, Daily's
 * Quick-Append composer, and Document Reader's floating dock stay unobstructed.
 */
export function resolveToastHostBottomOffset(input: {
  readonly bottomInset: number;
  readonly pathname: string;
  readonly segments: readonly string[];
  readonly insideModal?: boolean | undefined;
}): number {
  if (input.insideModal) {
    return Math.max(input.bottomInset, 12) + 16;
  }
  const firstSeg = input.segments[0]?.toLowerCase() ?? "";
  const cleanPath = input.pathname.trim().toLowerCase().replace(/\/+$/, "");
  const isTabDockRoute =
    firstSeg === "(tabs)" ||
    cleanPath === "/daily" ||
    cleanPath === "/inbox" ||
    cleanPath === "/library" ||
    cleanPath === "/tasks" ||
    cleanPath.startsWith("/(tabs)");
  if (isTabDockRoute) {
    const activeTab = resolveActiveMobileTab(input.segments, input.pathname);
    const baseClearance = computeFloatingDockClearance(input.bottomInset);
    return activeTab === "daily" ? baseClearance + 60 : baseClearance + 4;
  }
  if (firstSeg === "doc" || cleanPath.startsWith("/doc/")) {
    return Math.max(input.bottomInset, 12) + 76;
  }
  if (firstSeg === "capture" || cleanPath === "/capture") {
    return Math.max(input.bottomInset, 12) + 116;
  }
  return Math.max(input.bottomInset, 12) + 16;
}

export function resolveUnderlineIndicatorWidth(
  contentWidth: number,
  segmentWidth: number,
): number {
  if (segmentWidth <= 0) return 0;
  const maxWidth = Math.max(24, Math.round(segmentWidth - 16));
  if (contentWidth <= 0) {
    return Math.max(24, Math.min(Math.round(segmentWidth - 20), maxWidth));
  }
  return Math.max(24, Math.min(Math.round(contentWidth) + 8, maxWidth));
}

export function resolveSegmentedIndicatorMetrics(input: {
  readonly variant: MobileSegmentedControlVariant;
  readonly trackWidth: number;
  readonly optionCount: number;
  readonly selectedIndex: number;
}): SegmentedIndicatorMetrics {
  if (input.variant === "chips") {
    return { trackPadding: 0, segmentWidth: 0, targetX: 0 };
  }
  const trackPadding = input.variant === "pill" ? 3 : 0;
  const usableWidth = input.trackWidth - trackPadding * 2;
  const segmentWidth =
    input.optionCount > 0 && usableWidth > 0 ? usableWidth / input.optionCount : 0;
  const targetX = input.selectedIndex >= 0 ? input.selectedIndex * segmentWidth : 0;
  return { trackPadding, segmentWidth, targetX };
}

export function resolveBlockquoteTextColor(
  theme: MobileTheme,
  usePaperPalette: boolean,
): string {
  const isSepia = usePaperPalette && theme.paperMode === "sepia";
  if (theme.isDark) return isSepia ? "#cfc6b2" : "#c2c6ce";
  return isSepia ? "#4a4035" : "#45484f";
}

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
    wikilinkColor: theme.colors.actionTint,
    wikilinkUnderline: true,
    tagColor: theme.colors.actionTint,
    blockrefColor: theme.colors.info,
    linkColor: theme.colors.actionTint,
    linkUnderline: true,
    highlightBackgroundColor: theme.colors.highlights.amber.bg,
    citationColor: theme.colors.info,
  };
}
