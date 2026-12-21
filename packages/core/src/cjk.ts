import { CJK_CHAR_REGEX } from "./text.ts";

const CJK_RUN_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_WORD_REGEX = /[a-zA-Z0-9_]+/g;
const CODE_IDENTIFIER_REGEX = /[\p{L}\p{N}]+(?:[._/-]+[\p{L}\p{N}]+)*/gu;

/**
 * Search indexing only needs a bounded prefix for Latin TF extraction; CJK tail scanning uses
 * run-level deduplication so multi-MiB documents stay millisecond-fast without dropping tail recall.
 */
export const MAX_INDEXED_TEXT_CHARS = 200_000;
export const MAX_FTS_QUERY_INPUT_CHARS = 4_096;
export const MAX_FTS_TERM_CHARS = 128;
export const MAX_FTS_QUERY_CLAUSES = 32;
const MAX_FTS_QUERY_TERMS = 64;
export const MAX_FTS_QUERY_EXPR_CHARS = 512;
const MAX_SEGMENTER_RUN_CHARS = 2_048;
const MAX_SEGMENTER_CALLS_PER_DOC = 512;
const MAX_FTS_INDEX_UNIQUE_TOKENS = 100_000;
const MAX_SNIPPET_TERMS = 8;
const MAX_SNIPPET_TERM_CHARS = 64;

const zhWordSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;

function pushUnique(target: string[], seen: Set<string>, token: string): void {
  if (!token || seen.has(token)) return;
  seen.add(token);
  target.push(token);
}

function splitLatinAtom(atom: string): string[] {
  const expanded = atom
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-zA-Z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([a-zA-Z])/g, "$1 $2");

  const out: string[] = [];
  for (const part of expanded.split(" ")) {
    const lower = part.toLowerCase();
    if (lower.length > 0) {
      out.push(lower);
    }
  }
  return out;
}

function splitCodeIdentifier(identifier: string): {
  readonly full: string;
  readonly parts: readonly string[];
} {
  const full = identifier.toLowerCase();
  const seen = new Set<string>();
  const parts: string[] = [];
  const pushPart = (value: string): void => {
    if (value.length > 0 && !seen.has(value)) {
      seen.add(value);
      parts.push(value);
    }
  };

  for (const seg of identifier.split(/[._/-]+/)) {
    if (seg.length === 0) continue;
    for (const sub of splitLatinAtom(seg)) {
      pushPart(sub);
    }
  }

  return { full, parts };
}

function quoteFtsToken(token: string, withPrefix: boolean): string {
  const safe = token.replace(/"/g, "");
  if (safe.length === 0) return "";
  return withPrefix ? `"${safe}"*` : `"${safe}"`;
}

function shouldPrefixPart(parts: readonly string[], idx: number): boolean {
  if (parts.length === 1) return true;
  const part = parts[idx];
  return idx === parts.length - 1 && part !== undefined && part.length >= 2;
}

function appendSingleCjkRun(
  run: string,
  tokens: string[],
  seenTokens: Set<string>,
  state: { segmenterCalls: number },
  options: { readonly maxTokens?: number | undefined; readonly includeShortRun?: boolean | undefined },
): void {
  const { maxTokens, includeShortRun = false } = options;
  if (
    zhWordSegmenter &&
    run.length <= MAX_SEGMENTER_RUN_CHARS &&
    state.segmenterCalls < MAX_SEGMENTER_CALLS_PER_DOC
  ) {
    state.segmenterCalls += 1;
    for (const seg of zhWordSegmenter.segment(run)) {
      if (maxTokens !== undefined && tokens.length >= maxTokens) break;
      const word = seg.segment.trim();
      if (seg.isWordLike && word.length > 0) {
        pushUnique(tokens, seenTokens, word);
      }
    }
  }

  const chars = Array.from(run);
  if (includeShortRun && chars.length <= 6 && (maxTokens === undefined || tokens.length < maxTokens)) {
    pushUnique(tokens, seenTokens, run);
  }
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

function appendCjkTokens(
  text: string,
  tokens: string[],
  seenTokens: Set<string>,
  maxTokens?: number,
): void {
  const seenRuns = new Set<string>();
  const state = { segmenterCalls: 0 };
  CJK_RUN_REGEX.lastIndex = 0;
  let cjkMatch: RegExpExecArray | null;
  while ((cjkMatch = CJK_RUN_REGEX.exec(text)) !== null) {
    if (maxTokens !== undefined && tokens.length >= maxTokens) break;
    const run = cjkMatch[0];
    if (seenRuns.has(run)) continue;
    seenRuns.add(run);
    appendSingleCjkRun(run, tokens, seenTokens, state, { maxTokens });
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
 * Tokenizes mixed CJK and Latin text for TF indexing using `Intl.Segmenter("zh-CN")`
 * plus globally deduplicated CJK unigrams/bigrams across the full text (keeping tail CJK recall
 * on multi-MiB documents) alongside bounded-prefix Latin words.
 */
export function tokenizeForSearch(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";

  const tokens: string[] = [];
  const latinWindow = trimmed.slice(0, MAX_INDEXED_TEXT_CHARS);

  LATIN_WORD_REGEX.lastIndex = 0;
  let latinMatch: RegExpExecArray | null;
  while ((latinMatch = LATIN_WORD_REGEX.exec(latinWindow)) !== null) {
    const word = latinMatch[0].toLowerCase();
    if (word) tokens.push(word);
  }

  appendCjkTokens(trimmed, tokens, new Set<string>());
  return tokens.join(" ");
}

export interface TokenizeForFtsIndexOptions {
  /**
   * Preserves oversized no-space tokens (> `MAX_FTS_TERM_CHARS`) verbatim once instead of
   * skipping them. Local SQLite FTS uses the tokenized output as `body`, whereas server FTS
   * already stores raw `body` separately.
   */
  readonly preserveOversizedTokens?: boolean | undefined;
  /** Emits short (<= 6 char) contiguous CJK runs as whole tokens for exact recall. */
  readonly includeShortCjkRuns?: boolean | undefined;
}

/**
 * Canonical globally deduplicated FTS5 tokenizer shared by server `search_fts.tokens` / Orama
 * and local SQLite replica `local_replica_fts`. Splits camelCase, snake_case, and kebab
 * identifiers into component parts plus collapsed and full forms, alongside bounded CJK tokens.
 */
export function tokenizeForFtsIndex(
  text: string,
  options?: TokenizeForFtsIndexOptions,
): string {
  if (!text || text.trim().length === 0) return "";

  const preserveOversized = options?.preserveOversizedTokens === true;
  const includeShortRun = options?.includeShortCjkRuns === true;
  const tokens: string[] = [];
  const seen = new Set<string>();
  const seenCjkRuns = new Set<string>();
  const state = { segmenterCalls: 0 };

  const push = (token: string): void => {
    if (tokens.length >= MAX_FTS_INDEX_UNIQUE_TOKENS) return;
    pushUnique(tokens, seen, token);
  };

  let cursor = 0;
  while (cursor < text.length && tokens.length < MAX_FTS_INDEX_UNIQUE_TOKENS) {
    CJK_RUN_REGEX.lastIndex = cursor;
    const cjkMatch = CJK_RUN_REGEX.exec(text);
    const nonCjkEnd = cjkMatch ? cjkMatch.index : text.length;

    if (nonCjkEnd > cursor) {
      const slice = text.slice(cursor, nonCjkEnd);
      CODE_IDENTIFIER_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CODE_IDENTIFIER_REGEX.exec(slice)) !== null) {
        if (tokens.length >= MAX_FTS_INDEX_UNIQUE_TOKENS) break;
        const raw = match[0];
        if (!raw || CJK_CHAR_REGEX.test(raw)) continue;
        if (raw.length > MAX_FTS_TERM_CHARS) {
          if (preserveOversized) push(raw.toLowerCase());
          continue;
        }
        const { full, parts } = splitCodeIdentifier(raw);
        for (const part of parts) push(part);
        const collapsed = full.replace(/[._/-]+/g, "");
        if (collapsed.length > 0) push(collapsed);
        push(full);
      }
    }

    if (!cjkMatch) break;

    const run = cjkMatch[0];
    if (!seenCjkRuns.has(run)) {
      seenCjkRuns.add(run);
      appendSingleCjkRun(run, tokens, seen, state, {
        maxTokens: MAX_FTS_INDEX_UNIQUE_TOKENS,
        includeShortRun,
      });
    }
    cursor = cjkMatch.index + run.length;
  }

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

export interface FtsQueryPlan {
  readonly matchExpr: string;
  readonly terms: readonly string[];
}

export interface BuildFtsQueryPlanOptions {
  /**
   * - `"parts"`: emits quoted prefix clauses for each split identifier part (space-joined AND).
   * - `"collapsed_or_parts"`: emits `(collapsed* OR (part1* AND part2*))` for compound identifiers.
   */
  readonly identifierMode?: "parts" | "collapsed_or_parts" | undefined;
  /** Separator between top-level clauses (`" "` implicit AND for server, `" AND "` for local). */
  readonly clauseJoiner?: " " | " AND " | undefined;
}

/**
 * Canonical bounded, deduplicated, balanced FTS5 query planner shared by server `search_fts`
 * and local SQLite `local_replica_fts`.
 */
export function buildFtsQueryPlan(
  rawQuery: string,
  options?: BuildFtsQueryPlanOptions,
): FtsQueryPlan | null {
  const trimmed = boundQueryInput(rawQuery);
  if (trimmed.length === 0) return null;

  const identifierMode = options?.identifierMode ?? "parts";
  const clauseJoiner = options?.clauseJoiner ?? " ";
  const clauses: string[] = [];
  const seenClauses = new Set<string>();
  const terms: string[] = [];
  const seenTerms = new Set<string>();
  let totalExprLen = 0;

  const addTerm = (term: string): void => {
    if (terms.length >= MAX_FTS_QUERY_TERMS) return;
    if (term.length > 0 && !seenTerms.has(term)) {
      seenTerms.add(term);
      terms.push(term);
    }
  };

  const pushClause = (clause: string): boolean => {
    if (!clause || seenClauses.has(clause)) return true;
    if (clauses.length >= MAX_FTS_QUERY_CLAUSES) return false;
    const nextLen =
      clauses.length === 0 ? clause.length : totalExprLen + clauseJoiner.length + clause.length;
    if (nextLen > MAX_FTS_QUERY_EXPR_CHARS) return false;
    seenClauses.add(clause);
    clauses.push(clause);
    totalExprLen = nextLen;
    return true;
  };

  const pushIdentifierClause = (raw: string): boolean => {
    const boundedRaw = raw.slice(0, MAX_FTS_TERM_CHARS);
    const { full, parts } = splitCodeIdentifier(boundedRaw);
    const collapsed = full.replace(/[._/-]+/g, "");
    if (identifierMode === "parts") {
      if (parts.length === 0) {
        if (collapsed.length > 0) {
          const q = quoteFtsToken(collapsed, true);
          if (q && !pushClause(q)) return false;
          addTerm(collapsed);
        }
        return true;
      }
      for (const [idx, part] of parts.entries()) {
        const q = quoteFtsToken(part, shouldPrefixPart(parts, idx));
        if (q && !pushClause(q)) return false;
        addTerm(part);
      }
      return true;
    }

    const collapsedClause = quoteFtsToken(collapsed, collapsed.length >= 2 || parts.length === 1);
    const partClauses = parts
      .map((p, idx) => quoteFtsToken(p, shouldPrefixPart(parts, idx)))
      .filter((c) => c.length > 0);
    if (partClauses.length === 0) {
      if (collapsedClause.length > 0 && !pushClause(collapsedClause)) return false;
      addTerm(collapsed);
      return true;
    }
    if (partClauses.length === 1) {
      const single = partClauses[0];
      if (single && !pushClause(single)) return false;
      addTerm(parts[0] ?? collapsed);
      return true;
    }
    const subAnd = `(${partClauses.join(" AND ")})`;
    const candidate = collapsedClause.length > 0 ? `(${collapsedClause} OR ${subAnd})` : subAnd;
    if (!pushClause(candidate)) {
      if (collapsedClause.length > 0 && pushClause(collapsedClause)) {
        addTerm(collapsed);
      }
      return false;
    }
    addTerm(collapsedClause.length > 0 ? full : (parts[0] ?? ""));
    for (const part of parts) addTerm(part);
    return true;
  };

  let cursor = 0;
  while (cursor < trimmed.length && clauses.length < MAX_FTS_QUERY_CLAUSES) {
    CJK_RUN_REGEX.lastIndex = cursor;
    const cjkMatch = CJK_RUN_REGEX.exec(trimmed);
    const nonCjkEnd = cjkMatch ? cjkMatch.index : trimmed.length;

    if (nonCjkEnd > cursor) {
      const slice = trimmed.slice(cursor, nonCjkEnd);
      CODE_IDENTIFIER_REGEX.lastIndex = 0;
      let matchedAny = false;
      let match: RegExpExecArray | null;
      while ((match = CODE_IDENTIFIER_REGEX.exec(slice)) !== null) {
        const raw = match[0];
        if (!raw || CJK_CHAR_REGEX.test(raw)) continue;
        matchedAny = true;
        if (!pushIdentifierClause(raw)) {
          return clauses.length > 0 ? { matchExpr: clauses.join(clauseJoiner), terms } : null;
        }
      }
      if (!matchedAny && identifierMode === "parts" && slice.includes("_")) {
        if (!pushClause('"_"*')) {
          return clauses.length > 0 ? { matchExpr: clauses.join(clauseJoiner), terms } : null;
        }
        addTerm("_");
      }
    }

    if (!cjkMatch) break;

    const run = cjkMatch[0].slice(0, MAX_FTS_TERM_CHARS);
    const chars = Array.from(run);
    if (chars.length === 1) {
      const ch = chars[0];
      if (ch) {
        const q = quoteFtsToken(ch, false);
        if (q && !pushClause(q)) {
          return clauses.length > 0 ? { matchExpr: clauses.join(clauseJoiner), terms } : null;
        }
        addTerm(ch);
      }
    } else {
      for (let i = 0; i < chars.length - 1; i += 1) {
        const a = chars[i];
        const b = chars[i + 1];
        if (!a || !b) continue;
        const bigram = `${a}${b}`;
        const q = quoteFtsToken(bigram, false);
        if (q && !pushClause(q)) {
          return clauses.length > 0 ? { matchExpr: clauses.join(clauseJoiner), terms } : null;
        }
        addTerm(bigram);
      }
    }

    cursor = cjkMatch.index + cjkMatch[0].length;
  }

  return clauses.length > 0 ? { matchExpr: clauses.join(clauseJoiner), terms } : null;
}

/**
 * Converts a raw user search query into a bounded, safe FTS5 MATCH expression supporting
 * 1/2/3+ char CJK substrings (via unigram/bigram intersection), split code identifiers,
 * and Latin prefix matching.
 */
export function buildFtsMatchQuery(rawQuery: string): string | null {
  return buildFtsQueryPlan(rawQuery, { identifierMode: "parts", clauseJoiner: " " })?.matchExpr ?? null;
}
