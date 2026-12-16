import type { NormalizedTextIndex } from "./anchor-index.ts";

export interface MarkdownStrippedSegmentIndex {
  readonly normalizedLower: string;
  readonly origStarts: readonly number[];
  readonly origEnds: readonly number[];
}

const markdownStrippedIndexCache = new WeakMap<
  NormalizedTextIndex,
  MarkdownStrippedSegmentIndex | null
>();

/**
 * Strips common inline Markdown punctuation (backticks, emphasis, strikethrough,
 * highlights, links, wikilinks) while leaving snake_case underscores untouched.
 */
export function stripInlineMarkdownFormatting(raw: string): string {
  return raw
    .replace(/\[\[[^|\]]+\|([^\]]+)\]\]/g, "$1")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]\n]+)\]\([^)\n]+\)/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/==([^=\n]+)==/g, "$1")
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/~~([^~\n]+)~~/g, "$1")
    .replace(/(^|[^\w])\*([^*\n]+)\*(?=[^\w]|$)/g, "$1$2")
    .replace(/(^|[^\w])_([^_\n]+)_(?=[^\w]|$)/g, "$1$2");
}

function buildMarkdownStrippedIndex(text: string): {
  readonly normalized: string;
  readonly origStarts: readonly number[];
  readonly origEnds: readonly number[];
} {
  let normalized = "";
  const origStarts: number[] = [];
  const origEnds: number[] = [];
  let prevSpace = false;
  let i = 0;

  while (i < text.length) {
    const two = text.slice(i, i + 2);
    if (two === "**" || two === "__" || two === "==" || two === "~~" || two === "[[" || two === "]]") {
      i += 2;
      continue;
    }
    const ch = text.charAt(i);
    if (ch === "`") {
      i += 1;
      continue;
    }
    if (ch === "]" && text[i + 1] === "(") {
      const closeParen = text.indexOf(")", i + 2);
      const newline = text.indexOf("\n", i + 2);
      if (closeParen !== -1 && (newline === -1 || closeParen < newline)) {
        i = closeParen + 1;
        continue;
      }
    }
    if (ch === "[" && text.indexOf("](", i + 1) !== -1) {
      const nl = text.indexOf("\n", i + 1);
      const linkSep = text.indexOf("](", i + 1);
      if (nl === -1 || linkSep < nl) {
        i += 1;
        continue;
      }
    }
    if (/\s/.test(ch)) {
      if (!prevSpace && normalized.length > 0) {
        normalized += " ";
        origStarts.push(i);
        origEnds.push(i + 1);
        prevSpace = true;
      }
      i += 1;
      continue;
    }
    prevSpace = false;
    normalized += ch;
    origStarts.push(i);
    origEnds.push(i + 1);
    i += 1;
  }

  return { normalized, origStarts, origEnds };
}

export function getOrCreateMarkdownStrippedIndex(
  index: NormalizedTextIndex,
): MarkdownStrippedSegmentIndex | null {
  if (markdownStrippedIndexCache.has(index)) {
    return markdownStrippedIndexCache.get(index) ?? null;
  }
  if (!/[`*_=~\[\]]/.test(index.fullText)) {
    markdownStrippedIndexCache.set(index, null);
    return null;
  }
  const mdIdx = buildMarkdownStrippedIndex(index.fullText);
  const cached: MarkdownStrippedSegmentIndex = {
    normalizedLower: mdIdx.normalized.toLowerCase(),
    origStarts: mdIdx.origStarts,
    origEnds: mdIdx.origEnds,
  };
  markdownStrippedIndexCache.set(index, cached);
  return cached;
}
