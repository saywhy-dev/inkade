import { useEffect } from "react";

let katexStylesRequested = false;
let katexStylesInFlight: Promise<boolean> | null = null;

type KatexStylesheetImporter = () => Promise<unknown>;

const importKatexStylesheet: KatexStylesheetImporter = () =>
  import("katex/dist/katex.min.css");

/**
 * Loads KaTeX CSS (and its fonts) at most once, retrying after a transient failure.
 *
 * The stylesheet is an on-demand chunk, so a deploy-time stale chunk, an offline blip or a blocked
 * request rejects the import. Marking the session as "requested" before the import settles would
 * leave every later math document unstyled until a full reload, and concurrent callers must await
 * the same in-flight load so cold-load hydration never reveals unstyled math early.
 */
export async function ensureKatexCssLoaded(
  importer: KatexStylesheetImporter = importKatexStylesheet,
): Promise<boolean> {
  if (katexStylesRequested) return katexStylesInFlight ?? true;
  katexStylesRequested = true;
  const attempt = (async (): Promise<boolean> => {
    try {
      await importer();
      return true;
    } catch {
      // intentional-fallback: a transient lazy-chunk failure must stay retryable on the next mount.
      katexStylesRequested = false;
      return false;
    }
  })();
  katexStylesInFlight = attempt;
  const result = await attempt;
  if (katexStylesInFlight === attempt) katexStylesInFlight = null;
  return result;
}

/** Lazily loads KaTeX CSS only when a reader/editor view mounts. */
export function useKatexStylesheet(): void {
  useEffect(() => {
    if (typeof document === "undefined") return;
    void ensureKatexCssLoaded();
  }, []);
}

/** Test-only reset for the module-level loader cache (keeps test files order-independent). */
export function resetKatexStylesheetLoaderForTests(): void {
  katexStylesRequested = false;
  katexStylesInFlight = null;
}
