import { useSafeAreaInsets } from "react-native-safe-area-context";
import { computeFloatingDockClearance } from "../../shell/tab-fab-visibility.ts";

const TAB_DOCK_EXTRA_BREATHING_PX = 12;

/**
 * Pure bottom padding calculation clearing the floating capsule tab bar across gesture
 * and 3-button OS navigation bars.
 */
export function resolveTabDockBottomPadding(bottomInset: number): number {
  return computeFloatingDockClearance(bottomInset) + TAB_DOCK_EXTRA_BREATHING_PX;
}

/**
 * Shared scroll-container bottom clearance for tab-level lists rendered above
 * `FloatingCapsuleTabBar`. Honors an explicit `bottomPadding` prop when embedded inside
 * non-tab detail shells (e.g. Space Hub / Project Detail).
 */
export function useTabDockBottomPadding(explicitBottomPadding?: number): number {
  const insets = useSafeAreaInsets();
  if (typeof explicitBottomPadding === "number" && Number.isFinite(explicitBottomPadding)) {
    return explicitBottomPadding;
  }
  return resolveTabDockBottomPadding(insets.bottom);
}
