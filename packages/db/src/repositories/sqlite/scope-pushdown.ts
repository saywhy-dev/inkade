import { eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  intersectEntityTypePatterns,
  matchesEntityTypePattern,
  type ContentTrustTier,
  type DocumentVisibility,
  type OpenEntityType,
  type EntityTypePattern,
  TRUST_TIER_ENTITY_TYPES,
} from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import { escapeSqlLike, toSqlLikePattern } from "./helpers/common.ts";
import { buildSqlVisibilityPushdown, buildVisibilityClause } from "./visibility-sql.ts";

export { escapeSqlLike, toSqlLikePattern };

/** Explicit Drizzle false predicate returned by callers when scope filters fail closed. */
const SQL_DENY_ALL: SQL = sql`0 = 1`;

/** Kept in lock-step with the core trust-tier entity registry for raw-SQL polymorphic tables. */
const TRUST_TIER_ENTITY_TYPE_SQL_VALUES = [...TRUST_TIER_ENTITY_TYPES]
  .map((entityType) => `'${entityType}'`)
  .join(", ");

export interface EntityScopePushdownFilter {
  readonly spaceId?: string | undefined;
  readonly spaceIds?: readonly string[] | undefined;
  readonly entitySubtypes?: readonly string[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly trashedOnly?: boolean | undefined;
  readonly tag?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
}

export interface DrizzleEntityScopeOptions {
  readonly workspaceCol?: AnySQLiteColumn | undefined;
  readonly spaceIdCol?: AnySQLiteColumn | undefined;
  readonly entityTypeCol?: AnySQLiteColumn | undefined;
  readonly fixedEntityType?: OpenEntityType | undefined;
  readonly entitySubtypeCol?: AnySQLiteColumn | undefined;
  readonly entityIdCol?: AnySQLiteColumn | undefined;
  readonly trashedAtCol?: AnySQLiteColumn | undefined;
  readonly visibilityCol?: AnySQLiteColumn | undefined;
  readonly trustTierCol?: AnySQLiteColumn | undefined;
  readonly allowedVisibilities?: readonly DocumentVisibility[] | undefined;
  readonly includeWorkspacePredicate?: boolean | undefined;
  readonly extraConditions?: readonly SQL[] | undefined;
}

function resolveEffectiveEntityTypes(
  requested: readonly EntityTypePattern[],
  allowed?: readonly EntityTypePattern[],
): EntityTypePattern[] | null {
  if (requested.length === 0) return null;
  if (allowed === undefined) return [...requested];
  const intersected = intersectEntityTypePatterns(requested, allowed);
  return intersected.length > 0 ? intersected : null;
}

function hasEmptyAllowSlice(filter?: EntityScopePushdownFilter): boolean {
  if (!filter) return false;
  return (
    (filter.spaceIds !== undefined && filter.spaceIds.length === 0) ||
    (filter.entitySubtypes !== undefined && filter.entitySubtypes.length === 0) ||
    (filter.tags !== undefined && filter.tags.length === 0) ||
    (filter.tagAllowlist !== undefined && filter.tagAllowlist.length === 0) ||
    (filter.allowedTrustTiers !== undefined && filter.allowedTrustTiers.length === 0)
  );
}

function buildDrizzleEntityTypeCondition(
  col: AnySQLiteColumn,
  patterns: readonly EntityTypePattern[],
): SQL | null {
  if (patterns.includes("*")) return null;
  const exact: string[] = [];
  let allowCustomWildcard = false;
  for (const pat of patterns) {
    if (pat === "custom:*") allowCustomWildcard = true;
    else exact.push(pat);
  }
  const parts: SQL[] = [];
  if (exact.length > 0) parts.push(inArray(col, exact));
  if (allowCustomWildcard) parts.push(sql`(${col} >= 'custom:' AND ${col} < 'custom;')`);
  if (parts.length === 0) return SQL_DENY_ALL;
  if (parts.length === 1 && parts[0]) return parts[0];
  return or(...parts) ?? SQL_DENY_ALL;
}

function appendDrizzleTagFilter(
  conditions: SQL[],
  workspaceCol: AnySQLiteColumn,
  entityTypeSql: SQL,
  entityIdCol: AnySQLiteColumn,
  tags: readonly string[],
): void {
  const valueList = sql.join(
    tags.map((tag) => sql`${tag}`),
    sql`, `,
  );
  conditions.push(
    sql`EXISTS (
      SELECT 1 FROM entity_tags et
      WHERE et.workspace_id = ${workspaceCol}
        AND et.entity_type = ${entityTypeSql}
        AND et.entity_id = ${entityIdCol}
        AND et.deleted_at IS NULL
        AND et.tag_key IN (${valueList})
    )`,
  );
}

/**
 * Builds Drizzle SQLite scope predicates (`workspace`, `entityTypes`, trashed, visibility, trustTier,
 * spaces, entitySubtypes, tags via `entity_tags`). Requires explicit `entityTypes` and returns `null`
 * fail-closed whenever `entityTypes` is empty, its intersection with `allowedEntityTypes` is empty,
 * or any allow-slice (`spaceIds`, `entitySubtypes`, `tags`, `tagAllowlist`, `allowedTrustTiers`) is `[]`.
 */
export function buildEntityScopeConditions(
  workspaceId: string,
  entityTypes: readonly EntityTypePattern[],
  filter?: EntityScopePushdownFilter,
  options?: DrizzleEntityScopeOptions,
): SQL[] | null {
  const effectiveTypes = resolveEffectiveEntityTypes(entityTypes, filter?.allowedEntityTypes);
  if (!effectiveTypes || hasEmptyAllowSlice(filter)) return null;
  if (options?.allowedVisibilities !== undefined && options.allowedVisibilities.length === 0) {
    return null;
  }

  const fixedType: OpenEntityType | undefined =
    options?.fixedEntityType ??
    (!options?.entityTypeCol && !options?.workspaceCol ? "document" : undefined);

  if (
    fixedType !== undefined &&
    !effectiveTypes.some((pattern) => matchesEntityTypePattern(fixedType, pattern))
  ) {
    return null;
  }

  const workspaceCol = options?.workspaceCol ?? documents.workspaceId;
  const spaceIdCol = options?.spaceIdCol ?? documents.spaceId;
  const entityIdCol = options?.entityIdCol ?? documents.id;
  const trashedAtCol =
    options?.trashedAtCol ?? (!options?.workspaceCol ? documents.trashedAt : undefined);
  const visibilityCol =
    options?.visibilityCol ??
    (!options?.workspaceCol && (!fixedType || fixedType === "document")
      ? documents.visibility
      : undefined);

  const conditions: SQL[] = [];
  if (options?.includeWorkspacePredicate !== false) {
    conditions.push(eq(workspaceCol, workspaceId));
  }
  if (options?.extraConditions) {
    conditions.push(...options.extraConditions);
  }
  if (options?.entityTypeCol) {
    const typeCond = buildDrizzleEntityTypeCondition(options.entityTypeCol, effectiveTypes);
    if (typeCond) conditions.push(typeCond);
  }
  if (trashedAtCol) {
    if (filter?.trashedOnly) conditions.push(isNotNull(trashedAtCol));
    else if (!filter?.includeTrashed) conditions.push(isNull(trashedAtCol));
  }
  if (visibilityCol) {
    const visCond = buildVisibilityClause(visibilityCol, {
      visibility: filter?.visibility,
      includeSystem: filter?.includeSystem,
      allowedVisibilities: options?.allowedVisibilities,
    });
    if (!visCond) return null;
    conditions.push(visCond);
  }
  if (filter?.spaceId) conditions.push(eq(spaceIdCol, filter.spaceId));
  if (filter?.spaceIds) conditions.push(inArray(spaceIdCol, [...filter.spaceIds]));
  if (filter?.entitySubtypes) {
    if (!options?.entitySubtypeCol) return null;
    conditions.push(inArray(options.entitySubtypeCol, [...filter.entitySubtypes]));
  }
  if (filter?.allowedTrustTiers) {
    if (!options?.trustTierCol) return null;
    const trustPlaceholderCount = filter.allowedTrustTiers.length;
    if (options.entityTypeCol) {
      conditions.push(sql`((${options.entityTypeCol} NOT IN (${sql.raw(TRUST_TIER_ENTITY_TYPE_SQL_VALUES)})
        AND NOT (${options.entityTypeCol} >= 'custom:' AND ${options.entityTypeCol} < 'custom;'))
        OR ${options.trustTierCol} IN (${sql.join(filter.allowedTrustTiers.map((tier) => sql`${tier}`), sql`, `)}))`);
    } else if (options.fixedEntityType && !options.fixedEntityType.startsWith("custom:")) {
      conditions.push(inArray(options.trustTierCol, [...filter.allowedTrustTiers]));
    } else {
      if (trustPlaceholderCount > 0) {
        conditions.push(inArray(options.trustTierCol, [...filter.allowedTrustTiers]));
      }
    }
  }

  const tagEntityTypeSql: SQL = options?.entityTypeCol
    ? sql`${options.entityTypeCol}`
    : sql`${fixedType ?? "document"}`;
  if (filter?.tag) {
    appendDrizzleTagFilter(conditions, workspaceCol, tagEntityTypeSql, entityIdCol, [filter.tag]);
  }
  if (filter?.tags) {
    appendDrizzleTagFilter(conditions, workspaceCol, tagEntityTypeSql, entityIdCol, filter.tags);
  }
  if (filter?.tagAllowlist) {
    appendDrizzleTagFilter(
      conditions,
      workspaceCol,
      tagEntityTypeSql,
      entityIdCol,
      filter.tagAllowlist,
    );
  }

  return conditions;
}

export interface SqlEntityScopeColumns {
  readonly workspaceIdExpr: string;
  readonly entityIdExpr: string;
  readonly spaceIdCol: string;
  readonly entityTypeCol?: string | undefined;
  readonly fixedEntityType?: OpenEntityType | undefined;
  readonly entitySubtypeCol?: string | undefined;
  readonly visibilityCol?: string | undefined;
  readonly trustTierCol?: string | undefined;
}

function appendRawSqlTagFilter(
  whereClauses: string[],
  params: Array<string | number>,
  columns: SqlEntityScopeColumns,
  entityTypeExpr: string,
  tags: readonly string[],
): void {
  const placeholders = tags.map(() => "?").join(", ");
  whereClauses.push(
    `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ${columns.workspaceIdExpr} AND et.entity_type = ${entityTypeExpr} AND et.entity_id = ${columns.entityIdExpr} AND et.deleted_at IS NULL AND et.tag_key IN (${placeholders}))`,
  );
  if (columns.fixedEntityType && !columns.entityTypeCol) {
    params.push(columns.fixedEntityType);
  }
  params.push(...tags);
}

/**
 * Parameterized raw-SQL scope pushdown requiring `entityTypes` and enforcing `entity_tags`.
 * Returns `false` fail-closed on empty allow-slices or empty `entityTypes` intersections.
 */
export function buildSqlEntityScopePushdown(
  whereClauses: string[],
  params: Array<string | number>,
  entityTypes: readonly EntityTypePattern[],
  filter: EntityScopePushdownFilter | undefined,
  columns: SqlEntityScopeColumns,
): boolean {
  const effectiveTypes = resolveEffectiveEntityTypes(entityTypes, filter?.allowedEntityTypes);
  if (!effectiveTypes || hasEmptyAllowSlice(filter)) return false;

  if (
    columns.fixedEntityType &&
    !effectiveTypes.some((pat) => matchesEntityTypePattern(columns.fixedEntityType!, pat))
  ) {
    return false;
  }

  if (columns.entityTypeCol && !effectiveTypes.includes("*")) {
    const exact: string[] = [];
    let allowCustomWildcard = false;
    for (const pat of effectiveTypes) {
      if (pat === "custom:*") allowCustomWildcard = true;
      else exact.push(pat);
    }
    const typeParts: string[] = [];
    if (exact.length > 0) {
      typeParts.push(`${columns.entityTypeCol} IN (${exact.map(() => "?").join(", ")})`);
      params.push(...exact);
    }
    if (allowCustomWildcard) {
      typeParts.push(`(${columns.entityTypeCol} >= 'custom:' AND ${columns.entityTypeCol} < 'custom;')`);
    }
    if (typeParts.length === 0) return false;
    whereClauses.push(`(${typeParts.join(" OR ")})`);
  }

  if (columns.visibilityCol && !buildSqlVisibilityPushdown(whereClauses, params, columns.visibilityCol, filter)) {
    return false;
  }
  if (filter?.spaceId) {
    whereClauses.push(`${columns.spaceIdCol} = ?`);
    params.push(filter.spaceId);
  }
  if (filter?.spaceIds) {
    whereClauses.push(`${columns.spaceIdCol} IN (${filter.spaceIds.map(() => "?").join(", ")})`);
    params.push(...filter.spaceIds);
  }
  if (filter?.entitySubtypes) {
    if (!columns.entitySubtypeCol) return false;
    whereClauses.push(
      `${columns.entitySubtypeCol} IN (${filter.entitySubtypes.map(() => "?").join(", ")})`,
    );
    params.push(...filter.entitySubtypes);
  }
  if (filter?.allowedTrustTiers) {
    if (filter.allowedTrustTiers.length === 0 || !columns.trustTierCol) return false;
    const trustTierPlaceholders = filter.allowedTrustTiers.map(() => "?").join(", ");
    if (columns.entityTypeCol) {
      whereClauses.push(
        `((${columns.entityTypeCol} NOT IN (${TRUST_TIER_ENTITY_TYPE_SQL_VALUES})
          AND NOT (${columns.entityTypeCol} >= 'custom:' AND ${columns.entityTypeCol} < 'custom;'))
          OR ${columns.trustTierCol} IN (${trustTierPlaceholders}))`,
      );
    } else {
      whereClauses.push(`${columns.trustTierCol} IN (${trustTierPlaceholders})`);
    }
    params.push(...filter.allowedTrustTiers);
  }

  const entityTypeExpr = columns.entityTypeCol ?? (columns.fixedEntityType ? "?" : "'document'");
  if (filter?.tag) {
    appendRawSqlTagFilter(whereClauses, params, columns, entityTypeExpr, [filter.tag]);
  }
  if (filter?.tags) {
    appendRawSqlTagFilter(whereClauses, params, columns, entityTypeExpr, filter.tags);
  }
  if (filter?.tagAllowlist) {
    appendRawSqlTagFilter(whereClauses, params, columns, entityTypeExpr, filter.tagAllowlist);
  }
  return true;
}
