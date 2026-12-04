import { useEffect } from "react";

let katexStylesRequested = false;

/**
 * Lazily loads KaTeX CSS (and its font files) only when a reader/editor view mounts,
 * keeping `vendor-katex-*.css` and KaTeX `.woff2` fonts out of the initial page preload
 * while remaining a safe no-op in non-Vite test runners (e.g. `bun test`).
 */
export function useKatexStylesheet(): void {
  useEffect(() => {
    if (katexStylesRequested || typeof document === "undefined") {
      return;
    }
    katexStylesRequested = true;
    void import("@inkade/editor/katex.css").catch(() => undefined);
  }, []);
}
