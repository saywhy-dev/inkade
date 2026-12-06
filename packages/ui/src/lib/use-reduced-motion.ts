"use client";

import { useEffect, useState } from "react";
import { prefersReducedMotion } from "./utils.ts";

/**
 * Reactively tracks both `<html data-motion="reduced-pulse">` and the OS
 * `(prefers-reduced-motion: reduce)` media query so UI motion components update live.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState<boolean>(() => prefersReducedMotion());

  useEffect(() => {
    const sync = () => {
      setReduced(prefersReducedMotion());
    };
    sync();

    let observer: MutationObserver | undefined;
    if (typeof document !== "undefined" && typeof MutationObserver !== "undefined") {
      observer = new MutationObserver(sync);
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["data-motion"],
      });
    }

    const mediaQuery =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    mediaQuery?.addEventListener("change", sync);

    return () => {
      observer?.disconnect();
      mediaQuery?.removeEventListener("change", sync);
    };
  }, []);

  return reduced;
}
