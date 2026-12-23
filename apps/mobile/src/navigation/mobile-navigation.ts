import { useNavigation, useRouter, type Href } from "expo-router";
import { useCallback } from "react";
import type { MobileTabKey } from "../shell/tab-fab-visibility.ts";
type MobileQueryParamValue = string | number | boolean | null | undefined;

interface MobileTabRouterLike {
  dismissTo(href: Href): void;
}

interface MobileBackRouterLike {
  canGoBack(): boolean;
  back(): void;
  replace(href: Href): void;
}

export const MOBILE_TAB_ROUTES: Readonly<Record<MobileTabKey, `/(tabs)/${MobileTabKey}`>> = {
  daily: "/(tabs)/daily",
  tasks: "/(tabs)/tasks",
  inbox: "/(tabs)/inbox",
  library: "/(tabs)/library",
};

function buildMobileTabHref(
  tab: MobileTabKey,
  params?: Readonly<Record<string, MobileQueryParamValue>>,
): Href {
  const basePath = MOBILE_TAB_ROUTES[tab];
  if (!params) {
    return basePath;
  }
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    const text = String(value).trim();
    if (text.length === 0) continue;
    search.set(key, text);
  }
  const query = search.toString();
  return query.length > 0 ? `${basePath}?${query}` : basePath;
}

/**
 * Switches to a primary `(tabs)` route using `dismissTo` so nested modals or detail screens
 * unwind to the active tab stack rather than pushing duplicate `(tabs)` screens.
 */
export function navigateToTab(
  routerLike: MobileTabRouterLike,
  tab: MobileTabKey,
  params?: Readonly<Record<string, MobileQueryParamValue>>,
): void {
  routerLike.dismissTo(buildMobileTabHref(tab, params));
}

/**
 * Returns to the previous native stack screen when history exists, or falls back via `replace`
 * to a context-appropriate route (e.g. cold deep link or standalone modal launch).
 */
export function navigateBackOrFallback(
  routerLike: MobileBackRouterLike,
  fallbackRoute: Href = "/(tabs)/daily",
): void {
  if (routerLike.canGoBack()) {
    routerLike.back();
    return;
  }
  routerLike.replace(fallbackRoute);
}

/**
 * Screen-scoped back action that queries `useNavigation().canGoBack()` / `goBack()` rather than
 * Expo Router's module-global `router.canGoBack()` ref, which can detach across Android Activity
 * configuration recreations.
 */
export function useMobileBackAction(fallbackRoute: Href = "/(tabs)/daily"): () => void {
  const router = useRouter();
  const navigation = useNavigation();
  return useCallback(() => {
    navigateBackOrFallback(
      {
        canGoBack: () => navigation.canGoBack(),
        back: () => navigation.goBack(),
        replace: (href) => router.replace(href),
      },
      fallbackRoute,
    );
  }, [navigation, router, fallbackRoute]);
}
