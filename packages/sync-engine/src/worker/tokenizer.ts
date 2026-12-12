import { CJK_CHAR_REGEX } from "@inkade/core/worker-safe";

export interface SyncTokenizerOptions {
  readonly isTitleOrTag?: boolean | undefined;
  readonly disableIntlSegmenter?: boolean | undefined;
}

const CJK_RUN_REGEX =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;

// Matches Latin/alphanumeric identifier spans connected internally by `.`, `_`, `-`, or `/`
// without capturing leading or trailing sentence punctuation.
const CODE_IDENTIFIER_REGEX = /[\p{L}\p{N}]+(?:[._/-]+[\p{L}\p{N}]+)*/gu;

const zhSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;

export interface SplitIdentifierResult {
  readonly full: string;
  readonly parts: readonly string[];
}

function splitWordAtom(atom: string): string[] {
  const expanded = atom
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-zA-Z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([a-zA-Z])/g, "$1 $2");

  const result: string[] = [];
  for (const part of expanded.split(" ")) {
    const lower = part.toLowerCase();
    if (lower.length > 0) {
      result.push(lower);
    }
  }
  return result;
}

/**
 * Splits a Latin/code identifier (`useDocumentDraft`, `HTTPServerError`, `sync_changelog`,
 * `offline-sync`, `foo.bar/baz`, `Engine2026`) into normalized sub-tokens while also
 * returning the lowercased full original token.
 */
export function splitLatinCodeIdentifier(identifier: string): SplitIdentifierResult {
  const full = identifier.toLowerCase();
  const seenParts = new Set<string>();
  const parts: string[] = [];

  const pushPart = (value: string): void => {
    if (value.length > 0 && !seenParts.has(value)) {
      seenParts.add(value);
      parts.push(value);
    }
  };

  for (const segment of identifier.split(/[._/-]+/)) {
    if (segment.length === 0) continue;
    for (const sub of splitWordAtom(segment)) {
      pushPart(sub);
    }
  }

  return { full, parts };
}

function emitOverlappingBigrams(
  chars: readonly string[],
  push: (token: string) => void,
): void {
  for (let i = 0; i < chars.length - 1; i += 1) {
    const a = chars[i];
    const b = chars[i + 1];
    if (a && b) {
      push(`${a}${b}`);
    }
  }
}

function tokenizeCjkRunFallback(run: string, chars: readonly string[], push: (token: string) => void): void {
  if (chars.length === 1) {
    push(run);
    return;
  }
  if (chars.length <= 6) {
    push(run);
  }
  emitOverlappingBigrams(chars, push);
}

function tokenizeCjkRunWithSegmenter(
  run: string,
  chars: readonly string[],
  segmenter: Intl.Segmenter,
  isTitleOrTag: boolean,
  push: (token: string) => void,
): void {
  if (chars.length === 1) {
    push(run);
    return;
  }

  if (isTitleOrTag) {
    for (const segment of segmenter.segment(run)) {
      if (!segment.isWordLike) continue;
      const word = segment.segment.trim();
      if (word.length === 0) continue;
      if (Array.from(word).length >= 2) {
        push(word);
      }
    }
    if (chars.length <= 6) {
      push(run);
    }
    emitOverlappingBigrams(chars, push);
    return;
  }

  // Body mode: emit segmented words (>=2 chars), plus overlapping 2-grams for >=3 char words.
  // Consecutive 1-char segments (e.g. ICU splitting "离线" -> ["离", "线"]) are merged into
  // a multi-char token so compound CJK words remain recallable without indexing 1-char unigrams.
  let singleCharBuffer: string[] = [];

  const flushSingleCharBuffer = (): void => {
    if (singleCharBuffer.length >= 2) {
      const merged = singleCharBuffer.join("");
      push(merged);
      if (singleCharBuffer.length >= 3) {
        emitOverlappingBigrams(singleCharBuffer, push);
      }
    }
    singleCharBuffer = [];
  };

  for (const segment of segmenter.segment(run)) {
    if (!segment.isWordLike) continue;
    const word = segment.segment.trim();
    if (word.length === 0) continue;
    const wordChars = Array.from(word);
    if (wordChars.length === 1) {
      const ch = wordChars[0];
      if (ch) {
        singleCharBuffer.push(ch);
      }
      continue;
    }

    flushSingleCharBuffer();
    push(word);
    if (wordChars.length >= 3) {
      emitOverlappingBigrams(wordChars, push);
    }
  }

  flushSingleCharBuffer();
}

/**
 * Hybrid tokenizer for MiniSearch (must be supplied as MiniSearch's `tokenize` function):
 * 1. Splits camelCase/PascalCase/snake_case/kebab-case/dot/slash code identifiers while preserving
 *    the lowercased full token.
 * 2. Force-splits Latin/digit boundaries with CJK runs.
 * 3. Segments CJK runs with `Intl.Segmenter("zh-CN")` + overlapping 2-grams for >=3-char words
 *    (or full run 2-grams for titles/tags), avoiding single-char unigrams on multi-char body text.
 * 4. Falls back cleanly to CJK 2-gram sliding window when `Intl.Segmenter` is unavailable/disabled.
 */
export function tokenizeSyncText(text: string, options?: SyncTokenizerOptions): string[] {
  if (!text || text.trim().length === 0) {
    return [];
  }

  const isTitleOrTag = options?.isTitleOrTag === true;
  const activeSegmenter =
    options?.disableIntlSegmenter === true ? null : zhSegmenter;

  const seen = new Set<string>();
  const tokens: string[] = [];
  const push = (token: string): void => {
    if (token.length > 0 && !seen.has(token)) {
      seen.add(token);
      tokens.push(token);
    }
  };

  let cursor = 0;
  while (cursor < text.length) {
    CJK_RUN_REGEX.lastIndex = cursor;
    const cjkMatch = CJK_RUN_REGEX.exec(text);
    const nonCjkEnd = cjkMatch ? cjkMatch.index : text.length;

    if (nonCjkEnd > cursor) {
      const nonCjkSlice = text.slice(cursor, nonCjkEnd);
      CODE_IDENTIFIER_REGEX.lastIndex = 0;
      let codeMatch: RegExpExecArray | null;
      while ((codeMatch = CODE_IDENTIFIER_REGEX.exec(nonCjkSlice)) !== null) {
        const rawIdent = codeMatch[0];
        if (!rawIdent || CJK_CHAR_REGEX.test(rawIdent)) continue;
        const { full, parts } = splitLatinCodeIdentifier(rawIdent);
        for (const part of parts) {
          push(part);
        }
        push(full);
      }
    }

    if (!cjkMatch) {
      break;
    }

    const cjkRun = cjkMatch[0];
    const cjkChars = Array.from(cjkRun);
    if (activeSegmenter) {
      tokenizeCjkRunWithSegmenter(cjkRun, cjkChars, activeSegmenter, isTitleOrTag, push);
    } else {
      tokenizeCjkRunFallback(cjkRun, cjkChars, push);
    }

    cursor = cjkMatch.index + cjkRun.length;
  }

  return tokens;
}

export interface ParsedQueryChunk {
  readonly kind: "code" | "cjk";
  readonly full: string;
  readonly parts: readonly string[];
}

/**
 * Splits a raw search query into structured chunks for MiniSearch query tree construction
 * without altering the core tokenization rules.
 */
export function parseSearchQueryChunks(
  query: string,
  disableIntlSegmenter = false,
): ParsedQueryChunk[] {
  const trimmed = query.trim();
  if (trimmed.length === 0) return [];

  const chunks: ParsedQueryChunk[] = [];
  let cursor = 0;

  while (cursor < trimmed.length) {
    CJK_RUN_REGEX.lastIndex = cursor;
    const cjkMatch = CJK_RUN_REGEX.exec(trimmed);
    const nonCjkEnd = cjkMatch ? cjkMatch.index : trimmed.length;

    if (nonCjkEnd > cursor) {
      const nonCjkSlice = trimmed.slice(cursor, nonCjkEnd);
      CODE_IDENTIFIER_REGEX.lastIndex = 0;
      let codeMatch: RegExpExecArray | null;
      while ((codeMatch = CODE_IDENTIFIER_REGEX.exec(nonCjkSlice)) !== null) {
        const rawIdent = codeMatch[0];
        if (!rawIdent || CJK_CHAR_REGEX.test(rawIdent)) continue;
        const { full, parts } = splitLatinCodeIdentifier(rawIdent);
        chunks.push({ kind: "code", full, parts });
      }
    }

    if (!cjkMatch) {
      break;
    }

    const cjkRun = cjkMatch[0];
    const cjkTokens = tokenizeSyncText(cjkRun, {
      isTitleOrTag: false,
      disableIntlSegmenter,
    });
    if (cjkTokens.length > 0) {
      chunks.push({ kind: "cjk", full: cjkRun, parts: cjkTokens });
    }

    cursor = cjkMatch.index + cjkRun.length;
  }

  return chunks;
}
