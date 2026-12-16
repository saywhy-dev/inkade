import { useEffect, useState } from "react";
import { notifyKatexRequested } from "../../core/katex-lazy.ts";

/** The default export of `katex`, obtained only through a dynamic import. */
export type LazyKatex = typeof import("katex").default;

let loadedKatex: LazyKatex | null = null;
let katexPromise: Promise<LazyKatex> | null = null;

/** Test-only reset for the module-level KaTeX module cache (keeps test files order-independent). */
export function resetKatexNodeLazyStateForTests(): void {
  loadedKatex = null;
  katexPromise = null;
}

/** Synchronous fast path: returns the KaTeX module once loaded, so editing causes no flicker. */
export function getLoadedKatex(): LazyKatex | null {
  return loadedKatex;
}

/** Loads KaTeX at most once; a failed chunk clears the cache so the next render can retry. */
export function loadKatexLazy(): Promise<LazyKatex> {
  if (loadedKatex) return Promise.resolve(loadedKatex);
  if (!katexPromise) {
    notifyKatexRequested();
    katexPromise = import("katex").then(
      (module) => {
        loadedKatex = module.default;
        return loadedKatex;
      },
      (error: unknown) => {
        katexPromise = null;
        throw error;
      },
    );
  }
  return katexPromise;
}

/**
 * Returns the loaded KaTeX module, triggering its chunk only when `enabled` (e.g. the node has a
 * non-empty LaTeX source). Failures silence this component but leave the cache retryable.
 */
export function useLazyKatex(enabled: boolean): LazyKatex | null {
  const [katex, setKatex] = useState<LazyKatex | null>(() => (enabled ? getLoadedKatex() : null));

  useEffect(() => {
    if (!enabled) return;
    const cached = getLoadedKatex();
    if (cached) {
      setKatex(cached);
      return;
    }
    let cancelled = false;
    void loadKatexLazy().then(
      (loaded) => {
        if (!cancelled) setKatex(loaded);
      },
      () => {
        // loadKatexLazy cleared its cache; the next edit/mount retries the failed chunk.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [enabled]);

  return katex;
}
