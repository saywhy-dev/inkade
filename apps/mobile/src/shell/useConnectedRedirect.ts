import { useIsFocused, useRouter } from "expo-router";
import { useContext, useEffect, useRef } from "react";
import { ActivitySurfaceContext } from "./activity-recovery.ts";
import { consumePendingDeepLink } from "./pending-deep-link.ts";

/**
 * Consumes any pending deep link at most once inside an effect after the auth gate becomes
 * connected (never during render, preventing StrictMode double-render deep-link loss).
 */
export function useConnectedDeepLinkRedirect(options: {
  readonly isReady: boolean;
  readonly fromIndex?: boolean;
}): void {
  const router = useRouter();
  const focused = useIsFocused();
  const didRedirectRef = useRef(false);
  const surface = useContext(ActivitySurfaceContext);

  useEffect(() => {
    if (!options.isReady) {
      didRedirectRef.current = false;
      return;
    }
    if (!focused || didRedirectRef.current || (surface && !surface.active)) return;
    didRedirectRef.current = true;
    const link = consumePendingDeepLink();
    router.replace(surface && options.fromIndex ? surface.resolveIndex(link) : link ?? "/(tabs)/daily");
  }, [surface, focused, options.isReady, options.fromIndex, router]);
}
