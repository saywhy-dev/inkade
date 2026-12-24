import { CJK_CHAR_REGEX } from "./text.ts";

const CJK_RUN_REGEX = /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const LATIN_WORD_REGEX = /[a-zA-Z0-9_]+/g;
const CODE_IDENTIFIER_REGEX = /[\p{L}\p{N}]+(?:[._/-]+[\p{L}\p{N}]+)*/gu;
const EMOJI_CLUSTER_REGEX =
  /\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?(?:\u200D\p{Extended_Pictographic}(?:\uFE0F|\p{Emoji_Modifier})?)*/gu;

/**
 * Search indexing only needs a bounded prefix for Latin TF extraction; CJK tail scanning uses
 * run-level signature deduplication and head/tail windowing so multi-MiB documents stay fast
 * without dropping tail recall.
 */
export const FTS_TOKENIZER_VERSION = 2;
export const MAX_INDEXED_TEXT_CHARS = 200_000;
export const MAX_FTS_QUERY_INPUT_CHARS = 4_096;
export const MAX_FTS_TERM_CHARS = 128;
export const MAX_FTS_QUERY_CLAUSES = 32;
const MAX_FTS_QUERY_TERMS = 64;
export const MAX_FTS_QUERY_EXPR_CHARS = 512;
const MAX_SEGMENTER_RUN_CHARS = 2_048;
const MAX_SEGMENTER_CALLS_PER_DOC = 512;
const MAX_CJK_RUN_SCAN_CHARS = 8_192;
const MAX_CJK_RUN_WINDOW_CHARS = MAX_CJK_RUN_SCAN_CHARS / 2;
const MAX_FTS_INDEX_UNIQUE_TOKENS = 100_000;
const MAX_SNIPPET_TERMS = 8;
const MAX_SNIPPET_TERM_CHARS = 64;

/** Encodes a Unicode emoji cluster into a unicode61-indexable ASCII token (strips U+FE0F). */
export function encodeEmojiToken(cluster: string): string {
  const parts: string[] = [];
  for (const ch of cluster) {
    if (ch === "\uFE0F") continue;
    const cp = ch.codePointAt(0);
    if (cp !== undefined) parts.push(cp.toString(16));
  }
  return parts.length > 0 ? `emoji${parts.join("x")}` : "";
}

function computeRunSignature(run: string): string {
  if (run.length <= 128) return run;
  let h1 = 0x811c9dc5;
  let h2 = 5381;
  for (let i = 0; i < run.length; i += 1) {
    const code = run.charCodeAt(i);
    h1 ^= code;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2, 33) ^ code;
  }
  return `${run.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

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

function pushCjkWindowPairs(
  text: string,
  maxCount: number | undefined,
  push: (token: string) => void,
  currentCount: () => number,
): void {
  const len = text.length;
  // CJK_RUN_REGEX only matches BMP code units (0x0000..0xFFFF), so `(a * 65536) + b` is
  // collision-free and avoids allocating duplicate 1-/2-char strings per position on huge runs.
  const seenUnigrams = new Set<number>();
  const seenBigrams = new Set<number>();
  for (let i = 0; i < len; i += 1) {
    if (maxCount !== undefined && currentCount() >= maxCount) break;
    const a = text.charCodeAt(i);
    if (!seenUnigrams.has(a)) {
      seenUnigrams.add(a);
      push(text.slice(i, i + 1));
    }
    if (i + 1 < len && (maxCount === undefined || currentCount() < maxCount)) {
      const b = text.charCodeAt(i + 1);
      const biKey = a * 65536 + b;
      if (!seenBigrams.has(biKey)) {
        seenBigrams.add(biKey);
        push(text.slice(i, i + 2));
      }
    }
  }
}

function collectCjkWindowTokens(
  windowText: string,
  maxCandidates: number | undefined,
): string[] {
  const candidates: string[] = [];
  const localSeen = new Set<string>();
  pushCjkWindowPairs(
    windowText,
    maxCandidates,
    (token) => pushUnique(candidates, localSeen, token),
    () => candidates.length,
  );
  return candidates;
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

  const len = run.length;
  if (includeShortRun && len <= 6 && (maxTokens === undefined || tokens.length < maxTokens)) {
    pushUnique(tokens, seenTokens, run);
  }
  if (len <= MAX_CJK_RUN_SCAN_CHARS) {
    pushCjkWindowPairs(
      run,
      maxTokens,
      (token) => pushUnique(tokens, seenTokens, token),
      () => tokens.length,
    );
    return;
  }

  // Oversized single CJK run: collect head and tail candidates independently before interleaving
  // so tail recall is never starved by a saturated `maxTokens` budget.
  const remaining = maxTokens !== undefined ? Math.max(0, maxTokens - tokens.length) : undefined;
  if (remaining === 0) return;
  const headCandidates = collectCjkWindowTokens(
    run.slice(0, MAX_CJK_RUN_WINDOW_CHARS),
    remaining,
  );
  const tailCandidates = collectCjkWindowTokens(
    run.slice(len - MAX_CJK_RUN_WINDOW_CHARS),
    remaining,
  );
  const maxLen = Math.max(headCandidates.length, tailCandidates.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (maxTokens !== undefined && tokens.length >= maxTokens) break;
    const h = headCandidates[i];
    if (h) pushUnique(tokens, seenTokens, h);
    if (maxTokens !== undefined && tokens.length >= maxTokens) break;
    const t = tailCandidates[i];
    if (t) pushUnique(tokens, seenTokens, t);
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
    const sig = computeRunSignature(run);
    if (seenRuns.has(sig)) continue;
    seenRuns.add(sig);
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

  const emojiSeen = new Set<string>();
  EMOJI_CLUSTER_REGEX.lastIndex = 0;
  let emojiMatch: RegExpExecArray | null;
  while ((emojiMatch = EMOJI_CLUSTER_REGEX.exec(latinWindow)) !== null) {
    const cluster = emojiMatch[0];
    if (cluster) pushUnique(tokens, emojiSeen, cluster);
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
      EMOJI_CLUSTER_REGEX.lastIndex = 0;
      let emojiMatch: RegExpExecArray | null;
      while ((emojiMatch = EMOJI_CLUSTER_REGEX.exec(slice)) !== null) {
        if (tokens.length >= MAX_FTS_INDEX_UNIQUE_TOKENS) break;
        const encoded = encodeEmojiToken(emojiMatch[0]);
        if (encoded) push(encoded);
      }
    }

    if (!cjkMatch) break;

    const run = cjkMatch[0];
    const sig = computeRunSignature(run);
    if (!seenCjkRuns.has(sig)) {
      seenCjkRuns.add(sig);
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
  let end = MAX_FTS_QUERY_INPUT_CHARS;
  const lastCode = trimmed.charCodeAt(end - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    end -= 1;
  }
  const sliced = trimmed.slice(0, end);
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
  EMOJI_CLUSTER_REGEX.lastIndex = 0;
  let emojiMatch: RegExpExecArray | null;
  while ((emojiMatch = EMOJI_CLUSTER_REGEX.exec(bounded)) !== null) {
    const cluster = emojiMatch[0];
    if (cluster && cluster.length <= maxTermChars && !seen.has(cluster)) {
      seen.add(cluster);
      terms.push(cluster);
    }
  }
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

interface NonCjkSliceToken {
  readonly index: number;
  readonly kind: "id" | "emoji";
  readonly value: string;
}

function collectNonCjkSliceTokens(slice: string): NonCjkSliceToken[] {
  const nonCjkTokens: NonCjkSliceToken[] = [];
  CODE_IDENTIFIER_REGEX.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = CODE_IDENTIFIER_REGEX.exec(slice)) !== null) {
    const raw = match[0];
    if (!raw || CJK_CHAR_REGEX.test(raw)) continue;
    nonCjkTokens.push({ index: match.index, kind: "id", value: raw });
  }
  EMOJI_CLUSTER_REGEX.lastIndex = 0;
  while ((match = EMOJI_CLUSTER_REGEX.exec(slice)) !== null) {
    const raw = match[0];
    if (!raw) continue;
    nonCjkTokens.push({ index: match.index, kind: "emoji", value: raw });
  }
  if (nonCjkTokens.length > 1) {
    nonCjkTokens.sort((a, b) => a.index - b.index);
  }
  return nonCjkTokens;
}

function appendCjkRunClauses(
  rawRun: string,
  pushClause: (clause: string) => boolean,
  addTerm: (term: string) => void,
): boolean {
  const run = rawRun.slice(0, MAX_FTS_TERM_CHARS);
  const chars = Array.from(run);
  if (chars.length === 1) {
    const ch = chars[0];
    if (!ch) return true;
    const q = quoteFtsToken(ch, false);
    if (q && !pushClause(q)) return false;
    addTerm(ch);
    return true;
  }
  for (let i = 0; i < chars.length - 1; i += 1) {
    const a = chars[i];
    const b = chars[i + 1];
    if (!a || !b) continue;
    const bigram = `${a}${b}`;
    const q = quoteFtsToken(bigram, false);
    if (q && !pushClause(q)) return false;
    addTerm(bigram);
  }
  return true;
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

  const finalize = (): FtsQueryPlan | null =>
    clauses.length > 0 ? { matchExpr: clauses.join(clauseJoiner), terms } : null;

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
      const nonCjkTokens = collectNonCjkSliceTokens(slice);
      for (const token of nonCjkTokens) {
        if (token.kind === "emoji") {
          const encoded = encodeEmojiToken(token.value);
          const q = encoded ? quoteFtsToken(encoded, false) : "";
          if (q && !pushClause(q)) return finalize();
          addTerm(token.value);
        } else if (!pushIdentifierClause(token.value)) {
          return finalize();
        }
      }
      if (nonCjkTokens.length === 0 && identifierMode === "parts" && slice.includes("_")) {
        if (!pushClause('"_"*')) return finalize();
        addTerm("_");
      }
    }

    if (!cjkMatch) break;
    if (!appendCjkRunClauses(cjkMatch[0], pushClause, addTerm)) return finalize();
    cursor = cjkMatch.index + cjkMatch[0].length;
  }

  return finalize();
}

/**
 * Converts a raw user search query into a bounded, safe FTS5 MATCH expression supporting
 * 1/2/3+ char CJK substrings (via unigram/bigram intersection), split code identifiers,
 * and Latin prefix matching.
 */
export function buildFtsMatchQuery(rawQuery: string): string | null {
  return buildFtsQueryPlan(rawQuery, { identifierMode: "parts", clauseJoiner: " " })?.matchExpr ?? null;
}
