import { buildFtsMatchQuery } from "../cjk.ts";
import { InkadeError } from "../errors.ts";
import {
  TRUST_TIER_ENTITY_TYPES,
  intersectEntityTypePatterns,
  matchesEntityTypePattern,
} from "../scope.ts";
import type { EntityTypePattern } from "../types/common.ts";
import type {
  ObjectQueryAST,
  ObjectQueryFilterClause,
  ObjectQueryScalarField,
  ObjectQueryScopeFilter,
  ObjectQuerySortClause,
  ObjectQuerySortField,
  QueryCursorValue,
} from "./ast.ts";
import {
  decodeObjectQueryCursor,
  isAllowedSortField,
  isScalarFilterField,
  normalizeQueryTagPrefixes,
  normalizeQueryTags,
  OBJECT_QUERY_SORT_FIELDS,
  parseObjectQueryAst,
  parseObjectQueryScopeFilter,
} from "./ast.ts";
import {
  compileFilterClause,
  DOCUMENT_ONLY_SCALAR_FIELDS,
  resolveScalarColumnExpr,
  TASK_ONLY_SCALAR_FIELDS,
  type ObjectQueryProfile,
  type QueryTargetTableKind,
  type SqlBindParam,
  type TableBindingContext,
} from "./compiler-clauses.ts";
import {
  CUSTOM_TYPE_RANGE_LOWER,
  CUSTOM_TYPE_RANGE_UPPER,
} from "./operator-matrix.ts";
import {
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  SORT_DIRECTIONS,
  type DocumentVisibility,
} from "../types/common.ts";

export type { ObjectQueryProfile, QueryTargetTableKind, SqlBindParam } from "./compiler-clauses.ts";

export interface CompileObjectQueryOptions {
  readonly supportsFts?: boolean | undefined;
  readonly buildFtsMatchExpr?: ((rawQuery: string) => string | null) | undefined;
  readonly overfetchOne?: boolean | undefined;
}

export interface CompiledObjectQuery {
  readonly sql: string;
  readonly countSql: string;
  readonly params: readonly SqlBindParam[];
  readonly countParams: readonly SqlBindParam[];
  readonly limit: number;
  readonly effectiveSort: readonly ObjectQuerySortClause[];
  readonly isEmpty: boolean;
  readonly profile: ObjectQueryProfile;
  readonly targetTable: QueryTargetTableKind;
  readonly requiredJoins: readonly ("tasks" | "documents" | "objects")[];
}

const TRUST_TIER_ENTITY_TYPE_SQL_LIST = [...TRUST_TIER_ENTITY_TYPES]
  .map((t) => `'${t}'`)
  .join(", ");

const OBJECTS_SELECT_COLS =
  "e.id, e.type_id, e.workspace_id, e.space_id, e.parent_id, e.title, e.summary, e.icon, e.cover_blob_id, e.trust_tier, e.visibility, e.data_json, e.owner_attested_at, e.owner_attested_by, e.owner_attested_hash, e.version, e.sync_seq, e.trashed_at, e.deleted_at, e.created_at, e.updated_at";

const DOCUMENTS_SELECT_COLS =
  "e.id, 'document' AS entity_type, e.workspace_id, e.space_id, e.kind, e.title, e.icon, e.doc_status, e.slug, e.daily_date, e.visibility, e.trust_tier, e.owner_attested_at, e.owner_attested_by, e.owner_attested_hash, e.excerpt, e.source_url, e.source_meta_json, e.properties_json, e.version, e.pinned, e.unread_agent_update, e.last_edited_by_type, e.trashed_at, e.created_at, e.updated_at";

const TASKS_SELECT_COLS = "e.*";

const REPLICA_SELECT_COLS =
  "e.entity_key, e.entity_type, e.entity_id, e.space_id, e.scope_root_type, e.scope_root_id, e.sync_seq, e.version, e.updated_at, e.data_json, e.oversize, e.content_sha256, e.byte_size";

function toCursorSqlParam(field: ObjectQuerySortField, value: string | number | boolean): SqlBindParam {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (field === OBJECT_QUERY_SORT_FIELDS.byKey.Pinned && typeof value === "string") {
    return value === "true" || value === "1" ? 1 : 0;
  }
  return value;
}

function collectClauseScalarFields(clause: ObjectQueryFilterClause, used: Set<ObjectQueryScalarField>): void {
  if ("or" in clause) {
    for (const branch of clause.or) collectClauseScalarFields(branch, used);
    return;
  }
  if ("and" in clause) {
    for (const branch of clause.and) collectClauseScalarFields(branch, used);
    return;
  }
  if (isScalarFilterField(clause.field)) {
    used.add(clause.field);
  } else if (clause.field === "project_name") {
    used.add("project_id");
  } else if (clause.field === "description_markdown") {
    used.add("description_text");
  }
}

function collectUsedScalarFields(ast: ObjectQueryAST, sort: readonly ObjectQuerySortClause[]): Set<ObjectQueryScalarField> {
  const used = new Set<ObjectQueryScalarField>();
  for (const s of sort) {
    used.add(s.field);
  }
  for (const clause of ast.filters ?? []) {
    collectClauseScalarFields(clause, used);
  }
  return used;
}

function resolveTableContext(
  profile: ObjectQueryProfile,
  effectiveTypes: readonly EntityTypePattern[],
  ast: ObjectQueryAST,
  scopeFilter: ObjectQueryScopeFilter,
  effectiveSort: readonly ObjectQuerySortClause[],
): TableBindingContext {
  if (profile === "replica") {
    return {
      profile,
      targetTable: "replica",
      idCol: "e.entity_id",
      entityTypeExpr: "e.entity_type",
      entityTypeIsColumn: true,
      subtypeCol: "e.kind",
      visibilityCol: "e.visibility",
      deletedAtNullRequired: false,
      fromSql: "local_replica_entities e",
      requiredJoins: [],
      selectColsSql: REPLICA_SELECT_COLS,
    };
  }

  const usedFields = collectUsedScalarFields(ast, effectiveSort);
  const needsObjectsParent = ast.parentId !== undefined || usedFields.has("parent_id");

  if (effectiveTypes.length === 1 && effectiveTypes[0] === CORE_ENTITY_TYPES.byKey.Document) {
    const needsObjectsJoin = needsObjectsParent || usedFields.has("type_id");
    const joins: ("tasks" | "documents" | "objects")[] = [];
    let fromSql = "documents e";
    if (needsObjectsJoin) {
      joins.push("objects");
      fromSql += " LEFT JOIN objects o_sat ON o_sat.id = e.id AND o_sat.type_id = 'document' AND o_sat.deleted_at IS NULL";
    }
    return {
      profile,
      targetTable: "documents",
      idCol: "e.id",
      entityTypeExpr: "'document'",
      entityTypeIsColumn: false,
      subtypeCol: "e.kind",
      visibilityCol: "e.visibility",
      deletedAtNullRequired: false,
      fromSql,
      requiredJoins: joins,
      selectColsSql: DOCUMENTS_SELECT_COLS,
    };
  }

  if (effectiveTypes.length === 1 && effectiveTypes[0] === CORE_ENTITY_TYPES.byKey.Task) {
    const needsObjectsJoin = needsObjectsParent || usedFields.has("summary") || usedFields.has("type_id");
    const joins: ("tasks" | "documents" | "objects")[] = [];
    let fromSql = "tasks e";
    if (needsObjectsJoin) {
      joins.push("objects");
      fromSql += " LEFT JOIN objects o_sat ON o_sat.id = e.id AND o_sat.type_id = 'task' AND o_sat.deleted_at IS NULL";
    }
    return {
      profile,
      targetTable: "tasks",
      idCol: "e.id",
      entityTypeExpr: "'task'",
      entityTypeIsColumn: false,
      subtypeCol: "e.source_kind",
      visibilityCol: null,
      deletedAtNullRequired: false,
      fromSql,
      requiredJoins: joins,
      selectColsSql: TASKS_SELECT_COLS,
    };
  }

  const joins: ("tasks" | "documents" | "objects")[] = [];
  let fromSql = "objects e";
  let needDocs = scopeFilter.entitySubtypes !== undefined;
  let needTasks = false;
  for (const f of usedFields) {
    if (DOCUMENT_ONLY_SCALAR_FIELDS.has(f)) needDocs = true;
    if (TASK_ONLY_SCALAR_FIELDS.has(f)) needTasks = true;
  }
  if (needDocs) {
    joins.push("documents");
    fromSql += " LEFT JOIN documents d_sat ON d_sat.id = e.id AND e.type_id = 'document'";
  }
  if (needTasks) {
    joins.push("tasks");
    fromSql += " LEFT JOIN tasks t_sat ON t_sat.id = e.id AND e.type_id = 'task'";
  }
  return {
    profile,
    targetTable: "objects",
    idCol: "e.id",
    entityTypeExpr: "e.type_id",
    entityTypeIsColumn: true,
    subtypeCol: needDocs ? "d_sat.kind" : null,
    visibilityCol: "e.visibility",
    deletedAtNullRequired: true,
    fromSql,
    requiredJoins: joins,
    selectColsSql: OBJECTS_SELECT_COLS,
  };
}

function isSortFieldNullable(ctx: TableBindingContext, field: ObjectQuerySortField): boolean {
  if (
    field === OBJECT_QUERY_SORT_FIELDS.byKey.Id ||
    field === OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt ||
    field === OBJECT_QUERY_SORT_FIELDS.byKey.CreatedAt ||
    field === OBJECT_QUERY_SORT_FIELDS.byKey.Title ||
    field === OBJECT_QUERY_SORT_FIELDS.byKey.Pinned
  ) {
    return false;
  }
  if (field === OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey) {
    return ctx.targetTable !== "tasks";
  }
  return true;
}

function hasEmptyScopeOrAstAllowSlice(ast: ObjectQueryAST, scope: ObjectQueryScopeFilter): boolean {
  if (scope.spaceIds !== undefined && scope.spaceIds.length === 0) return true;
  if (scope.allowedEntityTypes !== undefined && scope.allowedEntityTypes.length === 0) return true;
  if (scope.tagAllowlist !== undefined && scope.tagAllowlist.length === 0) return true;
  if (scope.allowedTrustTiers !== undefined && scope.allowedTrustTiers.length === 0) return true;
  if (scope.allowedVisibilities !== undefined && scope.allowedVisibilities.length === 0) return true;
  if (scope.entitySubtypes !== undefined && scope.entitySubtypes.length === 0) return true;
  if (ast.spaceIds !== undefined && ast.spaceIds.length === 0) return true;
  if (ast.tags !== undefined && ast.tags.length === 0) return true;
  if (ast.tagPrefixes !== undefined && ast.tagPrefixes.length === 0) return true;
  if (ast.trustTiers !== undefined && ast.trustTiers.length === 0) return true;
  return false;
}

function intersectStrings(
  a?: readonly string[],
  b?: readonly string[],
): readonly string[] | undefined {
  if (a === undefined && b === undefined) return undefined;
  if (a === undefined) return b;
  if (b === undefined) return a;
  const bSet = new Set(b);
  return a.filter((item) => bSet.has(item));
}

function appendTagExistsClause(
  ctx: TableBindingContext,
  where: string[],
  params: SqlBindParam[],
  workspaceId: string | undefined,
  tags: readonly string[],
  negate = false,
): void {
  const cleanTags = normalizeQueryTags(tags);
  if (cleanTags.length === 0) {
    if (!negate) where.push("0 = 1");
    return;
  }
  const prefix = negate ? "NOT EXISTS" : "EXISTS";
  const placeholders = cleanTags.map(() => "?").join(", ");
  if (ctx.profile === "replica") {
    where.push(
      `${prefix} (SELECT 1 FROM local_replica_tags lrt WHERE lrt.entity_type = ${ctx.entityTypeExpr} AND lrt.entity_id = ${ctx.idCol} AND LOWER(lrt.tag_key) IN (${placeholders}))`,
    );
    params.push(...cleanTags);
    return;
  }
  if (!workspaceId) {
    throw new InkadeError("VALIDATION_ERROR", "Server query profile requires scopeFilter.workspaceId");
  }
  where.push(
    `${prefix} (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ? AND et.entity_type = ${ctx.entityTypeExpr} AND et.entity_id = ${ctx.idCol} AND et.deleted_at IS NULL AND LOWER(et.tag_key) IN (${placeholders}))`,
  );
  params.push(workspaceId, ...cleanTags);
}

function appendTagPrefixExistsClause(
  ctx: TableBindingContext,
  where: string[],
  params: SqlBindParam[],
  workspaceId: string | undefined,
  prefixes: readonly string[],
): void {
  const cleanPrefixes = normalizeQueryTagPrefixes(prefixes);
  if (cleanPrefixes.length === 0) {
    where.push("0 = 1");
    return;
  }
  const buildPredSql = (tagExpr: string): string =>
    cleanPrefixes
      .map((prefix) => {
        params.push(prefix, `${prefix}/`, `${prefix}0`);
        return `(LOWER(${tagExpr}) = ? OR (LOWER(${tagExpr}) >= ? AND LOWER(${tagExpr}) < ?))`;
      })
      .join(" OR ");

  if (ctx.profile === "replica") {
    const predSql = buildPredSql("lrt.tag_key");
    where.push(
      `EXISTS (SELECT 1 FROM local_replica_tags lrt WHERE lrt.entity_type = ${ctx.entityTypeExpr} AND lrt.entity_id = ${ctx.idCol} AND (${predSql}))`,
    );
    return;
  }
  if (!workspaceId) {
    throw new InkadeError("VALIDATION_ERROR", "Server query profile requires scopeFilter.workspaceId");
  }
  params.push(workspaceId);
  const predSql = buildPredSql("et.tag_key");
  where.push(
    `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ? AND et.entity_type = ${ctx.entityTypeExpr} AND et.entity_id = ${ctx.idCol} AND et.deleted_at IS NULL AND (${predSql}))`,
  );
}

function appendVisibilityClause(
  ctx: TableBindingContext,
  where: string[],
  params: SqlBindParam[],
  ast: ObjectQueryAST,
  scope: ObjectQueryScopeFilter,
): boolean {
  const baseAllowed: DocumentVisibility[] =
    scope.allowedVisibilities !== undefined
      ? [...scope.allowedVisibilities]
      : ["user", "system_hidden"];
  const effective = ast.includeSystem ? baseAllowed : baseAllowed.filter((v) => v === DOCUMENT_VISIBILITIES.byKey.User);
  if (effective.length === 0) return false;
  if (!ctx.visibilityCol) {
    return effective.includes(DOCUMENT_VISIBILITIES.byKey.User);
  }
  if (effective.length === 1 && effective[0]) {
    where.push(`${ctx.visibilityCol} = ?`);
    params.push(effective[0]);
    return true;
  }
  where.push(`${ctx.visibilityCol} IN (${effective.map(() => "?").join(", ")})`);
  params.push(...effective);
  return true;
}

const REPLICA_WILDCARD_OBJECT_TYPE_SQL_LIST =
  "'document', 'task', 'project', 'space', 'outline_node'";

function appendEntityTypeClause(
  ctx: TableBindingContext,
  where: string[],
  params: SqlBindParam[],
  effectiveTypes: readonly EntityTypePattern[],
): boolean {
  if (!ctx.entityTypeIsColumn) {
    const fixedType = ctx.targetTable === "documents" ? "document" : "task";
    return effectiveTypes.some((pat) => matchesEntityTypePattern(fixedType, pat));
  }
  if (effectiveTypes.includes("*")) {
    if (ctx.profile === "replica") {
      where.push(
        `(${ctx.entityTypeExpr} IN (${REPLICA_WILDCARD_OBJECT_TYPE_SQL_LIST}) OR (${ctx.entityTypeExpr} >= '${CUSTOM_TYPE_RANGE_LOWER}' AND ${ctx.entityTypeExpr} < '${CUSTOM_TYPE_RANGE_UPPER}'))`,
      );
    }
    return true;
  }
  const exact: string[] = [];
  let hasCustomWildcard = false;
  for (const pat of effectiveTypes) {
    if (pat === "custom:*") hasCustomWildcard = true;
    else exact.push(pat);
  }
  const branches: string[] = [];
  if (exact.length > 0) {
    if (exact.length === 1 && exact[0]) {
      branches.push(`${ctx.entityTypeExpr} = ?`);
      params.push(exact[0]);
    } else {
      branches.push(`${ctx.entityTypeExpr} IN (${exact.map(() => "?").join(", ")})`);
      params.push(...exact);
    }
  }
  if (hasCustomWildcard) {
    branches.push(
      `(${ctx.entityTypeExpr} >= '${CUSTOM_TYPE_RANGE_LOWER}' AND ${ctx.entityTypeExpr} < '${CUSTOM_TYPE_RANGE_UPPER}')`,
    );
  }
  if (branches.length === 0) return false;
  where.push(branches.length === 1 && branches[0] ? branches[0] : `(${branches.join(" OR ")})`);
  return true;
}

function appendTrustTierScopeClauses(
  ctx: TableBindingContext,
  where: string[],
  params: SqlBindParam[],
  ast: ObjectQueryAST,
  scope: ObjectQueryScopeFilter,
): boolean {
  if (scope.allowedTrustTiers !== undefined) {
    if (scope.allowedTrustTiers.length === 0) return false;
    const placeholders = scope.allowedTrustTiers.map(() => "?").join(", ");
    if (ctx.entityTypeIsColumn) {
      where.push(
        `((${ctx.entityTypeExpr} NOT IN (${TRUST_TIER_ENTITY_TYPE_SQL_LIST}) AND NOT (${ctx.entityTypeExpr} >= '${CUSTOM_TYPE_RANGE_LOWER}' AND ${ctx.entityTypeExpr} < '${CUSTOM_TYPE_RANGE_UPPER}')) OR e.trust_tier IN (${placeholders}))`,
      );
    } else {
      where.push(`e.trust_tier IN (${placeholders})`);
    }
    params.push(...scope.allowedTrustTiers);
  }
  if (ast.trustTiers !== undefined) {
    if (ast.trustTiers.length === 0) return false;
    if (ast.trustTiers.length === 1 && ast.trustTiers[0]) {
      where.push("e.trust_tier = ?");
      params.push(ast.trustTiers[0]);
    } else {
      where.push(`e.trust_tier IN (${ast.trustTiers.map(() => "?").join(", ")})`);
      params.push(...ast.trustTiers);
    }
  }
  return true;
}

function buildOrderAndKeysetSql(
  ctx: TableBindingContext,
  effectiveSort: readonly ObjectQuerySortClause[],
  cursorRaw: string | undefined,
  params: SqlBindParam[],
): { readonly orderBySql: string; readonly keysetSql: string | null } {
  const orderParts: string[] = [];
  const keySpecs: {
    readonly expr: string;
    readonly field: ObjectQuerySortField | "id";
    readonly dir: "asc" | "desc";
    readonly nullable: boolean;
    readonly value?: QueryCursorValue;
  }[] = [];

  for (const clause of effectiveSort) {
    if (!isAllowedSortField(clause.field)) {
      throw new InkadeError("VALIDATION_ERROR", `Disallowed sort field "${String(clause.field)}"`);
    }
    const expr = resolveScalarColumnExpr(ctx, clause.field);
    const nullable = isSortFieldNullable(ctx, clause.field);
    const dirSql = clause.dir === SORT_DIRECTIONS.byKey.Asc ? "ASC" : "DESC";
    if (nullable) {
      orderParts.push(`(${expr} IS NULL) ASC`, `${expr} ${dirSql}`);
    } else {
      orderParts.push(`${expr} ${dirSql}`);
    }
    keySpecs.push({ expr, field: clause.field, dir: clause.dir, nullable });
  }

  const lastSort = effectiveSort[effectiveSort.length - 1];
  if (!lastSort || lastSort.field !== OBJECT_QUERY_SORT_FIELDS.byKey.Id) {
    orderParts.push(`${ctx.idCol} ASC`);
    keySpecs.push({
      expr: ctx.idCol,
      field: OBJECT_QUERY_SORT_FIELDS.byKey.Id,
      dir: SORT_DIRECTIONS.byKey.Asc,
      nullable: false,
    });
  }

  let keysetSql: string | null = null;
  if (cursorRaw !== undefined) {
    const cursor = decodeObjectQueryCursor(cursorRaw);
    const sortMatches =
      cursor.sort.length === effectiveSort.length &&
      cursor.sort.every(
        (item, idx) =>
          item.field === effectiveSort[idx]?.field && item.dir === effectiveSort[idx]?.dir,
      );
    if (!sortMatches) {
      throw new InkadeError("VALIDATION_ERROR", "Cursor sort metadata does not match query sort");
    }

    const disjuncts: string[] = [];
    for (let i = 0; i < keySpecs.length; i += 1) {
      const k = keySpecs[i];
      if (!k) continue;
      const cursorVal: QueryCursorValue =
        i < cursor.values.length ? (cursor.values[i] ?? null) : cursor.id;

      const conjuncts: string[] = [];
      for (let j = 0; j < i; j += 1) {
        const prev = keySpecs[j];
        if (!prev) continue;
        const prevVal: QueryCursorValue =
          j < cursor.values.length ? (cursor.values[j] ?? null) : cursor.id;
        if (prevVal === null) {
          conjuncts.push(`${prev.expr} IS NULL`);
        } else {
          conjuncts.push(`${prev.expr} = ?`);
          params.push(toCursorSqlParam(prev.field, prevVal));
        }
      }

      const op = k.dir === SORT_DIRECTIONS.byKey.Asc ? ">" : "<";
      if (cursorVal === null) {
        conjuncts.push("0 = 1");
      } else if (k.nullable) {
        conjuncts.push(`(${k.expr} ${op} ? OR ${k.expr} IS NULL)`);
        params.push(toCursorSqlParam(k.field, cursorVal));
      } else {
        conjuncts.push(`${k.expr} ${op} ?`);
        params.push(toCursorSqlParam(k.field, cursorVal));
      }

      disjuncts.push(conjuncts.length === 1 && conjuncts[0] ? conjuncts[0] : `(${conjuncts.join(" AND ")})`);
    }
    keysetSql = `(${disjuncts.join(" OR ")})`;
  }

  return { orderBySql: orderParts.join(", "), keysetSql };
}

function buildFailClosedResult(
  profile: ObjectQueryProfile,
  ast: ObjectQueryAST,
  effectiveSort: readonly ObjectQuerySortClause[],
): CompiledObjectQuery {
  const fromTable = profile === "replica" ? "local_replica_entities e" : "objects e";
  const selectCols = profile === "replica" ? REPLICA_SELECT_COLS : OBJECTS_SELECT_COLS;
  return {
    sql: `SELECT ${selectCols} FROM ${fromTable} WHERE 0 = 1 LIMIT 0`,
    countSql: `SELECT COUNT(*) AS total FROM ${fromTable} WHERE 0 = 1`,
    params: [],
    countParams: [],
    limit: ast.limit,
    effectiveSort,
    isEmpty: true,
    profile,
    targetTable: profile === "replica" ? "replica" : "objects",
    requiredJoins: [],
  };
}

function appendStringListPredicate(
  col: string,
  values: readonly string[],
  whereClauses: string[],
  params: SqlBindParam[],
): void {
  if (values.length === 1 && values[0] !== undefined) {
    whereClauses.push(`${col} = ?`);
    params.push(values[0]);
    return;
  }
  whereClauses.push(`${col} IN (${values.map(() => "?").join(", ")})`);
  params.push(...values);
}

interface PreparedCompileScope {
  readonly failClosed: boolean;
  readonly ast: ObjectQueryAST;
  readonly scopeFilter: ObjectQueryScopeFilter;
  readonly effectiveSort: readonly ObjectQuerySortClause[];
  readonly effectiveTypes: readonly EntityTypePattern[];
  readonly effectiveSpaceIds: readonly string[] | undefined;
}

function validateCursorMatchesSort(
  cursorStr: string | undefined,
  effectiveSort: readonly ObjectQuerySortClause[],
): void {
  if (cursorStr === undefined) return;
  const parsedCursor = decodeObjectQueryCursor(cursorStr);
  const sortMatches =
    parsedCursor.sort.length === effectiveSort.length &&
    parsedCursor.sort.every(
      (item, idx) => item.field === effectiveSort[idx]?.field && item.dir === effectiveSort[idx]?.dir,
    );
  if (!sortMatches) {
    throw new InkadeError("VALIDATION_ERROR", "Cursor sort metadata does not match query sort");
  }
}

function prepareCompileScope(
  rawAst: ObjectQueryAST,
  rawScopeFilter: ObjectQueryScopeFilter,
  profile: ObjectQueryProfile,
  options?: CompileObjectQueryOptions,
): PreparedCompileScope {
  if (profile !== "server" && profile !== "replica") {
    throw new InkadeError("VALIDATION_ERROR", `Unsupported query compilation profile: "${String(profile)}"`);
  }
  const ast = parseObjectQueryAst(rawAst);
  const scopeFilter = parseObjectQueryScopeFilter(rawScopeFilter);
  const hasWorkspaceId = Boolean(scopeFilter.workspaceId && scopeFilter.workspaceId.trim().length > 0);
  const hasFtsQuery = ast.q !== undefined && ast.q.trim().length > 0;
  if (profile === "server" && !hasWorkspaceId && !hasFtsQuery) {
    throw new InkadeError("VALIDATION_ERROR", 'Server profile requires a non-empty "scopeFilter.workspaceId"');
  }
  if (hasFtsQuery && options?.supportsFts === false) {
    throw new InkadeError("VALIDATION_ERROR", 'Full-text query "q" is not supported on this backend');
  }
  const effectiveSort: readonly ObjectQuerySortClause[] =
    ast.sort && ast.sort.length > 0
      ? ast.sort
      : [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.UpdatedAt, dir: SORT_DIRECTIONS.byKey.Desc }];
  validateCursorMatchesSort(ast.cursor, effectiveSort);
  if ((profile === "server" && !hasWorkspaceId) || hasEmptyScopeOrAstAllowSlice(ast, scopeFilter)) {
    return { failClosed: true, ast, scopeFilter, effectiveSort, effectiveTypes: [], effectiveSpaceIds: undefined };
  }
  const effectiveTypes =
    scopeFilter.allowedEntityTypes !== undefined
      ? intersectEntityTypePatterns(ast.entityTypes, scopeFilter.allowedEntityTypes)
      : [...ast.entityTypes];
  const effectiveSpaceIds = intersectStrings(ast.spaceIds, scopeFilter.spaceIds);
  const failClosed = effectiveTypes.length === 0 || (effectiveSpaceIds !== undefined && effectiveSpaceIds.length === 0);
  return { failClosed, ast, scopeFilter, effectiveSort, effectiveTypes, effectiveSpaceIds };
}

function appendPrimaryWhereClauses(
  ctx: TableBindingContext,
  prepared: PreparedCompileScope,
  profile: ObjectQueryProfile,
  whereClauses: string[],
  params: SqlBindParam[],
): boolean {
  const { ast, scopeFilter, effectiveTypes, effectiveSpaceIds } = prepared;
  if (profile === "server" && scopeFilter.workspaceId) {
    whereClauses.push("e.workspace_id = ?");
    params.push(scopeFilter.workspaceId);
  }
  if (ctx.deletedAtNullRequired) whereClauses.push("e.deleted_at IS NULL");
  if (!appendEntityTypeClause(ctx, whereClauses, params, effectiveTypes)) return false;
  if (ast.trashedOnly) {
    whereClauses.push("e.trashed_at IS NOT NULL");
  } else if (!ast.includeTrashed) {
    whereClauses.push("e.trashed_at IS NULL");
  }
  if (!appendVisibilityClause(ctx, whereClauses, params, ast, scopeFilter)) return false;
  if (effectiveSpaceIds !== undefined) appendStringListPredicate("e.space_id", effectiveSpaceIds, whereClauses, params);
  if (ast.parentId !== undefined) {
    const parentCol = resolveScalarColumnExpr(ctx, "parent_id");
    if (ast.parentId === null) whereClauses.push(`${parentCol} IS NULL`);
    else {
      whereClauses.push(`${parentCol} = ?`);
      params.push(ast.parentId);
    }
  }
  if (scopeFilter.entitySubtypes !== undefined) {
    if (!ctx.subtypeCol) return false;
    appendStringListPredicate(ctx.subtypeCol, scopeFilter.entitySubtypes, whereClauses, params);
  }
  return appendTrustTierScopeClauses(ctx, whereClauses, params, ast, scopeFilter);
}

interface ServerFtsCteClause {
  readonly cteSql: string;
  readonly fromSql: string;
  readonly params: readonly SqlBindParam[];
}

function formatMaterializedCte(name: string, bodySql: string): string {
  return `${name} AS MATERIALIZED (${bodySql})`;
}

function buildServerFtsCteClause(
  ctx: TableBindingContext,
  workspaceId: string,
  ftsExpr: string,
): ServerFtsCteClause {
  const basePrefix = `${ctx.targetTable} e`;
  const trailingJoinsSql = ctx.fromSql.slice(basePrefix.length);
  if (ctx.targetTable === "documents") {
    const idsBody =
      "SELECT DISTINCT CASE WHEN entity_type = 'outline_node' THEN scope_root_id ELSE entity_id END AS target_id FROM search_fts WHERE workspace_id = ? AND entity_type IN ('document', 'outline_node') AND search_fts MATCH ?";
    return {
      cteSql: `WITH ${formatMaterializedCte("fts_ids", idsBody)} `,
      fromSql: `fts_ids f CROSS JOIN documents e ON e.id = f.target_id${trailingJoinsSql}`,
      params: [workspaceId, ftsExpr],
    };
  }
  if (ctx.targetTable === "tasks") {
    const idsBody =
      "SELECT DISTINCT entity_id AS target_id FROM search_fts WHERE workspace_id = ? AND entity_type = 'task' AND search_fts MATCH ?";
    return {
      cteSql: `WITH ${formatMaterializedCte("fts_ids", idsBody)} `,
      fromSql: `fts_ids f CROSS JOIN tasks e ON e.id = f.target_id${trailingJoinsSql}`,
      params: [workspaceId, ftsExpr],
    };
  }
  const rawBody =
    "SELECT entity_type, entity_id, scope_root_id FROM search_fts WHERE workspace_id = ? AND search_fts MATCH ?";
  const idsBody =
    "SELECT entity_type AS target_type, entity_id AS target_id FROM fts_raw UNION SELECT 'document' AS target_type, scope_root_id AS target_id FROM fts_raw WHERE entity_type = 'outline_node'";
  return {
    cteSql: `WITH ${formatMaterializedCte("fts_raw", rawBody)}, ${formatMaterializedCte("fts_ids", idsBody)} `,
    fromSql: `fts_ids f CROSS JOIN objects e ON e.type_id = f.target_type AND e.id = f.target_id${trailingJoinsSql}`,
    params: [workspaceId, ftsExpr],
  };
}

function appendTagFtsAndFilterClauses(
  ctx: TableBindingContext,
  ast: ObjectQueryAST,
  scopeFilter: ObjectQueryScopeFilter,
  profile: ObjectQueryProfile,
  options: CompileObjectQueryOptions | undefined,
  whereClauses: string[],
  params: SqlBindParam[],
): { readonly ok: boolean; readonly ftsCte: ServerFtsCteClause | null } {
  if (scopeFilter.tagAllowlist !== undefined) {
    appendTagExistsClause(ctx, whereClauses, params, scopeFilter.workspaceId, scopeFilter.tagAllowlist);
  }
  if (ast.tags !== undefined) {
    if (ast.tagMode === "all") {
      const cleanTags = normalizeQueryTags(ast.tags);
      if (cleanTags.length === 0) return { ok: false, ftsCte: null };
      for (const singleTag of cleanTags) {
        appendTagExistsClause(ctx, whereClauses, params, scopeFilter.workspaceId, [singleTag]);
      }
    } else {
      appendTagExistsClause(ctx, whereClauses, params, scopeFilter.workspaceId, ast.tags);
    }
  }
  if (ast.tagGroups !== undefined) {
    for (const group of ast.tagGroups) {
      appendTagExistsClause(ctx, whereClauses, params, scopeFilter.workspaceId, group);
    }
  }
  if (ast.tagPrefixes !== undefined) {
    if (ast.tagMode === "all") {
      const cleanPrefixes = normalizeQueryTagPrefixes(ast.tagPrefixes);
      if (cleanPrefixes.length === 0) return { ok: false, ftsCte: null };
      for (const singlePrefix of cleanPrefixes) {
        appendTagPrefixExistsClause(ctx, whereClauses, params, scopeFilter.workspaceId, [singlePrefix]);
      }
    } else {
      appendTagPrefixExistsClause(ctx, whereClauses, params, scopeFilter.workspaceId, ast.tagPrefixes);
    }
  }
  if (ast.excludeTags !== undefined && ast.excludeTags.length > 0) {
    appendTagExistsClause(ctx, whereClauses, params, scopeFilter.workspaceId, ast.excludeTags, true);
  }
  let ftsCte: ServerFtsCteClause | null = null;
  if (ast.q !== undefined && ast.q.trim().length > 0) {
    const ftsExpr = options?.buildFtsMatchExpr ? options.buildFtsMatchExpr(ast.q) : buildFtsMatchQuery(ast.q);
    if (!ftsExpr) return { ok: false, ftsCte: null };
    if (profile === "replica") {
      whereClauses.push(`EXISTS (SELECT 1 FROM local_replica_fts WHERE local_replica_fts.doc_id = ${ctx.idCol} AND local_replica_fts MATCH ?)`);
      params.push(ftsExpr);
    } else {
      if (!scopeFilter.workspaceId) return { ok: false, ftsCte: null };
      const workspaceId = scopeFilter.workspaceId.trim();
      if (!workspaceId) return { ok: false, ftsCte: null };
      ftsCte = buildServerFtsCteClause(ctx, workspaceId, ftsExpr);
    }
  }
  for (const clause of ast.filters ?? []) {
    whereClauses.push(compileFilterClause(ctx, clause, scopeFilter.workspaceId, params));
  }
  return { ok: true, ftsCte };
}

export function compileObjectQueryToSql(
  rawAst: ObjectQueryAST,
  rawScopeFilter: ObjectQueryScopeFilter,
  profile: ObjectQueryProfile,
  options?: CompileObjectQueryOptions,
): CompiledObjectQuery {
  const prepared = prepareCompileScope(rawAst, rawScopeFilter, profile, options);
  const { ast, scopeFilter, effectiveSort, effectiveTypes } = prepared;
  const ctx =
    prepared.failClosed
      ? null
      : resolveTableContext(profile, effectiveTypes, ast, scopeFilter, effectiveSort);
  const whereClauses: string[] = [];
  const params: SqlBindParam[] = [];
  if (!ctx || !appendPrimaryWhereClauses(ctx, prepared, profile, whereClauses, params)) {
    return buildFailClosedResult(profile, ast, effectiveSort);
  }
  const tail = appendTagFtsAndFilterClauses(ctx, ast, scopeFilter, profile, options, whereClauses, params);
  if (!tail.ok) {
    return buildFailClosedResult(profile, ast, effectiveSort);
  }
  const ctePrefix = tail.ftsCte ? tail.ftsCte.cteSql : "";
  const fromSql = tail.ftsCte ? tail.ftsCte.fromSql : ctx.fromSql;
  const cteParams = tail.ftsCte ? tail.ftsCte.params : [];
  const baseWhereSql = whereClauses.length > 0 ? whereClauses.join(" AND ") : "1 = 1";
  const countParams = [...cteParams, ...params];
  const countSql = `${ctePrefix}SELECT COUNT(*) AS total FROM ${fromSql} WHERE ${baseWhereSql}`;
  const queryParams = [...cteParams, ...params];
  const { orderBySql, keysetSql } = buildOrderAndKeysetSql(ctx, effectiveSort, ast.cursor, queryParams);
  const fullWhereSql = keysetSql ? `${baseWhereSql} AND ${keysetSql}` : baseWhereSql;
  queryParams.push(ast.limit + (options?.overfetchOne ? 1 : 0));
  return {
    sql: `${ctePrefix}SELECT ${ctx.selectColsSql} FROM ${fromSql} WHERE ${fullWhereSql} ORDER BY ${orderBySql} LIMIT ?`,
    countSql,
    params: queryParams,
    countParams,
    limit: ast.limit,
    effectiveSort,
    isEmpty: false,
    profile,
    targetTable: ctx.targetTable,
    requiredJoins: ctx.requiredJoins,
  };
}
