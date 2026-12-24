import { InkadeError } from "../errors.ts";
import type {
  ObjectQueryFilterClause,
  ObjectQueryFilterLeaf,
  ObjectQueryScalarField,
  ObjectQuerySearchSubqueryField,
  QueryScalarPrimitive,
} from "./ast.ts";
import {
  inferPropertyValueColumnKind,
  isQueryScalarArray,
  isScalarFilterField,
  isSearchSubqueryField,
  OBJECT_QUERY_SEARCH_SUBQUERY_FIELDS,
  parsePropertyFilterField,
} from "./ast.ts";
import {
  MAX_IN_OPERATOR_PARAMS,
  QUERY_FILTER_OPERATORS,
  type QueryFilterOperator,
} from "./operator-matrix.ts";

export type ObjectQueryProfile = "server" | "replica";
export type QueryTargetTableKind = "objects" | "documents" | "tasks" | "replica";
export type SqlBindParam = string | number;

export interface TableBindingContext {
  readonly profile: ObjectQueryProfile;
  readonly targetTable: QueryTargetTableKind;
  readonly idCol: string;
  readonly entityTypeExpr: string;
  readonly entityTypeIsColumn: boolean;
  readonly subtypeCol: string | null;
  readonly visibilityCol: string | null;
  readonly deletedAtNullRequired: boolean;
  readonly fromSql: string;
  readonly requiredJoins: readonly ("tasks" | "documents" | "objects")[];
  readonly selectColsSql: string;
}

export const DOCUMENT_ONLY_SCALAR_FIELDS: ReadonlySet<ObjectQueryScalarField> = new Set([
  "kind",
  "doc_status",
  "pinned",
  "unread_agent_update",
  "daily_date",
]);

export const TASK_ONLY_SCALAR_FIELDS: ReadonlySet<ObjectQueryScalarField> = new Set([
  "status_id",
  "project_id",
  "milestone_id",
  "parent_task_id",
  "assignee_id",
  "delegated_binding_id",
  "priority",
  "scheduled_date",
  "scheduled_end_date",
  "due_date",
  "order_key",
  "completed_at",
  "canceled_at",
  "source_kind",
  "task_key",
  "description_text",
]);

const NON_NULL_SCALAR_FIELDS: ReadonlySet<ObjectQueryScalarField> = new Set([
  "id",
  "type_id",
  "title",
  "trust_tier",
  "visibility",
  "created_at",
  "updated_at",
]);

const BOOLEAN_SCALAR_FIELDS: ReadonlySet<ObjectQueryScalarField> = new Set([
  "pinned",
  "unread_agent_update",
]);

const PROPERTY_SQL_OPS: Readonly<
  Record<Exclude<Exclude<QueryFilterOperator, "in">, "contains">, string>
> = {
  eq: "=",
  neq: "=",
  gt: ">",
  gte: ">=",
  lt: "<",
  lte: "<=",
};

function escapeLikePattern(raw: string): string {
  return raw.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function toContainsLikeParam(raw: string): string {
  return `%${escapeLikePattern(raw.toLowerCase())}%`;
}

function toSqlBindValue(field: ObjectQueryScalarField, value: QueryScalarPrimitive): SqlBindParam {
  if (typeof value === "boolean") {
    return value ? 1 : 0;
  }
  if (BOOLEAN_SCALAR_FIELDS.has(field) && typeof value === "string") {
    return value === "true" || value === "1" ? 1 : 0;
  }
  return value;
}

function isScalarPrimitiveValue(v: unknown): v is QueryScalarPrimitive {
  return typeof v === "string" || typeof v === "number" || typeof v === "boolean";
}

function toPropertyNumInt(val: QueryScalarPrimitive): number {
  if (typeof val === "number" && Number.isFinite(val)) {
    return Math.round(val * 10000);
  }
  if (typeof val === "string") {
    const parsed = Number(val);
    if (Number.isFinite(parsed)) return Math.round(parsed * 10000);
  }
  throw new InkadeError("VALIDATION_ERROR", "Numeric property filter value must be a finite number");
}

export function resolveScalarColumnExpr(
  ctx: TableBindingContext,
  field: ObjectQueryScalarField,
): string {
  if (ctx.targetTable === "replica") {
    if (field === "id") return "e.entity_id";
    if (field === "type_id") return "e.entity_type";
    if (field === "pinned") return "COALESCE(e.pinned, 0)";
    return `e.${field}`;
  }
  if (ctx.targetTable === "documents") {
    if (field === "type_id") return "'document'";
    if (field === "parent_id") return "o_sat.parent_id";
    if (field === "summary") return "e.excerpt";
    if (TASK_ONLY_SCALAR_FIELDS.has(field)) {
      throw new InkadeError("VALIDATION_ERROR", `Field "${field}" is not valid on document queries`);
    }
    return `e.${field}`;
  }
  if (ctx.targetTable === "tasks") {
    if (field === "type_id") return "'task'";
    if (field === "parent_id") return "o_sat.parent_id";
    if (field === "summary") return "o_sat.summary";
    if (field === "visibility") return "'user'";
    if (DOCUMENT_ONLY_SCALAR_FIELDS.has(field)) {
      throw new InkadeError("VALIDATION_ERROR", `Field "${field}" is not valid on task queries`);
    }
    return `e.${field}`;
  }
  if (DOCUMENT_ONLY_SCALAR_FIELDS.has(field)) {
    return field === "pinned" ? "COALESCE(d_sat.pinned, 0)" : `d_sat.${field}`;
  }
  if (TASK_ONLY_SCALAR_FIELDS.has(field)) {
    return `t_sat.${field}`;
  }
  return `e.${field}`;
}

function compileScalarLeaf(
  ctx: TableBindingContext,
  leaf: ObjectQueryFilterLeaf,
  field: ObjectQueryScalarField,
  params: SqlBindParam[],
): string {
  const col = resolveScalarColumnExpr(ctx, field);
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Eq) {
    if (leaf.value === null) return `${col} IS NULL`;
    if (!isScalarPrimitiveValue(leaf.value)) {
      throw new InkadeError("VALIDATION_ERROR", `Operator "eq" cannot receive an array on "${field}"`);
    }
    params.push(toSqlBindValue(field, leaf.value));
    return `${col} = ?`;
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Neq) {
    if (leaf.value === null) return `${col} IS NOT NULL`;
    if (!isScalarPrimitiveValue(leaf.value)) {
      throw new InkadeError("VALIDATION_ERROR", `Operator "neq" cannot receive an array on "${field}"`);
    }
    params.push(toSqlBindValue(field, leaf.value));
    return NON_NULL_SCALAR_FIELDS.has(field) ? `${col} != ?` : `(${col} IS NULL OR ${col} != ?)`;
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.In) {
    if (!isQueryScalarArray(leaf.value) || leaf.value.length > MAX_IN_OPERATOR_PARAMS) {
      throw new InkadeError("VALIDATION_ERROR", `Invalid "in" parameter list on "${field}"`);
    }
    if (leaf.value.length === 0) return "0 = 1";
    for (const item of leaf.value) {
      params.push(toSqlBindValue(field, item));
    }
    return `${col} IN (${leaf.value.map(() => "?").join(", ")})`;
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Contains) {
    if (typeof leaf.value !== "string") {
      throw new InkadeError("VALIDATION_ERROR", `Operator "contains" requires string on "${field}"`);
    }
    params.push(toContainsLikeParam(leaf.value));
    return `LOWER(${col}) LIKE ? ESCAPE '\\'`;
  }
  if (typeof leaf.value !== "string" && typeof leaf.value !== "number") {
    throw new InkadeError("VALIDATION_ERROR", `Range operator "${leaf.op}" requires scalar on "${field}"`);
  }
  const sqlOp = PROPERTY_SQL_OPS[leaf.op];
  params.push(toSqlBindValue(field, leaf.value));
  return `${col} ${sqlOp} ?`;
}

function buildPropertyValueComparison(
  leaf: ObjectQueryFilterLeaf,
  params: SqlBindParam[],
): string {
  const kind = inferPropertyValueColumnKind(leaf);
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Contains) {
    if (typeof leaf.value !== "string") {
      throw new InkadeError("VALIDATION_ERROR", 'Property "contains" requires a string');
    }
    params.push(toContainsLikeParam(leaf.value));
    return "LOWER(pi.value_text) LIKE ? ESCAPE '\\'";
  }
  if (leaf.op === QUERY_FILTER_OPERATORS.byKey.In) {
    if (!isQueryScalarArray(leaf.value)) {
      throw new InkadeError("VALIDATION_ERROR", 'Property "in" requires an array');
    }
    if (leaf.value.length === 0) return "0 = 1";
    const placeholders = leaf.value.map(() => "?").join(", ");
    if (kind === "number") {
      for (const v of leaf.value) params.push(toPropertyNumInt(v));
      return `pi.value_num_int IN (${placeholders})`;
    }
    if (kind === "bool") {
      for (const v of leaf.value) params.push(v === true || v === "true" || v === 1 ? 1 : 0);
      return `pi.value_bool IN (${placeholders})`;
    }
    if (kind === "date") {
      for (const v of leaf.value) params.push(String(v));
      return `pi.value_date IN (${placeholders})`;
    }
    if (kind === "any_date_or_text") {
      const strs = leaf.value.map((v) => String(v));
      params.push(...strs, ...strs);
      return `(pi.value_date IN (${placeholders}) OR pi.value_text IN (${placeholders}))`;
    }
    for (const v of leaf.value) params.push(String(v));
    return `pi.value_text IN (${placeholders})`;
  }

  const raw = leaf.value;
  if (!isScalarPrimitiveValue(raw)) {
    throw new InkadeError("VALIDATION_ERROR", "Unexpected null/array property filter value");
  }
  const sqlOp = PROPERTY_SQL_OPS[leaf.op];
  if (kind === "number") {
    params.push(toPropertyNumInt(raw));
    return `pi.value_num_int ${sqlOp} ?`;
  }
  if (kind === "bool") {
    params.push(raw === true || raw === "true" || raw === 1 ? 1 : 0);
    return `pi.value_bool ${sqlOp} ?`;
  }
  if (kind === "date") {
    params.push(String(raw));
    return `pi.value_date ${sqlOp} ?`;
  }
  if (kind === "any_date_or_text") {
    const str = String(raw);
    params.push(str, str);
    return `(pi.value_date ${sqlOp} ? OR pi.value_text ${sqlOp} ?)`;
  }
  params.push(String(raw));
  return `pi.value_text ${sqlOp} ?`;
}

function compilePropertyLeaf(
  ctx: TableBindingContext,
  leaf: ObjectQueryFilterLeaf,
  fieldKey: string,
  workspaceId: string | undefined,
  params: SqlBindParam[],
): string {
  const tableName =
    ctx.profile === "replica" ? "local_replica_property_index" : "entity_property_index";
  const corrParts: string[] = [];
  if (ctx.profile === "server") {
    if (!workspaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Server profile requires scopeFilter.workspaceId");
    }
    corrParts.push("pi.workspace_id = ?");
    params.push(workspaceId);
  }
  corrParts.push(`pi.entity_type = ${ctx.entityTypeExpr}`);
  corrParts.push(`pi.entity_id = ${ctx.idCol}`);
  corrParts.push("pi.field_key = ?");
  params.push(fieldKey);
  const corrSql = corrParts.join(" AND ");

  if (leaf.value === null) {
    if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Eq) return `NOT EXISTS (SELECT 1 FROM ${tableName} pi WHERE ${corrSql})`;
    if (leaf.op === QUERY_FILTER_OPERATORS.byKey.Neq) return `EXISTS (SELECT 1 FROM ${tableName} pi WHERE ${corrSql})`;
    throw new InkadeError("VALIDATION_ERROR", `Operator "${leaf.op}" cannot accept null`);
  }

  const valueSql = buildPropertyValueComparison(leaf, params);
  const existsSql = `EXISTS (SELECT 1 FROM ${tableName} pi WHERE ${corrSql} AND ${valueSql})`;
  return leaf.op === QUERY_FILTER_OPERATORS.byKey.Neq ? `NOT ${existsSql}` : existsSql;
}

function compileSearchSubqueryLeaf(
  ctx: TableBindingContext,
  leaf: ObjectQueryFilterLeaf,
  field: ObjectQuerySearchSubqueryField,
  workspaceId: string | undefined,
  params: SqlBindParam[],
): string {
  if (leaf.op !== QUERY_FILTER_OPERATORS.byKey.Contains || typeof leaf.value !== "string") {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Search subquery field "${field}" requires operator "contains" with a string value`,
    );
  }
  const likeParam = toContainsLikeParam(leaf.value);
  if (field === OBJECT_QUERY_SEARCH_SUBQUERY_FIELDS.byKey.TagKey) {
    if (ctx.profile === "replica") {
      params.push(likeParam);
      return `EXISTS (SELECT 1 FROM local_replica_tags lrt WHERE lrt.entity_type = ${ctx.entityTypeExpr} AND lrt.entity_id = ${ctx.idCol} AND LOWER(lrt.tag_key) LIKE ? ESCAPE '\\')`;
    }
    if (!workspaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Server profile requires scopeFilter.workspaceId");
    }
    params.push(workspaceId, likeParam);
    return `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ? AND et.entity_type = ${ctx.entityTypeExpr} AND et.entity_id = ${ctx.idCol} AND et.deleted_at IS NULL AND LOWER(et.tag_key) LIKE ? ESCAPE '\\')`;
  }
  if (field === OBJECT_QUERY_SEARCH_SUBQUERY_FIELDS.byKey.ProjectName) {
    const projectIdCol = resolveScalarColumnExpr(ctx, "project_id");
    if (ctx.profile === "replica") {
      params.push(likeParam);
      return `EXISTS (SELECT 1 FROM local_replica_entities p_sub WHERE p_sub.entity_type = 'project' AND p_sub.entity_id = ${projectIdCol} AND LOWER(COALESCE(p_sub.title, '')) LIKE ? ESCAPE '\\')`;
    }
    if (!workspaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Server profile requires scopeFilter.workspaceId");
    }
    params.push(workspaceId, likeParam);
    return `EXISTS (SELECT 1 FROM projects p_sub WHERE p_sub.workspace_id = ? AND p_sub.id = ${projectIdCol} AND LOWER(p_sub.name) LIKE ? ESCAPE '\\')`;
  }
  params.push(likeParam);
  if (ctx.profile === "replica") {
    return "LOWER(COALESCE(json_extract(e.data_json, '$.descriptionMarkdown'), e.description_text, '')) LIKE ? ESCAPE '\\'";
  }
  if (ctx.targetTable === "tasks") {
    return "LOWER(e.description_markdown) LIKE ? ESCAPE '\\'";
  }
  if (ctx.targetTable === "objects") {
    return "LOWER(t_sat.description_markdown) LIKE ? ESCAPE '\\'";
  }
  throw new InkadeError("VALIDATION_ERROR", 'Field "description_markdown" is not valid on document queries');
}

function compileLeafPredicate(
  ctx: TableBindingContext,
  leaf: ObjectQueryFilterLeaf,
  workspaceId: string | undefined,
  params: SqlBindParam[],
): string {
  if (isSearchSubqueryField(leaf.field)) {
    return compileSearchSubqueryLeaf(ctx, leaf, leaf.field, workspaceId, params);
  }
  if (isScalarFilterField(leaf.field)) {
    return compileScalarLeaf(ctx, leaf, leaf.field, params);
  }
  const propKey = parsePropertyFilterField(leaf.field);
  if (propKey !== null) {
    return compilePropertyLeaf(ctx, leaf, propKey, workspaceId, params);
  }
  throw new InkadeError("VALIDATION_ERROR", `Unknown filter field: "${leaf.field}"`);
}

export function compileFilterClause(
  ctx: TableBindingContext,
  clause: ObjectQueryFilterClause,
  workspaceId: string | undefined,
  params: SqlBindParam[],
): string {
  if ("or" in clause) {
    const parts = clause.or.map((branch) =>
      compileFilterClause(ctx, branch, workspaceId, params),
    );
    return parts.length === 1 && parts[0] ? parts[0] : `(${parts.join(" OR ")})`;
  }
  if ("and" in clause) {
    const parts = clause.and.map((branch) =>
      compileFilterClause(ctx, branch, workspaceId, params),
    );
    return parts.length === 1 && parts[0] ? parts[0] : `(${parts.join(" AND ")})`;
  }
  return compileLeafPredicate(ctx, clause, workspaceId, params);
}
