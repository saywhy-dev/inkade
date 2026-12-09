import {
  createNormalizedTextIndex,
  findDirectOrFuzzyAnchor,
  findFuzzyMatchesInNormalized,
  matchExactHighlightAnchor,
  scoreContextSimilarity,
  type AnchorMatchResult,
  type AnchorSpec,
  type NormalizedTextIndex,
} from "./anchor-index.ts";

export const DEFAULT_HIGHLIGHT_CONTEXT_CHARS = 64;
export const MAX_HIGHLIGHT_QUOTE_CHARS = 4000;
export const MAX_HIGHLIGHT_CONTEXT_CHARS = 1000;

const MIN_PARTIAL_ANCHOR_CHARS = 24;
const MAX_PARTIAL_ANCHOR_SLICE_CHARS = 28;
const PARTIAL_ANCHOR_RATIO = 0.55;

function pickPartialAnchorQuote(quoteLower: string, strippedQuoteLower: string): string {
  if (quoteLower.length >= MIN_PARTIAL_ANCHOR_CHARS) return quoteLower;
  if (strippedQuoteLower.length >= MIN_PARTIAL_ANCHOR_CHARS) return strippedQuoteLower;
  return "";
}

/**
 * Matches an anchor against a precomputed `NormalizedTextIndex` without rebuilding
 * whitespace-normalized or Markdown-stripped offset tables across repeated calls.
 */
export function matchHighlightAnchorWithIndex(
  index: NormalizedTextIndex,
  anchor: AnchorSpec,
): AnchorMatchResult | null {
  const quote = anchor.quote.trim();
  const text = index.fullText;
  if (!text || !quote) return null;

  const prefix = anchor.prefixContext ?? "";
  const suffix = anchor.suffixContext ?? "";
  const resolved = findDirectOrFuzzyAnchor(index, quote, prefix, suffix);
  if (resolved.match) {
    return resolved.match;
  }

  const { normalizedLower: normLower, origStarts, origEnds } = index;
  const effectivePartialQuote = pickPartialAnchorQuote(
    resolved.quoteLower,
    resolved.strippedQuoteLower,
  );
  if (effectivePartialQuote.length >= MIN_PARTIAL_ANCHOR_CHARS) {
    const head = effectivePartialQuote.slice(
      0,
      Math.min(
        MAX_PARTIAL_ANCHOR_SLICE_CHARS,
        Math.floor(effectivePartialQuote.length * PARTIAL_ANCHOR_RATIO),
      ),
    );
    const headIdx = normLower.indexOf(head);
    if (headIdx !== -1) {
      const start = origStarts[headIdx] ?? 0;
      const end = origEnds[Math.min(origEnds.length - 1, headIdx + head.length - 1)] ?? start;
      return { start, end, exact: false };
    }
  }

  return null;
}

/**
 * Context-aware highlight matcher that keeps existing exact/fuzzy behavior while anchoring
 * partial (`>=24` char) edge fallbacks near `prefixContext`/`suffixContext` instead of jumping
 * to the first document occurrence.
 */
export function matchHighlightAnchorContextualWithIndex(
  index: NormalizedTextIndex,
  anchor: AnchorSpec,
): AnchorMatchResult | null {
  const quote = anchor.quote.trim();
  const text = index.fullText;
  if (!text || !quote) return null;

  const prefix = anchor.prefixContext ?? "";
  const suffix = anchor.suffixContext ?? "";
  const resolved = findDirectOrFuzzyAnchor(index, quote, prefix, suffix);
  if (resolved.match) {
    return resolved.match;
  }

  const { normalizedLower: normLower, origStarts, origEnds } = index;
  const effectivePartialQuote = pickPartialAnchorQuote(
    resolved.quoteLower,
    resolved.strippedQuoteLower,
  );
  if (effectivePartialQuote.length < MIN_PARTIAL_ANCHOR_CHARS) {
    return null;
  }

  const sliceLen = Math.min(
    MAX_PARTIAL_ANCHOR_SLICE_CHARS,
    Math.floor(effectivePartialQuote.length * PARTIAL_ANCHOR_RATIO),
  );
  const head = effectivePartialQuote.slice(0, sliceLen);
  const tail = effectivePartialQuote.slice(-sliceLen);
  const hasStrongContext =
    resolved.normPrefixLower.trim().length >= 4 || resolved.normSuffixLower.trim().length >= 4;

  const candidatePositions: Array<{
    readonly pos: number;
    readonly len: number;
    readonly isHead: boolean;
  }> = [];
  for (const pos of findFuzzyMatchesInNormalized(normLower, head)) {
    candidatePositions.push({ pos, len: head.length, isHead: true });
  }
  if (tail && tail !== head) {
    for (const pos of findFuzzyMatchesInNormalized(normLower, tail)) {
      candidatePositions.push({ pos, len: tail.length, isHead: false });
    }
  }
  if (candidatePositions.length === 0) {
    return null;
  }

  const firstCandidate = candidatePositions[0];
  if (!firstCandidate) return null;
  let best = firstCandidate;
  let bestScore = -1;
  for (const cand of candidatePositions) {
    const score = scoreContextSimilarity(
      normLower,
      cand.pos,
      cand.pos + cand.len,
      cand.isHead ? resolved.normPrefixLower : "",
      cand.isHead ? "" : resolved.normSuffixLower,
    );
    if (score > bestScore) {
      bestScore = score;
      best = cand;
    }
  }

  if (hasStrongContext && candidatePositions.length > 1 && bestScore <= 0) {
    return null;
  }

  const start = origStarts[best.pos] ?? 0;
  const end = origEnds[Math.min(origEnds.length - 1, best.pos + best.len - 1)] ?? start;
  return { start, end, exact: false };
}

export function matchHighlightAnchorContextual(
  text: string,
  anchor: AnchorSpec,
): AnchorMatchResult | null {
  const quote = anchor.quote.trim();
  if (!text || !quote) return null;
  const exact = matchExactHighlightAnchor(
    text,
    quote,
    anchor.prefixContext ?? "",
    anchor.suffixContext ?? "",
  );
  if (exact) {
    return exact;
  }
  return matchHighlightAnchorContextualWithIndex(createNormalizedTextIndex(text), anchor);
}

/**
 * Triple-context fuzzy anchor matcher (`quote`, `prefixContext`, `suffixContext`)
 * mapping persisted W3C TextQuoteSelector highlights or ADE `selectionAnchor`s onto document text.
 */
export function matchHighlightAnchor(text: string, anchor: AnchorSpec): AnchorMatchResult | null {
  const quote = anchor.quote.trim();
  if (!text || !quote) return null;

  const exact = matchExactHighlightAnchor(
    text,
    quote,
    anchor.prefixContext ?? "",
    anchor.suffixContext ?? "",
  );
  if (exact) {
    return exact;
  }

  return matchHighlightAnchorWithIndex(createNormalizedTextIndex(text), anchor);
}

/**
 * Computes W3C-style prefixContext / quote / suffixContext around a quote within fullText.
 */
export function buildHighlightContextFromText(
  fullText: string,
  rawQuote: string,
  startOffset?: number,
  contextLength = DEFAULT_HIGHLIGHT_CONTEXT_CHARS,
): {
  readonly quote: string;
  readonly prefixContext: string;
  readonly suffixContext: string;
} | null {
  const quote = rawQuote.trim().slice(0, MAX_HIGHLIGHT_QUOTE_CHARS);
  if (!quote) return null;

  const clampedContext = Math.max(0, Math.min(contextLength, MAX_HIGHLIGHT_CONTEXT_CHARS));
  const idx =
    typeof startOffset === "number" && startOffset >= 0
      ? startOffset
      : fullText.indexOf(quote);

  if (idx < 0) {
    return {
      quote,
      prefixContext: "",
      suffixContext: "",
    };
  }

  const prefixStart = Math.max(0, idx - clampedContext);
  const suffixEnd = Math.min(fullText.length, idx + quote.length + clampedContext);
  return {
    quote,
    prefixContext: fullText.slice(prefixStart, idx),
    suffixContext: fullText.slice(idx + quote.length, suffixEnd),
  };
}
