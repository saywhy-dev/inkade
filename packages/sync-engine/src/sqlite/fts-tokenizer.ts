import {
  buildFtsQueryPlan,
  tokenizeForFtsIndex,
  type FtsQueryPlan,
} from "@inkade/core/worker-safe";

/**
 * Produces space-separated FTS5 indexable text combining natural words, camelCase/snake_case/kebab
 * identifier splits, and deduplicated CJK segmented words + overlapping 2-grams + unigrams across
 * the full text using the canonical `@inkade/core/worker-safe` tokenizer.
 */
export function augmentTextForSqliteFts(text: string): string {
  return tokenizeForFtsIndex(text, {
    preserveOversizedTokens: true,
    includeShortCjkRuns: true,
  });
}

export type SqliteFtsQueryPlan = FtsQueryPlan;

/**
 * Converts any raw user search query (including punctuation, quotes, and FTS5 operators)
 * into a bounded, deduplicated, balanced SQLite FTS5 `MATCH` expression via the canonical
 * `@inkade/core/worker-safe` query planner.
 */
export function buildSqliteFtsQueryPlan(rawQuery: string): SqliteFtsQueryPlan | null {
  return buildFtsQueryPlan(rawQuery, {
    identifierMode: "collapsed_or_parts",
    clauseJoiner: " AND ",
  });
}
