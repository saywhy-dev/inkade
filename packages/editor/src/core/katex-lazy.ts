import { useEffect, useMemo, useState } from "react";
import type { PluggableList } from "unified";

export interface LazyMathPlugins {
  readonly remarkMath: PluggableList[number];
  readonly rehypeKatex: PluggableList[number];
}

type KatexLoadListener = () => void;

const katexLoadListeners = new Set<KatexLoadListener>();

let katexRequested = false;
let loadedMathPlugins: LazyMathPlugins | null = null;
let mathPluginsPromise: Promise<LazyMathPlugins> | null = null;

/**
 * Notifies host surfaces that a math rendering path has been requested (e.g. so the mobile
 * editor can fetch the KaTeX stylesheet and fonts at the same time as the JS chunk).
 */
export function notifyKatexRequested(): void {
  katexRequested = true;
  for (const listener of [...katexLoadListeners]) {
    listener();
  }
}

/**
 * Subscribes to math load requests. If KaTeX was already requested before this host mounted,
 * replays the notification immediately so stylesheet loading never races module loading.
 */
export function subscribeKatexLoad(listener: KatexLoadListener): () => void {
  katexLoadListeners.add(listener);
  if (katexRequested) {
    listener();
  }
  return () => {
    katexLoadListeners.delete(listener);
  };
}

function findUnescapedDollar(text: string, from: number): number {
  for (let index = from; index < text.length; index += 1) {
    if (text[index] === "\\") {
      index += 1;
      continue;
    }
    if (text[index] === "$") return index;
  }
  return -1;
}

function findClosingDoubleDollar(text: string, from: number): number {
  for (let index = from; index < text.length - 1; index += 1) {
    if (text[index] === "\\") {
      index += 1;
      continue;
    }
    if (text[index] === "$" && text[index + 1] === "$") return index;
  }
  return -1;
}

function hasInlineMathAt(text: string, openIndex: number): boolean {
  const first = text[openIndex + 1];
  if (first === undefined || /\s/.test(first)) return false;
  let index = openIndex + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char === "\n" && text[index + 1] === "\n") return false;
    if (char === "$") {
      const previous = text[index - 1];
      const next = text[index + 1];
      const closesFormula =
        previous !== undefined &&
        !/\s/.test(previous) &&
        (next === undefined || !/[0-9]/.test(next));
      if (closesFormula) return true;
    }
    index += 1;
  }
  return false;
}

/**
 * Heuristic gate for the lazy KaTeX chunk. Inline math must have a non-space opener and a closing
 * `$` that is neither preceded by whitespace nor followed by a digit, so currency text such as
 * `Price is $5` or `Price is $5 and $10` never triggers the math pipeline; escaped `\$` is ignored.
 */
export function hasMathMarkdownSyntax(markdown: string): boolean {
  let index = 0;
  while (index < markdown.length) {
    const char = markdown[index];
    if (char === "\\") {
      index += 2;
      continue;
    }
    if (char !== "$") {
      index += 1;
      continue;
    }
    if (markdown[index + 1] === "$") {
      const close = findClosingDoubleDollar(markdown, index + 2);
      if (close !== -1 && markdown.slice(index + 2, close).trim().length > 0) {
        return true;
      }
      index += 2;
      continue;
    }
    if (hasInlineMathAt(markdown, index)) return true;
    const next = findUnescapedDollar(markdown, index + 1);
    index = next === -1 ? index + 1 : next;
  }
  return false;
}

/** Synchronous fast path for the remark/rehype math plugins, avoiding a first-frame flash. */
export function getLoadedMathPlugins(): LazyMathPlugins | null {
  return loadedMathPlugins;
}

/** Loads the remark/rehype math plugins once, clearing the cache after a transient failure. */
export function loadMathPluginsLazy(): Promise<LazyMathPlugins> {
  if (!mathPluginsPromise) {
    notifyKatexRequested();
    mathPluginsPromise = Promise.all([import("remark-math"), import("rehype-katex")])
      .then(([remarkModule, rehypeModule]) => {
        loadedMathPlugins = {
          remarkMath: remarkModule.default as PluggableList[number],
          rehypeKatex: rehypeModule.default as PluggableList[number],
        };
        return loadedMathPlugins;
      })
      .catch((error: unknown) => {
        mathPluginsPromise = null;
        throw error;
      });
  }
  return mathPluginsPromise;
}

/**
 * Inserts `remarkMath` between `remarkInkadeContainers` and `remarkInkadeCallouts`, matching the
 * plugin order of `createInkadeRemarkPlugins()` without statically importing `remark-math`.
 */
/** Test-only reset for the module-level lazy math loader state (keeps test files order-independent). */
export function resetKatexLazyStateForTests(): void {
  katexRequested = false;
  loadedMathPlugins = null;
  mathPluginsPromise = null;
  katexLoadListeners.clear();
}

export function withLazyMathRemarkPlugins(
  base: PluggableList,
  remarkMath: PluggableList[number],
): PluggableList {
  const index = base.findIndex((plugin) => plugin === remarkMath);
  if (index !== -1) return base;
  // Base list: remarkGfm, remarkInkadeContainers, callouts, highlights, wikilinks, mentions.
  return [...base.slice(0, 2), remarkMath, ...base.slice(2)];
}

/**
 * Shared lazy math-plugin hook for every Markdown renderer. The initial state reads the synchronous
 * module cache, so once any document has loaded math, switching documents or remounting renders
 * KaTeX on the very first frame instead of flashing raw `$...$`.
 */
export function useLazyMathPlugins(markdown: string): LazyMathPlugins | null {
  const hasMath = useMemo(() => hasMathMarkdownSyntax(markdown), [markdown]);
  const [plugins, setPlugins] = useState<LazyMathPlugins | null>(() =>
    hasMath ? getLoadedMathPlugins() : null,
  );

  useEffect(() => {
    if (!hasMath) return;
    const cached = getLoadedMathPlugins();
    if (cached) {
      setPlugins(cached);
      return;
    }
    let cancelled = false;
    void loadMathPluginsLazy().then(
      (loaded) => {
        if (!cancelled) setPlugins(loaded);
      },
      () => {
        // The cache is cleared inside loadMathPluginsLazy; a later render retries the chunk.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [hasMath]);

  return hasMath ? plugins : null;
}
