import { useRouter, type Href } from "expo-router";
import { useEffect, useRef, useState } from "react";
import { consumePendingDeepLink } from "./pending-deep-link.ts";

/**
 * Consumes any pending deep link at most once inside an effect after the auth gate becomes
 * connected (never during render, preventing StrictMode double-render deep-link loss).
 */
export function useConnectedDeepLinkRedirect(options: {
  readonly isReady: boolean;
  readonly preferredTarget?: string | null | undefined;
  readonly fallbackTarget?: Href | undefined;
}): Href | null {
  const router = useRouter();
  const [resolvedTarget, setResolvedTarget] = useState<Href | null>(null);
  const didRedirectRef = useRef(false);
  const fallback = options.fallbackTarget ?? "/(tabs)/daily";

  useEffect(() => {
    if (!options.isReady) {
      didRedirectRef.current = false;
      setResolvedTarget(null);
      return;
    }
    if (didRedirectRef.current) return;
    didRedirectRef.current = true;
    const target: Href = options.preferredTarget ?? consumePendingDeepLink() ?? fallback;
    setResolvedTarget(target);
    router.replace(target);
  }, [fallback, options.isReady, options.preferredTarget, router]);

  return resolvedTarget;
}
