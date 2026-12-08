import { eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import type { DocumentKind, DocumentVisibility } from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";

/**
 * Escapes `\`, `%`, and `_` in user search terms so SQLite `LIKE ... ESCAPE '\'`
 * treats wildcards literally.
 */
export function escapeSqlLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/** Wraps an escaped search term in `%...%` for SQLite `LIKE ... ESCAPE '\'` predicates. */
export function toSqlLikePattern(value: string): string {
  return `%${escapeSqlLike(value)}%`;
}

export interface DocumentScopePushdownFilter {
  readonly spaceId?: string | undefined;
  readonly spaceIds?: readonly string[] | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly allowedKinds?: readonly DocumentKind[] | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly trashedOnly?: boolean | undefined;
  readonly tag?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
}

export interface DrizzleDocumentScopeOptions {
  readonly workspaceCol?: AnySQLiteColumn | undefined;
  readonly spaceIdCol?: AnySQLiteColumn | undefined;
  readonly kindCol?: AnySQLiteColumn | undefined;
  readonly docIdCol?: AnySQLiteColumn | undefined;
  readonly trashedAtCol?: AnySQLiteColumn | undefined;
  readonly visibilityCol?: AnySQLiteColumn | undefined;
  readonly allowedVisibilities?: readonly DocumentVisibility[] | undefined;
  readonly includeWorkspacePredicate?: boolean | undefined;
  readonly extraConditions?: readonly SQL[] | undefined;
}

function appendDrizzleTagFilter(
  conditions: SQL[],
  docIdCol: AnySQLiteColumn,
  tags: readonly string[],
): void {
  const valueList = sql.join(
    tags.map((tag) => sql`${tag}`),
    sql`, `,
  );
  conditions.push(
    sql`EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${docIdCol} AND dt.tag IN (${valueList}))`,
  );
}

/**
 * Builds Drizzle scope pushdown predicates (`workspace`, trashed state, visibility, spaces, kinds, tags).
 * Returns `null` when an explicit allow-slice (`spaceIds`, `allowedKinds`, `tags`, or `tagAllowlist`)
 * is empty so callers short-circuit to zero results without leaking unfiltered rows. An empty
 * `tagAllowlist` is the documented deny-all semantics of `TokenScope.tagAllowlist: []`, so it must
 * never be silently dropped into an unfiltered query.
 */
export function buildDrizzleDocumentScopeConditions(
  workspaceId: string,
  filter?: DocumentScopePushdownFilter,
  options?: DrizzleDocumentScopeOptions,
): SQL[] | null {
  if (filter?.spaceIds !== undefined && filter.spaceIds.length === 0) return null;
  if (filter?.allowedKinds !== undefined && filter.allowedKinds.length === 0) return null;
  if (filter?.tags !== undefined && filter.tags.length === 0) return null;
  if (filter?.tagAllowlist !== undefined && filter.tagAllowlist.length === 0) return null;

  const workspaceCol = options?.workspaceCol ?? documents.workspaceId;
  const spaceIdCol = options?.spaceIdCol ?? documents.spaceId;
  const kindCol = options?.kindCol ?? documents.kind;
  const docIdCol = options?.docIdCol ?? documents.id;
  const trashedAtCol = options?.trashedAtCol ?? documents.trashedAt;
  const visibilityCol = options?.visibilityCol ?? documents.visibility;

  const conditions: SQL[] = [];
  if (options?.includeWorkspacePredicate !== false) {
    conditions.push(eq(workspaceCol, workspaceId));
  }
  if (options?.extraConditions) {
    conditions.push(...options.extraConditions);
  }

  if (filter?.trashedOnly) {
    conditions.push(isNotNull(trashedAtCol));
  } else if (!filter?.includeTrashed) {
    conditions.push(isNull(trashedAtCol));
  }

  if (options?.allowedVisibilities && options.allowedVisibilities.length > 0) {
    conditions.push(inArray(visibilityCol, [...options.allowedVisibilities]));
  } else if (filter?.visibility) {
    conditions.push(eq(visibilityCol, filter.visibility));
  } else if (!filter?.includeSystem) {
    conditions.push(eq(visibilityCol, "user"));
  }

  if (filter?.spaceId) {
    conditions.push(eq(spaceIdCol, filter.spaceId));
  }
  if (filter?.spaceIds && filter.spaceIds.length > 0) {
    conditions.push(inArray(spaceIdCol, [...filter.spaceIds]));
  }
  if (filter?.kind) {
    conditions.push(eq(kindCol, filter.kind));
  }
  if (filter?.allowedKinds && filter.allowedKinds.length > 0) {
    conditions.push(inArray(kindCol, [...filter.allowedKinds]));
  }
  if (filter?.tag) {
    conditions.push(
      sql`EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${docIdCol} AND dt.tag = ${filter.tag})`,
    );
  }
  if (filter?.tags && filter.tags.length > 0) {
    appendDrizzleTagFilter(conditions, docIdCol, filter.tags);
  }
  if (filter?.tagAllowlist && filter.tagAllowlist.length > 0) {
    appendDrizzleTagFilter(conditions, docIdCol, filter.tagAllowlist);
  }

  return conditions;
}

export interface SqlScopeColumnExpressions {
  readonly docIdExpr: string;
  readonly spaceIdCol: string;
  readonly kindCol: string;
}

/**
 * Appends parameterized SQL `spaceIds`, `kind`, `allowedKinds`, `tag`, and `tagAllowlist` predicates.
 * Returns `false` when `spaceIds`, `allowedKinds`, `tags`, or `tagAllowlist` is an empty array
 * (fail-closed: an empty allow-slice matches no row, never every row).
 */
export function buildSqlDocumentScopePushdown(
  whereClauses: string[],
  params: Array<string | number>,
  filter: DocumentScopePushdownFilter | undefined,
  columns: SqlScopeColumnExpressions,
): boolean {
  if (filter?.spaceIds !== undefined && filter.spaceIds.length === 0) return false;
  if (filter?.allowedKinds !== undefined && filter.allowedKinds.length === 0) return false;
  if (filter?.tags !== undefined && filter.tags.length === 0) return false;
  if (filter?.tagAllowlist !== undefined && filter.tagAllowlist.length === 0) return false;

  if (filter?.spaceIds && filter.spaceIds.length > 0) {
    whereClauses.push(`${columns.spaceIdCol} IN (${filter.spaceIds.map(() => "?").join(", ")})`);
    params.push(...filter.spaceIds);
  }
  if (filter?.kind) {
    whereClauses.push(`${columns.kindCol} = ?`);
    params.push(filter.kind);
  }
  if (filter?.allowedKinds && filter.allowedKinds.length > 0) {
    whereClauses.push(`${columns.kindCol} IN (${filter.allowedKinds.map(() => "?").join(", ")})`);
    params.push(...filter.allowedKinds);
  }
  if (filter?.tag) {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${columns.docIdExpr} AND dt.tag = ?)`,
    );
    params.push(filter.tag);
  }
  if (filter?.tagAllowlist && filter.tagAllowlist.length > 0) {
    whereClauses.push(
      `EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${columns.docIdExpr} AND dt.tag IN (${filter.tagAllowlist.map(() => "?").join(", ")}))`,
    );
    params.push(...filter.tagAllowlist);
  }
  return true;
}
