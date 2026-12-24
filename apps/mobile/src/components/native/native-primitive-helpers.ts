import { PRIMARY_NAV_ITEM_IDS, stripLeadingDuplicateExcerptTitle } from "@inkade/core";
import { MOBILE_PAPER_MODES } from "@inkade/core/pure";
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

export function resolveBottomSheetMaxHeight(input: {
  readonly windowHeight: number;
  readonly detent: "compact" | "half" | "tall";
  readonly fontScale?: number | undefined;
}): number {
  const safeScale =
    typeof input.fontScale === "number" && Number.isFinite(input.fontScale)
      ? Math.min(2.2, Math.max(1, input.fontScale))
      : 1;
  let ratio: number;
  if (input.detent === "tall") {
    ratio = 0.9;
  } else if (input.detent === "compact") {
    ratio = Math.min(0.82, 0.42 + (safeScale - 1) * 0.32);
  } else {
    ratio = Math.min(0.9, 0.62 + (safeScale - 1) * 0.24);
  }
  return Math.max(240, Math.round(input.windowHeight * ratio));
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

export function resolvePillSegmentRadii(theme: Pick<MobileTheme, "radii">): PillSegmentRadii {
  const trackRadius = theme.radii.control > 0 ? theme.radii.control + 1 : 0;
  const thumbRadius = theme.radii.control > 2 ? theme.radii.control - 2 : 0;
  return { trackRadius, thumbRadius, trackPadding: 3 };
}

export function resolveUndoToastRadii(theme: Pick<MobileTheme, "radii">): UndoToastRadii {
  const containerRadius = theme.radii.card;
  const buttonRadius = containerRadius > 5 ? containerRadius - 5 : 0;
  return { containerRadius, buttonRadius, paddingRight: 5, paddingVertical: 5 };
}

/**
 * Computes global toast bottom clearance so floating tab docks, Daily's
 * Quick-Append composer, modal footers, and Document Reader's floating dock stay unobstructed.
 */
export function resolveToastHostBottomOffset(input: {
  readonly bottomInset: number;
  readonly pathname: string;
  readonly segments: readonly string[];
  readonly insideModal?: boolean | undefined;
  readonly hasFooter?: boolean | undefined;
  readonly footerHeight?: number | undefined;
  readonly keyboardHeight?: number | undefined;
}): number {
  let baseOffset: number;
  if (input.insideModal) {
    if (input.hasFooter || (input.footerHeight ?? 0) > 0) {
      const resolvedFooterHeight =
        input.footerHeight && input.footerHeight > 0
          ? input.footerHeight
          : Math.max(input.bottomInset, 16) + 76;
      baseOffset = resolvedFooterHeight + 12;
    } else {
      baseOffset = Math.max(input.bottomInset, 12) + 16;
    }
  } else {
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
      baseOffset = activeTab === PRIMARY_NAV_ITEM_IDS.byKey.Daily ? baseClearance + 60 : baseClearance + 4;
    } else if (firstSeg === "doc" || cleanPath.startsWith("/doc/")) {
      baseOffset = Math.max(input.bottomInset, 12) + 76;
    } else if (firstSeg === "capture" || cleanPath === "/capture") {
      baseOffset = Math.max(input.bottomInset, 12) + 116;
    } else {
      baseOffset = Math.max(input.bottomInset, 12) + 16;
    }
  }

  if (!input.insideModal && input.keyboardHeight && input.keyboardHeight > 0) {
    return Math.max(baseOffset, input.keyboardHeight + 12);
  }
  return baseOffset;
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
  const isSepia = usePaperPalette && theme.paperMode === MOBILE_PAPER_MODES.byKey.Sepia;
  return isSepia
    ? theme.colors.blockquoteSepiaForeground
    : theme.colors.blockquoteForeground;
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
