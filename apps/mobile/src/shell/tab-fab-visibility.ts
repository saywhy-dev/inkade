export type MobileTabKey = "daily" | "inbox" | "library" | "threads";

export const FLOATING_DOCK_HEIGHT = 58;

/**
 * Computes the bottom offset of the floating split-capsule dock above the OS gesture bar.
 */
export function computeFloatingDockBottomOffset(bottomInset: number): number {
  return Math.max(bottomInset, 10) + 8;
}

/**
 * Computes the scroll-content bottom clearance needed so lists and toasts clear the
 * floating split-capsule dock cleanly across gesture-nav and 3-button Android/iOS insets.
 */
export function computeFloatingDockClearance(bottomInset: number): number {
  return Math.max(bottomInset, 10) + 84;
}

/**
 * Resolves the active root tab key (`daily` | `inbox` | `library` | `threads`) from
 * Expo Router's current segments and pathname.
 */
export function resolveActiveMobileTab(
  segments: readonly string[],
  pathname: string,
): MobileTabKey {
  const cleanPath = pathname.trim().toLowerCase().replace(/\/+$/, "");
  const lastSegment = segments[segments.length - 1]?.toLowerCase() ?? "";

  if (lastSegment === "inbox" || cleanPath.endsWith("/inbox")) {
    return "inbox";
  }
  if (lastSegment === "library" || cleanPath.endsWith("/library")) {
    return "library";
  }
  if (lastSegment === "threads" || cleanPath.endsWith("/threads")) {
    return "threads";
  }
  return "daily";
}

export interface TabsFloatingFabVisibilityInput {
  readonly segments: readonly string[];
  readonly pathname: string;
  readonly keyboardVisible: boolean;
  readonly libraryView?: string | readonly string[] | null | undefined;
}

let activeLibraryViewState: string | null = null;
const libraryViewListeners = new Set<() => void>();

function normalizeLibraryView(raw: string | readonly string[] | null | undefined): string {
  const first = typeof raw === "string" ? raw : raw?.[0];
  return typeof first === "string" ? first.trim().toLowerCase() : "";
}

/**
 * Returns the latest active Library sub-view reported by the mounted Library tab screen,
 * or `null` when Library has not yet mounted.
 */
export function getActiveLibraryView(): string | null {
  return activeLibraryViewState;
}

/**
 * Publishes the active Library sub-view (`documents` | `highlights` | `tasks` | `trash`)
 * so the tabs layout can hide the global `+` capture FAB immediately when viewing Trash.
 */
export function setActiveLibraryView(nextView: string | null): void {
  const normalized = nextView ? normalizeLibraryView(nextView) || null : null;
  if (activeLibraryViewState === normalized) return;
  activeLibraryViewState = normalized;
  for (const listener of libraryViewListeners) {
    listener();
  }
}

export function subscribeActiveLibraryView(listener: () => void): () => void {
  libraryViewListeners.add(listener);
  return () => {
    libraryViewListeners.delete(listener);
  };
}

/**
 * Determines whether the global `+` capture FAB should be shown over the bottom tab bar.
 * Hides while the soft keyboard is visible, on the `daily` tab (which has its own sticky
 * Quick-Append composer), on the `threads` tab (Agent coordination & approval inbox where
 * a capture FAB would occlude thread cards), and when the Library tab is displaying read-only
 * `highlights` or `trash`, showing cleanly on `inbox`, `library?view=documents`, and `tasks`.
 */
export function shouldShowTabsFloatingFab(input: TabsFloatingFabVisibilityInput): boolean {
  if (input.keyboardVisible) {
    return false;
  }
  const cleanPath = input.pathname.trim().toLowerCase().replace(/\/+$/, "");
  const lastSegment = input.segments[input.segments.length - 1]?.toLowerCase() ?? "";

  if (
    lastSegment === "daily" ||
    lastSegment === "threads" ||
    cleanPath === "" ||
    cleanPath === "/" ||
    cleanPath === "/daily" ||
    cleanPath === "/(tabs)" ||
    cleanPath === "/(tabs)/daily" ||
    cleanPath.endsWith("/daily") ||
    cleanPath.endsWith("/threads")
  ) {
    return false;
  }

  const isLibraryTab = lastSegment === "library" || cleanPath.endsWith("/library");
  if (isLibraryTab) {
    const normalizedView = normalizeLibraryView(input.libraryView);
    return normalizedView !== "trash" && normalizedView !== "highlights";
  }

  return lastSegment === "inbox" || cleanPath.endsWith("/inbox");
}
