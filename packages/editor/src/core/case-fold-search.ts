/**
 * Case-insensitive text search that keeps offsets valid in the *original* string.
 *
 * `String.prototype.toLowerCase()` is not length preserving (`"İ".toLowerCase() === "i̇"`, one code
 * unit becomes two, and `"ẞ"`/`"K"` fold per code point), so searching a lower-cased haystack with
 * `indexOf` and then applying those offsets to the original text silently matches the wrong
 * characters — Find highlighted `"bul "` instead of `"nbul"` in `"İstanbul ab"` and Replace All
 * corrupted the document (`"İstanXYZab"`).
 *
 * Folding per code point while recording the original index of every produced code unit lets us
 * translate a folded match range back to exact original ranges.
 */
export interface FoldedText {
  /** Case-folded search text. */
  readonly folded: string;
  /** `originStart[i]`: original index of the code point that produced folded code unit `i`. */
  readonly originStart: readonly number[];
  /** `originEnd[i]`: original index just past the code point that produced folded code unit `i`. */
  readonly originEnd: readonly number[];
}

export interface FoldedMatchRange {
  readonly start: number;
  readonly end: number;
}

function foldSearchText(text: string): FoldedText {
  const folded: string[] = [];
  const originStart: number[] = [];
  const originEnd: number[] = [];
  let originIndex = 0;
  for (const codePoint of text) {
    const lowered = codePoint.toLowerCase();
    for (let offset = 0; offset < lowered.length; offset += 1) {
      folded.push(lowered[offset] as string);
      originStart.push(originIndex);
      originEnd.push(originIndex + codePoint.length);
    }
    originIndex += codePoint.length;
  }
  return { folded: folded.join(""), originStart, originEnd };
}

/**
 * Finds every non-overlapping occurrence of `query` in `text`, returning ranges measured in
 * original code units (safe to slice / index ProseMirror positions with).
 */
export function findFoldedMatches(
  text: string,
  query: string,
  caseSensitive: boolean,
): FoldedMatchRange[] {
  if (!text || !query) return [];
  if (caseSensitive) {
    const matches: FoldedMatchRange[] = [];
    let start = 0;
    while (start <= text.length - query.length) {
      const index = text.indexOf(query, start);
      if (index === -1) break;
      matches.push({ start: index, end: index + query.length });
      start = index + Math.max(1, query.length);
    }
    return matches;
  }

  const foldedText = foldSearchText(text);
  const { folded: needle } = foldSearchText(query);
  if (!needle) return [];
  const matches: FoldedMatchRange[] = [];
  let searchFrom = 0;
  while (searchFrom <= foldedText.folded.length - needle.length) {
    const index = foldedText.folded.indexOf(needle, searchFrom);
    if (index === -1) break;
    const start = foldedText.originStart[index];
    const end = foldedText.originEnd[index + needle.length - 1];
    if (start !== undefined && end !== undefined) {
      matches.push({ start, end });
    }
    searchFrom = index + Math.max(1, needle.length);
  }
  return matches;
}
