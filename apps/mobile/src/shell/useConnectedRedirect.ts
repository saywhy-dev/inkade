import { useIsFocused, useRouter, type Href } from "expo-router";
import { useEffect, useRef } from "react";
import { consumePendingDeepLink } from "./pending-deep-link.ts";

/**
 * Consumes any pending deep link at most once inside an effect after the auth gate becomes
 * connected (never during render, preventing StrictMode double-render deep-link loss).
 */
export function useConnectedDeepLinkRedirect(options: {
  readonly isReady: boolean;
  readonly fallbackTarget?: Href | undefined;
}): void {
  const router = useRouter();
  const focused = useIsFocused();
  const didRedirectRef = useRef(false);
  const fallback = options.fallbackTarget ?? "/(tabs)/daily";

  useEffect(() => {
    if (!options.isReady) {
      didRedirectRef.current = false;
      return;
    }
    if (!focused || didRedirectRef.current) return;
    didRedirectRef.current = true;
    router.replace(consumePendingDeepLink() ?? fallback);
  }, [fallback, focused, options.isReady, router]);
}
