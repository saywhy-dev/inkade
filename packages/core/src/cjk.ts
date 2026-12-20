import { CJK_CHAR_REGEX } from "./text.ts";

const CJK_RUN_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_WORD_REGEX = /[a-zA-Z0-9_]+/g;

/**
 * Search indexing only needs a bounded prefix for Latin TF extraction; CJK tail scanning uses
 * run-level deduplication so multi-MiB documents stay millisecond-fast without dropping tail recall.
 */
export const MAX_INDEXED_TEXT_CHARS = 200_000;
export const MAX_FTS_QUERY_INPUT_CHARS = 4_096;
export const MAX_FTS_TERM_CHARS = 128;
export const MAX_FTS_QUERY_CLAUSES = 32;
export const MAX_FTS_QUERY_EXPR_CHARS = 512;
const MAX_SEGMENTER_RUN_CHARS = 2_048;
const MAX_SEGMENTER_CALLS_PER_DOC = 512;
const MAX_FTS_INDEX_UNIQUE_TOKENS = 100_000;
const MAX_SNIPPET_TERMS = 8;
const MAX_SNIPPET_TERM_CHARS = 64;

const zhWordSegmenter =
  typeof Intl !== "undefined" && "Segmenter" in Intl
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;

function pushUnique(target: string[], seen: Set<string>, token: string): void {
  if (!token || seen.has(token)) return;
  seen.add(token);
  target.push(token);
}

function appendCjkTokens(
  text: string,
  tokens: string[],
  seenTokens: Set<string>,
  maxTokens?: number,
): void {
  const seenRuns = new Set<string>();
  let segmenterCalls = 0;
  CJK_RUN_REGEX.lastIndex = 0;
  let cjkMatch: RegExpExecArray | null;
  while ((cjkMatch = CJK_RUN_REGEX.exec(text)) !== null) {
    if (maxTokens !== undefined && tokens.length >= maxTokens) break;
    const run = cjkMatch[0];
    if (seenRuns.has(run)) continue;
    seenRuns.add(run);

    if (
      zhWordSegmenter &&
      run.length <= MAX_SEGMENTER_RUN_CHARS &&
      segmenterCalls < MAX_SEGMENTER_CALLS_PER_DOC
    ) {
      segmenterCalls += 1;
      for (const seg of zhWordSegmenter.segment(run)) {
        if (maxTokens !== undefined && tokens.length >= maxTokens) break;
        if (seg.isWordLike && seg.segment.trim().length > 0) {
          pushUnique(tokens, seenTokens, seg.segment);
        }
      }
    }

    const chars = Array.from(run);
    for (let i = 0; i < chars.length; i += 1) {
      if (maxTokens !== undefined && tokens.length >= maxTokens) break;
      const ch = chars[i];
      if (ch) pushUnique(tokens, seenTokens, ch);
      if (i + 1 < chars.length) {
        const nextCh = chars[i + 1];
        if (ch && nextCh) pushUnique(tokens, seenTokens, `${ch}${nextCh}`);
      }
    }
  }
}

function splitMixedSubRuns(chunk: string): Array<{ text: string; isCjk: boolean }> {
  let current = "";
  let currentIsCjk: boolean | null = null;
  const subRuns: Array<{ text: string; isCjk: boolean }> = [];
  for (const ch of Array.from(chunk)) {
    const isCjk = CJK_CHAR_REGEX.test(ch);
    if (currentIsCjk === null || currentIsCjk === isCjk) {
      current += ch;
      currentIsCjk = isCjk;
    } else {
      subRuns.push({ text: current, isCjk: currentIsCjk });
      current = ch;
      currentIsCjk = isCjk;
    }
  }
  if (current.length > 0 && currentIsCjk !== null) {
    subRuns.push({ text: current, isCjk: currentIsCjk });
  }
  return subRuns;
}

/**
 * Tokenizes mixed CJK and Latin text for FTS5/TF indexing using `Intl.Segmenter("zh-CN")`
 * plus globally deduplicated CJK unigrams/bigrams across the full text (keeping tail CJK recall
 * on multi-MiB documents) alongside bounded-prefix Latin words.
 */
export function tokenizeForSearch(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";

  const tokens: string[] = [];
  const latinWindow = trimmed.slice(0, MAX_INDEXED_TEXT_CHARS);

  // 1. Extract Latin/alphanumeric words lowercased (preserves TF counts for local embeddings).
  LATIN_WORD_REGEX.lastIndex = 0;
  let latinMatch: RegExpExecArray | null;
  while ((latinMatch = LATIN_WORD_REGEX.exec(latinWindow)) !== null) {
    const word = latinMatch[0].toLowerCase();
    if (word) tokens.push(word);
  }

  // 2. Scan CJK runs across the full text with run-level deduplication so tail CJK stays searchable.
  appendCjkTokens(trimmed, tokens, new Set<string>());
  return tokens.join(" ");
}

/**
 * Globally deduplicated tokenizer for inverted indexes (`search_fts.tokens` and Orama).
 * Skips oversized Latin tokens (> `MAX_FTS_TERM_CHARS`) because raw FTS5 `body` already indexes
 * full verbatim Latin tokens without duplicating multi-MiB words into `tokens`.
 */
export function tokenizeForFtsIndex(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";

  const tokens: string[] = [];
  const seen = new Set<string>();

  LATIN_WORD_REGEX.lastIndex = 0;
  let latinMatch: RegExpExecArray | null;
  while ((latinMatch = LATIN_WORD_REGEX.exec(trimmed)) !== null) {
    if (tokens.length >= MAX_FTS_INDEX_UNIQUE_TOKENS) break;
    const raw = latinMatch[0];
    if (!raw || raw.length > MAX_FTS_TERM_CHARS) continue;
    pushUnique(tokens, seen, raw.toLowerCase());
  }

  appendCjkTokens(trimmed, tokens, seen, MAX_FTS_INDEX_UNIQUE_TOKENS);
  return tokens.join(" ");
}

function boundQueryInput(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  if (trimmed.length <= MAX_FTS_QUERY_INPUT_CHARS) return trimmed;
  const sliced = trimmed.slice(0, MAX_FTS_QUERY_INPUT_CHARS);
  const lastBreak = sliced.search(/[^\p{L}\p{N}_](?=[\p{L}\p{N}_]*$)/u);
  return lastBreak > 0 ? sliced.slice(0, lastBreak).trimEnd() : sliced;
}

/**
 * Extracts bounded, deduplicated literal search terms (longest-first for anchor locating and
 * `<mark>` highlighting) without allocating unbounded regexes on oversized queries.
 */
export function extractFtsSearchTerms(
  rawQuery: string,
  maxTerms = MAX_SNIPPET_TERMS,
  maxTermChars = MAX_SNIPPET_TERM_CHARS,
): string[] {
  const bounded = boundQueryInput(rawQuery);
  if (!bounded) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  const rawChunks = bounded
    .split(/[^\p{L}\p{N}_]+/u)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);
  for (const chunk of rawChunks) {
    for (const sub of splitMixedSubRuns(chunk)) {
      const normalized = sub.text.slice(0, maxTermChars).toLowerCase();
      if (normalized && !seen.has(normalized)) {
        seen.add(normalized);
        terms.push(normalized);
      }
      if (sub.isCjk) {
        const chars = Array.from(sub.text.slice(0, maxTermChars));
        for (let i = 0; i < chars.length - 1; i += 1) {
          const bigram = `${chars[i] ?? ""}${chars[i + 1] ?? ""}`.toLowerCase();
          if (bigram && !seen.has(bigram)) {
            seen.add(bigram);
            terms.push(bigram);
          }
        }
      }
    }
  }
  return terms.sort((a, b) => b.length - a.length).slice(0, Math.max(1, maxTerms));
}

/**
 * Converts a raw user search query into a bounded, safe FTS5 MATCH expression supporting
 * 1/2/3+ char CJK substrings (via unigram/bigram intersection) and Latin prefix matching.
 */
export function buildFtsMatchQuery(rawQuery: string): string | null {
  const bounded = boundQueryInput(rawQuery);
  if (!bounded) return null;

  const rawChunks = bounded
    .split(/[^\p{L}\p{N}_]+/u)
    .map((chunk) => chunk.trim())
    .filter((chunk) => chunk.length > 0);

  if (rawChunks.length === 0) return null;

  const clauses: string[] = [];
  const seen = new Set<string>();
  let totalLength = 0;

  const pushClause = (clause: string): boolean => {
    if (seen.has(clause)) return true;
    if (clauses.length >= MAX_FTS_QUERY_CLAUSES) return false;
    const nextLength = clauses.length === 0 ? clause.length : totalLength + 1 + clause.length;
    if (nextLength > MAX_FTS_QUERY_EXPR_CHARS) return false;
    seen.add(clause);
    clauses.push(clause);
    totalLength = nextLength;
    return true;
  };

  for (const chunk of rawChunks) {
    if (clauses.length >= MAX_FTS_QUERY_CLAUSES) break;
    for (const sub of splitMixedSubRuns(chunk)) {
      if (!sub.isCjk) {
        const term = sub.text.slice(0, MAX_FTS_TERM_CHARS).toLowerCase();
        if (!term) continue;
        if (!pushClause(`"${term}"*`)) return clauses.join(" ");
        continue;
      }

      const chars = Array.from(sub.text.slice(0, MAX_FTS_TERM_CHARS));
      if (chars.length === 1) {
        if (!pushClause(`"${chars[0]}"`)) return clauses.join(" ");
      } else {
        for (let i = 0; i < chars.length - 1; i += 1) {
          const bigram = `${chars[i] ?? ""}${chars[i + 1] ?? ""}`;
          if (!pushClause(`"${bigram}"`)) return clauses.join(" ");
        }
      }
    }
  }

  return clauses.length > 0 ? clauses.join(" ") : null;
}
