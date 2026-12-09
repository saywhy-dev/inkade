import {
  getOrCreateMarkdownStrippedIndex,
  stripInlineMarkdownFormatting,
} from "./markdown-strip.ts";

export interface AnchorMatchResult {
  readonly start: number;
  readonly end: number;
  readonly exact: boolean;
}

export interface AnchorSpec {
  readonly quote: string;
  readonly prefixContext?: string | undefined;
  readonly suffixContext?: string | undefined;
}

export interface NormalizedTextIndex {
  readonly fullText: string;
  readonly normalized: string;
  readonly normalizedLower: string;
  readonly origStarts: readonly number[];
  readonly origEnds: readonly number[];
}

export function scoreContextSimilarity(
  text: string,
  matchStart: number,
  matchEnd: number,
  prefixContext: string,
  suffixContext: string,
): number {
  let score = 0;
  if (prefixContext) {
    const windowBefore = text.slice(Math.max(0, matchStart - prefixContext.length), matchStart);
    const minLen = Math.min(windowBefore.length, prefixContext.length);
    for (let k = 1; k <= minLen; k++) {
      if (windowBefore[windowBefore.length - k] === prefixContext[prefixContext.length - k]) {
        score += 2;
      } else {
        break;
      }
    }
  }
  if (suffixContext) {
    const windowAfter = text.slice(matchEnd, matchEnd + suffixContext.length);
    const minLen = Math.min(windowAfter.length, suffixContext.length);
    for (let k = 0; k < minLen; k++) {
      if (windowAfter[k] === suffixContext[k]) {
        score += 2;
      } else {
        break;
      }
    }
  }
  return score;
}

function buildNormalizedTextIndex(text: string): {
  readonly normalized: string;
  readonly origStarts: readonly number[];
  readonly origEnds: readonly number[];
} {
  let normalized = "";
  const origStarts: number[] = [];
  const origEnds: number[] = [];
  let inSpace = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i] ?? "";
    if (/\s/.test(ch)) {
      if (!inSpace && normalized.length > 0) {
        normalized += " ";
        origStarts.push(i);
        origEnds.push(i + 1);
        inSpace = true;
      } else if (inSpace && origEnds.length > 0) {
        origEnds[origEnds.length - 1] = i + 1;
      }
    } else {
      normalized += ch;
      origStarts.push(i);
      origEnds.push(i + 1);
      inSpace = false;
    }
  }

  return { normalized, origStarts, origEnds };
}

function findFuzzyRangeInNormalizedIndex(
  normalizedLower: string,
  origStarts: readonly number[],
  origEnds: readonly number[],
  candidateLower: string,
  prefixLower: string,
  suffixLower: string,
): AnchorMatchResult | null {
  const fuzzyMatches = findFuzzyMatchesInNormalized(normalizedLower, candidateLower);
  if (fuzzyMatches.length === 0) return null;

  let bestNormStart = fuzzyMatches.at(0) ?? 0;
  let bestScore = -1;
  for (const normStart of fuzzyMatches) {
    const score = scoreContextSimilarity(
      normalizedLower,
      normStart,
      normStart + candidateLower.length,
      prefixLower,
      suffixLower,
    );
    if (score > bestScore) {
      bestScore = score;
      bestNormStart = normStart;
    }
  }
  const start = origStarts[bestNormStart] ?? 0;
  const endIdx = bestNormStart + candidateLower.length - 1;
  const end = origEnds[endIdx] ?? start + candidateLower.length;
  return { start, end, exact: false };
}

export function matchExactHighlightAnchor(
  text: string,
  quote: string,
  prefix: string,
  suffix: string,
): AnchorMatchResult | null {
  const exactMatches: number[] = [];
  let idx = text.indexOf(quote);
  while (idx !== -1) {
    exactMatches.push(idx);
    idx = text.indexOf(quote, idx + Math.max(1, quote.length));
  }

  if (exactMatches.length === 1) {
    const start = exactMatches.at(0) ?? 0;
    return { start, end: start + quote.length, exact: true };
  }
  if (exactMatches.length > 1) {
    let bestStart = exactMatches.at(0) ?? 0;
    let bestScore = -1;
    for (const start of exactMatches) {
      const score = scoreContextSimilarity(text, start, start + quote.length, prefix, suffix);
      if (score > bestScore) {
        bestScore = score;
        bestStart = start;
      }
    }
    return { start: bestStart, end: bestStart + quote.length, exact: true };
  }
  return null;
}

/**
 * Precomputes a reusable whitespace-normalized text index so multiple highlights
 * and thread bindings against the same document avoid rebuilding O(N) offset tables.
 */
export function createNormalizedTextIndex(fullText: string): NormalizedTextIndex {
  const { normalized, origStarts, origEnds } = buildNormalizedTextIndex(fullText);
  return {
    fullText,
    normalized,
    normalizedLower: normalized.toLowerCase(),
    origStarts,
    origEnds,
  };
}

export function findFuzzyMatchesInNormalized(
  normalizedLower: string,
  candidateLower: string,
): number[] {
  const matches: number[] = [];
  if (!candidateLower) return matches;
  let fIdx = normalizedLower.indexOf(candidateLower);
  while (fIdx !== -1) {
    matches.push(fIdx);
    fIdx = normalizedLower.indexOf(candidateLower, fIdx + Math.max(1, candidateLower.length));
  }
  return matches;
}

export function findDirectOrFuzzyAnchor(
  index: NormalizedTextIndex,
  quote: string,
  prefix: string,
  suffix: string,
): {
  readonly match: AnchorMatchResult | null;
  readonly quoteLower: string;
  readonly strippedQuoteLower: string;
  readonly normPrefixLower: string;
  readonly normSuffixLower: string;
} {
  const text = index.fullText;
  const exact = matchExactHighlightAnchor(text, quote, prefix, suffix);
  const { normalizedLower: normLower, origStarts, origEnds } = index;
  const quoteLower = quote.replace(/\s+/g, " ").toLowerCase();
  const normPrefixLower = prefix.replace(/\s+/g, " ").toLowerCase();
  const normSuffixLower = suffix.replace(/\s+/g, " ").toLowerCase();
  const strippedQuoteLower = stripInlineMarkdownFormatting(quote)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  if (exact) {
    return { match: exact, quoteLower, strippedQuoteLower, normPrefixLower, normSuffixLower };
  }

  const directFuzzy = findFuzzyRangeInNormalizedIndex(
    normLower,
    origStarts,
    origEnds,
    quoteLower,
    normPrefixLower,
    normSuffixLower,
  );
  if (directFuzzy) {
    return { match: directFuzzy, quoteLower, strippedQuoteLower, normPrefixLower, normSuffixLower };
  }

  const strippedPrefixLower = stripInlineMarkdownFormatting(prefix)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
  const strippedSuffixLower = stripInlineMarkdownFormatting(suffix)
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

  if (strippedQuoteLower && strippedQuoteLower !== quoteLower) {
    const strippedMatch = findFuzzyRangeInNormalizedIndex(
      normLower,
      origStarts,
      origEnds,
      strippedQuoteLower,
      strippedPrefixLower,
      strippedSuffixLower,
    );
    if (strippedMatch) {
      return { match: strippedMatch, quoteLower, strippedQuoteLower, normPrefixLower, normSuffixLower };
    }
  }

  const mdIdx = getOrCreateMarkdownStrippedIndex(index);
  if (mdIdx) {
    const mdMatch = findFuzzyRangeInNormalizedIndex(
      mdIdx.normalizedLower,
      mdIdx.origStarts,
      mdIdx.origEnds,
      strippedQuoteLower || quoteLower,
      strippedPrefixLower,
      strippedSuffixLower,
    );
    if (mdMatch) {
      return { match: mdMatch, quoteLower, strippedQuoteLower, normPrefixLower, normSuffixLower };
    }
  }

  return { match: null, quoteLower, strippedQuoteLower, normPrefixLower, normSuffixLower };
}
