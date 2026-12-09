import { and, asc, desc, eq, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { normalizeClipUrl, type DocumentId } from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import type { FindDocumentBySourceUrlOptions } from "../ports/document.port.ts";
import { buildDocumentListConditions } from "./document-helpers.ts";
import { escapeSqlLike } from "./scope-pushdown.ts";
import type { SqliteRepoContext } from "./helpers.ts";

/** Shared options -> scope-condition projection used by the source-URL lookup. */
function buildSourceUrlScopeConditions(
  workspaceId: string,
  options: FindDocumentBySourceUrlOptions | undefined,
) {
  return buildDocumentListConditions(workspaceId, {
    ...(options?.spaceIds !== undefined ? { spaceIds: options.spaceIds } : {}),
    ...(options?.kind !== undefined ? { kind: options.kind } : {}),
    ...(options?.allowedKinds !== undefined ? { allowedKinds: options.allowedKinds } : {}),
    ...(options?.tagAllowlist !== undefined ? { tagAllowlist: options.tagAllowlist } : {}),
    includeTrashed: options?.includeTrashed ?? false,
    includeSystem: options?.includeSystem ?? false,
  });
}

/**
 * Builds a `LIKE` pattern from the normalized URL's protocol/host/path so the SQL pre-filter
 * keeps the candidate set small without losing the exact `normalizeClipUrl` post-match.
 */
function buildNormalizedSourceUrlPattern(targetNormalized: string): string | null {
  let pattern: string | null = null;
  try {
    const parsed = new URL(targetNormalized);
    const proto = escapeSqlLike(parsed.protocol.toLowerCase());
    const host = escapeSqlLike(parsed.hostname.toLowerCase());
    const pathNoTrail = escapeSqlLike(parsed.pathname.replace(/\/+$/, ""));
    pattern = `${proto}//${host}%${pathNoTrail}%`;
  } catch {
    pattern = null;
  }
  return pattern;
}

/** Normalized lookup: SQL pre-filter on a `LIKE` pattern, exact match after normalization. */
function findNormalizedSourceUrlRowSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  trimmed: string,
  baseConditions: readonly SQL[],
  options: FindDocumentBySourceUrlOptions | undefined,
): typeof documents.$inferSelect | null {
  const conditions = [...baseConditions];
  if (!options?.matchNormalized) {
    const lowerTrimmed = trimmed.toLowerCase();
    return (
      ctx.db
        .select()
        .from(documents)
        .where(
          and(
            ...conditions,
            sql`lower(trim(${documents.sourceUrl})) = ${lowerTrimmed}`,
          ),
        )
        .orderBy(desc(documents.updatedAt), asc(documents.id))
        .limit(1)
        .get() ?? null
    );
  }

  const targetNormalized = normalizeClipUrl(trimmed);
  const likePattern = buildNormalizedSourceUrlPattern(targetNormalized);
  const matchCond = likePattern
    ? sql`(lower(trim(${documents.sourceUrl})) = ${trimmed.toLowerCase()} OR trim(${documents.sourceUrl}) LIKE ${likePattern} ESCAPE '\\')`
    : sql`lower(trim(${documents.sourceUrl})) = ${targetNormalized.toLowerCase()}`;

  const candidates = ctx.db
    .select()
    .from(documents)
    .where(and(...conditions, matchCond))
    .orderBy(desc(documents.updatedAt), asc(documents.id))
    .all();
  return (
    candidates.find(
      (candidate) =>
        candidate.sourceUrl !== null &&
        candidate.sourceUrl.trim().length > 0 &&
        normalizeClipUrl(candidate.sourceUrl) === targetNormalized,
    ) ?? null
  );
}

/** Resolves the source-URL lookup row (scope-gated, normalized-match aware). */
export function findDocumentBySourceUrlRowSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceUrl: string,
  options: FindDocumentBySourceUrlOptions | undefined,
): typeof documents.$inferSelect | null {
  const trimmed = sourceUrl.trim();
  if (!trimmed) return null;
  const baseConditions = buildSourceUrlScopeConditions(workspaceId, options);
  if (!baseConditions) return null;
  baseConditions.push(isNotNull(documents.sourceUrl));
  return findNormalizedSourceUrlRowSync(ctx, workspaceId, trimmed, baseConditions, options);
}

/** Loads the active daily outline id for a workspace + date. */
export function findActiveDailyDocumentIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  dailyDate: string,
): DocumentId | null {
  const row = ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        eq(documents.dailyDate, dailyDate),
        isNull(documents.trashedAt),
      ),
    )
    .get();
  return row ? (row.id as DocumentId) : null;
}
