import { CJK_CHAR_REGEX } from "@inkade/core/worker-safe";

const CJK_RUN_REGEX =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const CODE_IDENTIFIER_REGEX = /[\p{L}\p{N}]+(?:[._/-]+[\p{L}\p{N}]+)*/gu;

const MAX_SQLITE_FTS_QUERY_INPUT_CHARS = 4_096;
const MAX_SQLITE_FTS_TERM_CHARS = 128;
const MAX_SQLITE_FTS_MAX_CLAUSES = 32;
const MAX_SQLITE_FTS_MAX_TERMS = 64;
const MAX_SQLITE_FTS_MATCH_EXPR_CHARS = 512;
const MAX_SQLITE_FTS_SEGMENTER_RUN_CHARS = 2_048;
const MAX_SQLITE_FTS_SEGMENTER_CALLS = 512;
const MAX_SQLITE_FTS_INDEX_TOKENS = 100_000;

const zhSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("zh-CN", { granularity: "word" })
    : null;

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

/**
 * Produces space-separated FTS5 indexable text combining natural words, camelCase/snake_case/kebab
 * identifier splits, and deduplicated CJK segmented words + overlapping 2-grams + unigrams across
 * the full text so SQLite FTS5 `unicode61` natively recalls tail CJK substrings and code identifiers
 * without multiplying multi-MiB no-space tokens.
 */
export function augmentTextForSqliteFts(text: string): string {
  if (!text || text.trim().length === 0) {
    return "";
  }

  const seen = new Set<string>();
  const seenCjkRuns = new Set<string>();
  const tokens: string[] = [];
  let segmenterCalls = 0;
  const push = (token: string): void => {
    if (tokens.length >= MAX_SQLITE_FTS_INDEX_TOKENS) return;
    if (token.length > 0 && !seen.has(token)) {
      seen.add(token);
      tokens.push(token);
    }
  };

  let cursor = 0;
  while (cursor < text.length && tokens.length < MAX_SQLITE_FTS_INDEX_TOKENS) {
    CJK_RUN_REGEX.lastIndex = cursor;
    const cjkMatch = CJK_RUN_REGEX.exec(text);
    const nonCjkEnd = cjkMatch ? cjkMatch.index : text.length;

    if (nonCjkEnd > cursor) {
      const slice = text.slice(cursor, nonCjkEnd);
      CODE_IDENTIFIER_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CODE_IDENTIFIER_REGEX.exec(slice)) !== null) {
        if (tokens.length >= MAX_SQLITE_FTS_INDEX_TOKENS) break;
        const raw = match[0];
        if (!raw || CJK_CHAR_REGEX.test(raw)) continue;
        // Keep giant no-space tokens verbatim once instead of tripling them via split/collapsed copies.
        if (raw.length > MAX_SQLITE_FTS_TERM_CHARS) {
          push(raw.toLowerCase());
          continue;
        }
        const { full, parts } = splitCodeIdentifier(raw);
        for (const part of parts) {
          push(part);
        }
        // Also emit separator-stripped collapsed identifier so `unicode61` preserves exact lookup
        const collapsed = full.replace(/[._/-]+/g, "");
        if (collapsed.length > 0) {
          push(collapsed);
        }
        push(full);
      }
    }

    if (!cjkMatch) break;

    const run = cjkMatch[0];
    if (!seenCjkRuns.has(run)) {
      seenCjkRuns.add(run);
      const chars = Array.from(run);
      if (
        zhSegmenter &&
        run.length <= MAX_SQLITE_FTS_SEGMENTER_RUN_CHARS &&
        segmenterCalls < MAX_SQLITE_FTS_SEGMENTER_CALLS
      ) {
        segmenterCalls += 1;
        for (const seg of zhSegmenter.segment(run)) {
          if (seg.isWordLike && seg.segment.trim().length > 0) {
            push(seg.segment.trim());
          }
        }
      }
      if (chars.length <= 6) {
        push(run);
      }
      for (let i = 0; i < chars.length; i += 1) {
        const ch = chars[i];
        if (ch) {
          push(ch);
        }
        if (i + 1 < chars.length) {
          const next = chars[i + 1];
          if (ch && next) {
            push(`${ch}${next}`);
          }
        }
      }
    }

    cursor = cjkMatch.index + run.length;
  }

  return tokens.join(" ");
}

export interface SqliteFtsQueryPlan {
  readonly matchExpr: string;
  readonly terms: readonly string[];
}

/**
 * Converts any raw user search query (including punctuation, quotes, and FTS5 operators)
 * into a bounded, deduplicated, balanced SQLite FTS5 `MATCH` expression supporting CJK
 * substrings, camelCase, and prefix matching.
 */
function boundLocalQueryInput(rawQuery: string): string {
  const trimmed = rawQuery.trim();
  if (trimmed.length <= MAX_SQLITE_FTS_QUERY_INPUT_CHARS) return trimmed;
  const sliced = trimmed.slice(0, MAX_SQLITE_FTS_QUERY_INPUT_CHARS);
  const lastBreak = sliced.search(/[^\p{L}\p{N}_](?=[\p{L}\p{N}_]*$)/u);
  return lastBreak > 0 ? sliced.slice(0, lastBreak).trimEnd() : sliced;
}

export function buildSqliteFtsQueryPlan(rawQuery: string): SqliteFtsQueryPlan | null {
  const trimmed = boundLocalQueryInput(rawQuery);
  if (trimmed.length === 0) return null;

  const clauses: string[] = [];
  const seenClauses = new Set<string>();
  const terms: string[] = [];
  const seenTerms = new Set<string>();
  let totalExprLen = 0;

  const addTerm = (term: string): void => {
    if (terms.length >= MAX_SQLITE_FTS_MAX_TERMS) return;
    if (term.length > 0 && !seenTerms.has(term)) {
      seenTerms.add(term);
      terms.push(term);
    }
  };

  const pushClause = (clause: string): boolean => {
    if (!clause || seenClauses.has(clause)) return true;
    if (clauses.length >= MAX_SQLITE_FTS_MAX_CLAUSES) return false;
    const nextLen = clauses.length === 0 ? clause.length : totalExprLen + 5 + clause.length;
    if (nextLen > MAX_SQLITE_FTS_MATCH_EXPR_CHARS) return false;
    seenClauses.add(clause);
    clauses.push(clause);
    totalExprLen = nextLen;
    return true;
  };

  const pushIdentifierClause = (raw: string): boolean => {
    const boundedRaw = raw.slice(0, MAX_SQLITE_FTS_TERM_CHARS);
    const { full, parts } = splitCodeIdentifier(boundedRaw);
    const collapsed = full.replace(/[._/-]+/g, "");
    const collapsedClause = quoteFtsToken(collapsed, true);
    const partClauses = parts
      .map((p) => quoteFtsToken(p, true))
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
      // Fall back to the compact collapsed prefix clause only if it fits cleanly without broken parens.
      if (collapsedClause.length > 0 && pushClause(collapsedClause)) {
        addTerm(collapsed);
      }
      return false;
    }
    addTerm(collapsedClause.length > 0 ? full : (parts[0] ?? ""));
    for (const part of parts) {
      addTerm(part);
    }
    return true;
  };

  let cursor = 0;
  while (cursor < trimmed.length && clauses.length < MAX_SQLITE_FTS_MAX_CLAUSES) {
    CJK_RUN_REGEX.lastIndex = cursor;
    const cjkMatch = CJK_RUN_REGEX.exec(trimmed);
    const nonCjkEnd = cjkMatch ? cjkMatch.index : trimmed.length;

    if (nonCjkEnd > cursor) {
      const slice = trimmed.slice(cursor, nonCjkEnd);
      CODE_IDENTIFIER_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CODE_IDENTIFIER_REGEX.exec(slice)) !== null) {
        const raw = match[0];
        if (!raw || CJK_CHAR_REGEX.test(raw)) continue;
        if (!pushIdentifierClause(raw)) {
          return clauses.length > 0 ? { matchExpr: clauses.join(" AND "), terms } : null;
        }
      }
    }

    if (!cjkMatch) break;

    const run = cjkMatch[0].slice(0, MAX_SQLITE_FTS_TERM_CHARS);
    const chars = Array.from(run);
    if (chars.length === 1) {
      const ch = chars[0];
      if (ch) {
        const q = quoteFtsToken(ch, false);
        if (q && !pushClause(q)) {
          return clauses.length > 0 ? { matchExpr: clauses.join(" AND "), terms } : null;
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
          return clauses.length > 0 ? { matchExpr: clauses.join(" AND "), terms } : null;
        }
        addTerm(bigram);
      }
    }

    cursor = cjkMatch.index + cjkMatch[0].length;
  }

  if (clauses.length === 0) {
    return null;
  }

  return {
    matchExpr: clauses.join(" AND "),
    terms,
  };
}
