import { CJK_CHAR_REGEX } from "@inkade/core/worker-safe";

const CJK_RUN_REGEX =
  /[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]+/g;
const CODE_IDENTIFIER_REGEX = /[\p{L}\p{N}]+(?:[._/-]+[\p{L}\p{N}]+)*/gu;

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
 * identifier splits, and CJK segmented words + overlapping 2-grams + unigrams so SQLite FTS5
 * `unicode61` natively recalls CJK substrings and code identifiers.
 */
export function augmentTextForSqliteFts(text: string): string {
  if (!text || text.trim().length === 0) {
    return "";
  }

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
      const slice = text.slice(cursor, nonCjkEnd);
      CODE_IDENTIFIER_REGEX.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = CODE_IDENTIFIER_REGEX.exec(slice)) !== null) {
        const raw = match[0];
        if (!raw || CJK_CHAR_REGEX.test(raw)) continue;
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
    const chars = Array.from(run);
    if (zhSegmenter) {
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
 * into a safe SQLite FTS5 `MATCH` expression supporting CJK substrings, camelCase, and prefix matching.
 */
export function buildSqliteFtsQueryPlan(rawQuery: string): SqliteFtsQueryPlan | null {
  const trimmed = rawQuery.trim();
  if (trimmed.length === 0) return null;

  const clauses: string[] = [];
  const terms: string[] = [];
  const seenTerms = new Set<string>();
  const addTerm = (term: string): void => {
    if (term.length > 0 && !seenTerms.has(term)) {
      seenTerms.add(term);
      terms.push(term);
    }
  };

  let cursor = 0;
  while (cursor < trimmed.length) {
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
        const { full, parts } = splitCodeIdentifier(raw);
        const collapsed = full.replace(/[._/-]+/g, "");
        const collapsedClause = quoteFtsToken(collapsed, true);

        const partClauses = parts
          .map((p) => quoteFtsToken(p, true))
          .filter((c) => c.length > 0);

        if (partClauses.length === 0) {
          if (collapsedClause.length > 0) {
            clauses.push(collapsedClause);
            addTerm(collapsed);
          }
        } else if (partClauses.length === 1) {
          const single = partClauses[0];
          if (single) {
            clauses.push(single);
            addTerm(parts[0] ?? collapsed);
          }
        } else {
          const subAnd = `(${partClauses.join(" AND ")})`;
          if (collapsedClause.length > 0) {
            clauses.push(`(${collapsedClause} OR ${subAnd})`);
            addTerm(full);
          } else {
            clauses.push(subAnd);
          }
          for (const part of parts) {
            addTerm(part);
          }
        }
      }
    }

    if (!cjkMatch) break;

    const run = cjkMatch[0];
    const chars = Array.from(run);
    if (chars.length === 1) {
      const ch = chars[0];
      if (ch) {
        const q = quoteFtsToken(ch, false);
        if (q) {
          clauses.push(q);
          addTerm(ch);
        }
      }
    } else {
      for (let i = 0; i < chars.length - 1; i += 1) {
        const a = chars[i];
        const b = chars[i + 1];
        if (!a || !b) continue;
        const bigram = `${a}${b}`;
        const q = quoteFtsToken(bigram, false);
        if (q) {
          clauses.push(q);
          addTerm(bigram);
        }
      }
    }

    cursor = cjkMatch.index + run.length;
  }

  if (clauses.length === 0) {
    return null;
  }

  return {
    matchExpr: clauses.join(" AND "),
    terms,
  };
}
