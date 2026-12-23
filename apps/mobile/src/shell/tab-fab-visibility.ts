import { PRIMARY_NAV_ITEM_IDS, type PrimaryNavItemId } from "@inkade/core";

export type MobileTabKey = Exclude<PrimaryNavItemId, "projects">;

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
 * Resolves the active root tab key (`daily` | `tasks` | `inbox` | `library`) from
 * Expo Router's current segments and pathname.
 */
export function resolveActiveMobileTab(
  segments: readonly string[],
  pathname: string,
): MobileTabKey {
  const cleanPath = pathname.trim().toLowerCase().replace(/\/+$/, "");
  const lastSegment = segments[segments.length - 1]?.toLowerCase() ?? "";

  if (lastSegment === "inbox" || cleanPath.endsWith("/inbox")) {
    return PRIMARY_NAV_ITEM_IDS.byKey.Inbox;
  }
  if (lastSegment === "library" || cleanPath.endsWith("/library")) {
    return PRIMARY_NAV_ITEM_IDS.byKey.Library;
  }
  if (
    lastSegment === "tasks" ||
    cleanPath === "/tasks" ||
    cleanPath.endsWith("/tasks")
  ) {
    return PRIMARY_NAV_ITEM_IDS.byKey.Tasks;
  }
  return PRIMARY_NAV_ITEM_IDS.byKey.Daily;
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
 * Publishes the active Library sub-view (`documents` | `projects` | `highlights` | `trash`)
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

export type TabsFloatingFabContext = "daily_quick_append" | "capture";

function canShowTabsFloatingFab(input: TabsFloatingFabVisibilityInput): boolean {
  if (input.keyboardVisible) {
    return false;
  }
  const cleanPath = input.pathname.trim().toLowerCase().replace(/\/+$/, "");
  const lastSegment = input.segments[input.segments.length - 1]?.toLowerCase() ?? "";

  if (
    cleanPath === "" ||
    cleanPath === "/" ||
    cleanPath === "/(tabs)"
  ) {
    return false;
  }

  if (
    lastSegment === "daily" ||
    cleanPath === "/daily" ||
    cleanPath === "/(tabs)/daily" ||
    cleanPath.endsWith("/daily")
  ) {
    return true;
  }

  if (lastSegment === "tasks" || cleanPath === "/tasks" || cleanPath.endsWith("/tasks")) {
    return true;
  }

  const isLibraryTab = lastSegment === "library" || cleanPath.endsWith("/library");
  if (isLibraryTab) {
    const normalizedView = normalizeLibraryView(input.libraryView);
    return normalizedView !== "trash";
  }

  return lastSegment === "inbox" || cleanPath.endsWith("/inbox");
}

/**
 * Resolves the single contextual action for the floating `+` FAB: Daily expands the inline
 * quick-append dock, while Tasks/Inbox/Library open the capture flow. Returns `null` when no
 * FAB should be rendered so exactly one contextual FAB exists per eligible tab screen.
 */
export function resolveTabsFloatingFabContext(
  input: TabsFloatingFabVisibilityInput,
): TabsFloatingFabContext | null {
  if (!canShowTabsFloatingFab(input)) return null;
  return resolveActiveMobileTab(input.segments, input.pathname) === PRIMARY_NAV_ITEM_IDS.byKey.Daily
    ? "daily_quick_append"
    : "capture";
}

/**
 * Determines whether the global contextual `+` FAB should be shown over the bottom tab bar.
 * Hides while the soft keyboard is visible, on bare bootstrap routes, and when Library displays
 * read-only `trash`.
 */
export function shouldShowTabsFloatingFab(input: TabsFloatingFabVisibilityInput): boolean {
  return resolveTabsFloatingFabContext(input) !== null;
}
