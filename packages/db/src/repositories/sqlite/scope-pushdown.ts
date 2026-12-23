import { eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";
import type { AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  CORE_ENTITY_TYPES,
  intersectEntityTypePatterns,
  matchesEntityTypePattern,
  normalizeTagKey,
  TRUST_TIER_ENTITY_TYPES,
  type ContentTrustTier,
  type DocumentVisibility,
  type EntityTypePattern,
  type OpenEntityType,
} from "@inkade/core";
import { documents } from "../../schema/sqlite.ts";
import { escapeSqlLike, toSqlLikePattern } from "./helpers/common.ts";
import { lowerTagKeyExpr, lowerTagKeySql } from "./helpers/query-index-expressions.ts";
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

type TrashedPredicate = "trashed" | "active" | "any";

interface PartitionedEntityTypePatterns {
  readonly allowAll: boolean;
  readonly exact: readonly string[];
  readonly allowCustomWildcard: boolean;
}

interface ResolvedEntityScope {
  readonly typePatterns: PartitionedEntityTypePatterns;
  readonly trashedPredicate: TrashedPredicate;
  readonly tagGroups: readonly (readonly string[])[];
}

function partitionEntityTypePatterns(
  patterns: readonly EntityTypePattern[],
): PartitionedEntityTypePatterns {
  if (patterns.includes("*")) {
    return { allowAll: true, exact: [], allowCustomWildcard: false };
  }
  const exact: string[] = [];
  let allowCustomWildcard = false;
  for (const pat of patterns) {
    if (pat === "custom:*") allowCustomWildcard = true;
    else exact.push(pat);
  }
  return { allowAll: false, exact, allowCustomWildcard };
}

function resolveTrashedPredicate(filter?: EntityScopePushdownFilter): TrashedPredicate {
  if (filter?.trashedOnly) return "trashed";
  if (!filter?.includeTrashed) return "active";
  return "any";
}

function collectTagFilterGroups(
  filter?: EntityScopePushdownFilter,
): readonly (readonly string[])[] {
  const groups: Array<readonly string[]> = [];
  if (filter?.tag) groups.push([filter.tag]);
  if (filter?.tags) groups.push(filter.tags);
  if (filter?.tagAllowlist) groups.push(filter.tagAllowlist);
  return groups;
}

function resolveEntityScope(
  entityTypes: readonly EntityTypePattern[],
  filter: EntityScopePushdownFilter | undefined,
  fixedType: OpenEntityType | undefined,
  allowedVisibilities: readonly DocumentVisibility[] | undefined,
): ResolvedEntityScope | null {
  const effectiveTypes = resolveEffectiveEntityTypes(entityTypes, filter?.allowedEntityTypes);
  if (!effectiveTypes || hasEmptyAllowSlice(filter)) return null;
  if (allowedVisibilities !== undefined && allowedVisibilities.length === 0) return null;
  if (
    fixedType !== undefined &&
    !effectiveTypes.some((pattern) => matchesEntityTypePattern(fixedType, pattern))
  ) {
    return null;
  }
  return {
    typePatterns: partitionEntityTypePatterns(effectiveTypes),
    trashedPredicate: resolveTrashedPredicate(filter),
    tagGroups: collectTagFilterGroups(filter),
  };
}

function buildDrizzleEntityTypeCondition(
  col: AnySQLiteColumn,
  typePatterns: PartitionedEntityTypePatterns,
): SQL | null {
  if (typePatterns.allowAll) return null;
  const parts: SQL[] = [];
  if (typePatterns.exact.length > 0) parts.push(inArray(col, [...typePatterns.exact]));
  if (typePatterns.allowCustomWildcard) {
    parts.push(sql`(${col} >= 'custom:' AND ${col} < 'custom;')`);
  }
  if (parts.length === 0) return SQL_DENY_ALL;
  if (parts.length === 1 && parts[0]) return parts[0];
  return or(...parts) ?? SQL_DENY_ALL;
}

function buildRawSqlEntityTypeClause(
  col: string,
  typePatterns: PartitionedEntityTypePatterns,
  params: Array<string | number>,
): string | null | false {
  if (typePatterns.allowAll) return null;
  const typeParts: string[] = [];
  if (typePatterns.exact.length > 0) {
    typeParts.push(`${col} IN (${typePatterns.exact.map(() => "?").join(", ")})`);
    params.push(...typePatterns.exact);
  }
  if (typePatterns.allowCustomWildcard) {
    typeParts.push(`(${col} >= 'custom:' AND ${col} < 'custom;')`);
  }
  if (typeParts.length === 0) return false;
  return `(${typeParts.join(" OR ")})`;
}

function normalizeTagFilterGroup(tags: readonly string[]): string[] {
  return [...new Set(tags.map(normalizeTagKey).filter((tag) => tag.length > 0))];
}

function appendDrizzleTagFilter(
  conditions: SQL[],
  workspaceCol: AnySQLiteColumn,
  entityTypeSql: SQL,
  entityIdCol: AnySQLiteColumn,
  tags: readonly string[],
): void {
  const normalizedTags = normalizeTagFilterGroup(tags);
  if (normalizedTags.length === 0) {
    conditions.push(SQL_DENY_ALL);
    return;
  }
  const valueList = sql.join(
    normalizedTags.map((tag) => sql`${tag}`),
    sql`, `,
  );
  conditions.push(
    sql`EXISTS (
      SELECT 1 FROM entity_tags et
      WHERE et.workspace_id = ${workspaceCol}
        AND et.entity_type = ${entityTypeSql}
        AND et.entity_id = ${entityIdCol}
        AND et.deleted_at IS NULL
        AND ${lowerTagKeySql("et")} IN (${valueList})
    )`,
  );
}

/**
 * Builds Drizzle SQLite scope predicates (`workspace`, `entityTypes`, trashed, visibility, trustTier,
 * spaces, entitySubtypes, tags via `entity_tags`). Requires explicit `entityTypes` and returns `null`
 * fail-closed whenever `entityTypes` is empty, its intersection with `allowedEntityTypes` is empty,
 * or any allow-slice (`spaceIds`, `entitySubtypes`, `tags`, `tagAllowlist`, `allowedTrustTiers`) is `[]`.
 */
interface ResolvedDrizzleScopeColumns {
  readonly workspaceCol: AnySQLiteColumn;
  readonly spaceIdCol: AnySQLiteColumn;
  readonly entityIdCol: AnySQLiteColumn;
  readonly trashedAtCol: AnySQLiteColumn | undefined;
  readonly visibilityCol: AnySQLiteColumn | undefined;
}

function resolveDefaultDrizzleScopeColumns(
  options: DrizzleEntityScopeOptions | undefined,
  fixedType: OpenEntityType | undefined,
): ResolvedDrizzleScopeColumns {
  const hasCustomWorkspaceCol = Boolean(options?.workspaceCol);
  const canDefaultVisibility =
    !hasCustomWorkspaceCol && (!fixedType || fixedType === CORE_ENTITY_TYPES.byKey.Document);
  return {
    workspaceCol: options?.workspaceCol ?? documents.workspaceId,
    spaceIdCol: options?.spaceIdCol ?? documents.spaceId,
    entityIdCol: options?.entityIdCol ?? documents.id,
    trashedAtCol: options?.trashedAtCol ?? (!hasCustomWorkspaceCol ? documents.trashedAt : undefined),
    visibilityCol: options?.visibilityCol ?? (canDefaultVisibility ? documents.visibility : undefined),
  };
}

function buildDrizzleTrustTierCondition(
  allowedTrustTiers: readonly ContentTrustTier[],
  options: DrizzleEntityScopeOptions,
  trustTierCol: AnySQLiteColumn,
): SQL | null {
  if (options.entityTypeCol) {
    return sql`((${options.entityTypeCol} NOT IN (${sql.raw(TRUST_TIER_ENTITY_TYPE_SQL_VALUES)})
        AND NOT (${options.entityTypeCol} >= 'custom:' AND ${options.entityTypeCol} < 'custom;'))
        OR ${trustTierCol} IN (${sql.join(allowedTrustTiers.map((tier) => sql`${tier}`), sql`, `)}))`;
  }
  if (options.fixedEntityType && !options.fixedEntityType.startsWith("custom:")) {
    return inArray(trustTierCol, [...allowedTrustTiers]);
  }
  return allowedTrustTiers.length > 0 ? inArray(trustTierCol, [...allowedTrustTiers]) : null;
}

export function buildEntityScopeConditions(
  workspaceId: string,
  entityTypes: readonly EntityTypePattern[],
  filter?: EntityScopePushdownFilter,
  options?: DrizzleEntityScopeOptions,
): SQL[] | null {
  const fixedType: OpenEntityType | undefined =
    options?.fixedEntityType ??
    (!options?.entityTypeCol && !options?.workspaceCol ? "document" : undefined);

  const resolved = resolveEntityScope(
    entityTypes,
    filter,
    fixedType,
    options?.allowedVisibilities,
  );
  if (!resolved) return null;

  const { workspaceCol, spaceIdCol, entityIdCol, trashedAtCol, visibilityCol } =
    resolveDefaultDrizzleScopeColumns(options, fixedType);

  const conditions: SQL[] = [];
  if (options?.includeWorkspacePredicate !== false) {
    conditions.push(eq(workspaceCol, workspaceId));
  }
  if (options?.extraConditions) {
    conditions.push(...options.extraConditions);
  }
  if (options?.entityTypeCol) {
    const typeCond = buildDrizzleEntityTypeCondition(options.entityTypeCol, resolved.typePatterns);
    if (typeCond) conditions.push(typeCond);
  }
  if (trashedAtCol) {
    if (resolved.trashedPredicate === "trashed") conditions.push(isNotNull(trashedAtCol));
    else if (resolved.trashedPredicate === "active") conditions.push(isNull(trashedAtCol));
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
    const trustCond = buildDrizzleTrustTierCondition(
      filter.allowedTrustTiers,
      options,
      options.trustTierCol,
    );
    if (trustCond) conditions.push(trustCond);
  }

  const tagEntityTypeSql: SQL = options?.entityTypeCol
    ? sql`${options.entityTypeCol}`
    : sql`${fixedType ?? "document"}`;
  for (const tagGroup of resolved.tagGroups) {
    appendDrizzleTagFilter(conditions, workspaceCol, tagEntityTypeSql, entityIdCol, tagGroup);
  }

  return conditions;
}

export interface SqlEntityScopeColumns {
  readonly workspaceIdExpr: string;
  readonly workspaceId?: string | undefined;
  readonly entityIdExpr: string;
  readonly spaceIdCol: string;
  readonly entityTypeCol?: string | undefined;
  readonly fixedEntityType?: OpenEntityType | undefined;
  readonly entitySubtypeCol?: string | undefined;
  readonly trashedAtCol?: string | undefined;
  readonly visibilityCol?: string | undefined;
  readonly allowedVisibilities?: readonly DocumentVisibility[] | undefined;
  readonly trustTierCol?: string | undefined;
}

function appendRawSqlTagFilter(
  whereClauses: string[],
  params: Array<string | number>,
  columns: SqlEntityScopeColumns,
  entityTypeExpr: string,
  tags: readonly string[],
): void {
  const normalizedTags = normalizeTagFilterGroup(tags);
  if (normalizedTags.length === 0) {
    whereClauses.push("0 = 1");
    return;
  }
  const placeholders = normalizedTags.map(() => "?").join(", ");
  whereClauses.push(
    `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ${columns.workspaceIdExpr} AND et.entity_type = ${entityTypeExpr} AND et.entity_id = ${columns.entityIdExpr} AND et.deleted_at IS NULL AND ${lowerTagKeyExpr("et")} IN (${placeholders}))`,
  );
  if (columns.fixedEntityType && !columns.entityTypeCol) {
    params.push(columns.fixedEntityType);
  }
  params.push(...normalizedTags);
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
  const resolved = resolveEntityScope(
    entityTypes,
    filter,
    columns.fixedEntityType,
    columns.allowedVisibilities,
  );
  if (!resolved) return false;

  if (columns.workspaceId !== undefined) {
    whereClauses.push(`${columns.workspaceIdExpr} = ?`);
    params.push(columns.workspaceId);
  }

  if (columns.entityTypeCol) {
    const typeClause = buildRawSqlEntityTypeClause(
      columns.entityTypeCol,
      resolved.typePatterns,
      params,
    );
    if (typeClause === false) return false;
    if (typeClause !== null) whereClauses.push(typeClause);
  }

  if (columns.trashedAtCol) {
    if (resolved.trashedPredicate === "trashed") {
      whereClauses.push(`${columns.trashedAtCol} IS NOT NULL`);
    } else if (resolved.trashedPredicate === "active") {
      whereClauses.push(`${columns.trashedAtCol} IS NULL`);
    }
  }

  if (
    columns.visibilityCol &&
    !buildSqlVisibilityPushdown(whereClauses, params, columns.visibilityCol, {
      visibility: filter?.visibility,
      includeSystem: filter?.includeSystem,
      allowedVisibilities: columns.allowedVisibilities,
    })
  ) {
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
  for (const tagGroup of resolved.tagGroups) {
    appendRawSqlTagFilter(whereClauses, params, columns, entityTypeExpr, tagGroup);
  }
  return true;
}
