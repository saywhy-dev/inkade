import { useEffect } from "react";

let katexStylesRequested = false;

type KatexStylesheetImporter = () => Promise<unknown>;

const importKatexStylesheet: KatexStylesheetImporter = () => import("@inkade/editor/katex.css");

/**
 * Loads KaTeX CSS (and its fonts) at most once, retrying after a transient failure.
 *
 * The stylesheet is an on-demand chunk, so a deploy-time stale chunk, an offline blip or a blocked
 * request rejects the import. Marking the session as "requested" before the import settles would
 * leave every later math document unstyled until a full reload.
 */
export async function loadKatexStylesheetOnce(
  importer: KatexStylesheetImporter = importKatexStylesheet,
): Promise<boolean> {
  if (katexStylesRequested) return true;
  katexStylesRequested = true;
  try {
    await importer();
    return true;
  } catch {
    // intentional-fallback: a transient lazy-chunk failure must stay retryable on the next mount.
    katexStylesRequested = false;
    return false;
  }
}

/** Lazily loads KaTeX CSS only when a reader/editor view mounts. */
export function useKatexStylesheet(): void {
  useEffect(() => {
    if (typeof document === "undefined") return;
    void loadKatexStylesheetOnce();
  }, []);
}
