export interface TabsFloatingFabVisibilityInput {
  readonly segments: readonly string[];
  readonly pathname: string;
  readonly keyboardVisible: boolean;
}

/**
 * Determines whether the global `+` capture FAB should be shown over the bottom tab bar.
 * Hides while the soft keyboard is visible and on the `daily` tab (which has its own sticky
 * Quick-Append composer), showing cleanly on `inbox`, `library`, and `threads`.
 */
export function shouldShowTabsFloatingFab(input: TabsFloatingFabVisibilityInput): boolean {
  if (input.keyboardVisible) {
    return false;
  }
  const cleanPath = input.pathname.trim().toLowerCase().replace(/\/+$/, "");
  const lastSegment = input.segments[input.segments.length - 1]?.toLowerCase() ?? "";

  if (
    lastSegment === "daily" ||
    cleanPath === "" ||
    cleanPath === "/" ||
    cleanPath === "/daily" ||
    cleanPath === "/(tabs)" ||
    cleanPath === "/(tabs)/daily" ||
    cleanPath.endsWith("/daily")
  ) {
    return false;
  }

  return (
    lastSegment === "inbox" ||
    lastSegment === "library" ||
    lastSegment === "threads" ||
    cleanPath.endsWith("/inbox") ||
    cleanPath.endsWith("/library") ||
    cleanPath.endsWith("/threads")
  );
}
