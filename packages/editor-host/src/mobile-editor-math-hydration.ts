import { ensureKatexCssLoaded } from "@inkade/editor/katex-css";
import { hasMathMarkdownSyntax, loadMathPluginsLazy } from "@inkade/editor/katex-lazy";

/**
 * Cold-load math hydration: detects `$...$` / `$$...$$` markdown and immediately fetches both the
 * KaTeX stylesheet and the lazy math runtime chunk. Both remain dynamic chunks and never enter the
 * static boot closure.
 */
export function hydrateMobileCanvasMath(markdown: string): Promise<void> | null {
  if (!hasMathMarkdownSyntax(markdown)) return null;
  const cssPromise = ensureKatexCssLoaded().then(() => undefined);
  const chunkPromise = loadMathPluginsLazy().then(
    () => undefined,
    () => {
      // intentional-fallback: a transient math chunk failure stays retryable on the next render.
      return undefined;
    },
  );
  return Promise.all([cssPromise, chunkPromise]).then(() => undefined);
}
