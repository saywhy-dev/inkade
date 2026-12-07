import type { MobileTheme } from "../../theme/tokens.ts";

export type MobileChipTone = "default" | "accent" | "warning" | "destructive";

export interface ChipColors {
  readonly backgroundColor: string;
  readonly borderColor: string;
  readonly textColor: string;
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
 * Resolves the foreground `Pressable` background color for `MobileRow`.
 * Always returns an opaque surface color at rest (`theme.colors.card`) so `ReanimatedSwipeable`
 * action trays behind the row never bleed through.
 */
export function resolveRowBackground(
  theme: MobileTheme,
  selected: boolean,
  pressed: boolean,
): string {
  if (pressed) return theme.colors.surfaceActive;
  if (selected) return theme.colors.subtle;
  return theme.colors.card;
}

/**
 * Resolves light & dark high-contrast chip colors: solid `primary` fill with `onPrimary` text
 * when selected; crisp `card` surface with `border` hairline when unselected.
 */
export function resolveChipColors(
  theme: MobileTheme,
  selected: boolean,
  tone: MobileChipTone,
): ChipColors {
  if (selected) {
    if (tone === "warning") {
      return {
        backgroundColor: theme.colors.warning,
        borderColor: theme.colors.warning,
        textColor: theme.isDark ? "#18181b" : "#ffffff",
      };
    }
    if (tone === "destructive") {
      return {
        backgroundColor: theme.colors.destructive,
        borderColor: theme.colors.destructive,
        textColor: theme.isDark ? "#18181b" : "#ffffff",
      };
    }
    return {
      backgroundColor: theme.colors.primary,
      borderColor: theme.colors.primary,
      textColor: theme.colors.onPrimary,
    };
  }

  if (tone === "accent") {
    return {
      backgroundColor: theme.colors.primarySubtle,
      borderColor: theme.colors.border,
      textColor: theme.colors.subtleText,
    };
  }
  if (tone === "warning") {
    return {
      backgroundColor: theme.colors.warningSubtle,
      borderColor: theme.colors.border,
      textColor: theme.colors.warning,
    };
  }
  if (tone === "destructive") {
    return {
      backgroundColor: theme.colors.destructiveSubtle,
      borderColor: theme.colors.border,
      textColor: theme.colors.destructive,
    };
  }

  return {
    backgroundColor: theme.colors.card,
    borderColor: theme.colors.border,
    textColor: theme.colors.foreground,
  };
}

/**
 * Computes generous `ScrollView` bottom clearance inside `MobileBottomSheet` so the final card
 * never clips against the system gesture bar or sticky footer.
 */
export function resolveBottomSheetScrollBottomPadding(input: {
  readonly insetBottom: number;
  readonly hasFooter: boolean;
}): number {
  if (input.hasFooter) {
    return 20;
  }
  return Math.max(input.insetBottom, 16) + 24;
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
