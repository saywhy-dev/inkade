import { stripLeadingDuplicateExcerptTitle } from "@inkade/core";
import type { MobileTheme } from "../../theme/tokens.ts";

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

export interface FloatingFabShadowSpec {
  readonly shadowColor: string;
  readonly shadowOpacity: number;
  readonly shadowRadius: number;
  readonly elevation: number;
}

export interface UndoToastTimerController {
  readonly schedule: (durationMs: number, onExpire: () => void) => void;
  readonly cancel: () => void;
  readonly handleUndo: (onUndo: (() => void | Promise<void>) | undefined) => void;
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

export function resolveBottomSheetSurfaceColor(theme: MobileTheme): string {
  if (!theme.isDark) return theme.colors.canvas;
  if (theme.uiSkinId === "inkade" || theme.uiSkinId === "minimal") return "#14161B";
  return theme.colors.popover || "#14161B";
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
  if (theme.radii.pill === 0) {
    return { trackRadius: 0, thumbRadius: 0, trackPadding: 3 };
  }
  return { trackRadius: 11, thumbRadius: 8, trackPadding: 3 };
}

export function resolveUndoToastRadii(theme: Pick<MobileTheme, "radii">): UndoToastRadii {
  if (theme.radii.pill === 0) {
    return { containerRadius: 0, buttonRadius: 0, paddingRight: 5, paddingVertical: 5 };
  }
  return { containerRadius: 14, buttonRadius: 9, paddingRight: 5, paddingVertical: 5 };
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

export function resolveFloatingFabShadow(
  theme: Pick<MobileTheme, "isDark"> & {
    readonly colors: Pick<MobileTheme["colors"], "actionTint">;
  },
): FloatingFabShadowSpec {
  if (theme.isDark) {
    return { shadowColor: "#000000", shadowOpacity: 0.28, shadowRadius: 10, elevation: 4 };
  }
  return {
    shadowColor: theme.colors.actionTint,
    shadowOpacity: 0.28,
    shadowRadius: 14,
    elevation: 6,
  };
}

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
    if (onUndo) void onUndo();
  };

  return { schedule, cancel, handleUndo };
}
