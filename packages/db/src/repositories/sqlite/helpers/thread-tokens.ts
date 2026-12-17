import { and, eq, inArray } from "drizzle-orm";
import {
  parseJsonWithSchema,
  summarizeThreadTokenScope,
  tokenScopeSchema,
  type ThreadTokenScopeSummary,
} from "@inkade/core";
import { apiTokens } from "../../../schema/sqlite.ts";
import { chunkIdsForInArray, type SqliteRepoContext } from "./common.ts";

export type ThreadTokenScopeSummaryMap = ReadonlyMap<string, ThreadTokenScopeSummary>;

/**
 * Batch-reads only `(id, scope_json)` from `api_tokens` and projects each into a redacted
 * `ThreadTokenScopeSummary` so REST, MCP, and Sync Pull share one provenance loader without
 * exposing `tokenHash`, `tokenPrefix`, or raw `spaceIds`.
 */
export function loadThreadTokenScopeSummariesSync(
  db: SqliteRepoContext["db"],
  workspaceId: string,
  tokenIds: readonly (string | null | undefined)[],
): ThreadTokenScopeSummaryMap {
  const unique = [...new Set(tokenIds.filter((id): id is string => Boolean(id)))];
  if (unique.length === 0) return new Map();

  const summaries = new Map<string, ThreadTokenScopeSummary>();
  for (const chunk of chunkIdsForInArray(unique)) {
    const rows = db
      .select({ id: apiTokens.id, scopeJson: apiTokens.scopeJson })
      .from(apiTokens)
      .where(and(eq(apiTokens.workspaceId, workspaceId), inArray(apiTokens.id, chunk)))
      .all();
    for (const row of rows) {
      const scope = parseJsonWithSchema(row.scopeJson, tokenScopeSchema, null);
      if (scope) summaries.set(row.id, summarizeThreadTokenScope(scope));
    }
  }
  return summaries;
}
