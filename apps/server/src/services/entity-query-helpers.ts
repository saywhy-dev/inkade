import {
  computeBoundCursorFingerprint,
  computeBoundCursorScopeHash,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  decodeBoundCursor,
  deduplicateTags,
  encodeBoundCursor,
  InkadeError,
  isPlainRecord,
  jsonRecordSchema,
  normalizeTagKey,
  parseJsonWithSchema,
  SORT_DIRECTIONS,
  TRUST_TIER_ENTITY_TYPES,
  type BoundCursorSortEntry,
  type ContentTrustTier,
  type EntityTypePattern,
  type OpenEntityType,
  type ProjectId,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { summarizeCollectionTrust } from "../lib/trust.ts";
import type { Principal } from "../types.ts";
import {
  assertScope,
  buildEntityScopePushdown,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  loadAuthorizedProject,
} from "./scope-guard.ts";

export interface EntityQueryDeps {
  readonly kernel: InkadeDbKernel;
}

type EntityScopePushdownFilter = ReturnType<typeof buildEntityScopePushdown>["filter"];
type EntitySortBy = "updatedAt" | "createdAt" | "title";
type EntitySortDir = "asc" | "desc";
type SqlCell = string | number | null;
type SqlRow = Readonly<Record<string, SqlCell>>;

export interface QueryEntitiesInput {
  readonly entityTypes?: readonly OpenEntityType[] | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly projectId?: ProjectId | undefined;
  readonly statusId?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly q?: string | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly propertyFilters?: Readonly<Record<string, unknown>> | undefined;
  readonly sortBy?: string | undefined;
  readonly sortDir?: "asc" | "desc" | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface QueryEntitiesResponse {
  readonly items: readonly Readonly<Record<string, unknown>>[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly untrustedDataNotice?: string | undefined;
}

interface EntityCursorPosition {
  readonly sortValue: string;
  readonly entityType: string;
  readonly id: string;
}

interface MergedEntityEntry {
  readonly sortValue: string;
  readonly entityType: string;
  readonly id: string;
  readonly item: Readonly<Record<string, unknown>>;
}

interface TypeSliceContext {
  readonly deps: EntityQueryDeps;
  readonly principal: Principal;
  readonly scope: EntityScopePushdownFilter;
  readonly input: QueryEntitiesInput;
  readonly tags: readonly string[];
  readonly propertyIds: ReadonlySet<string> | null;
  readonly sortBy: EntitySortBy;
  readonly sortDir: EntitySortDir;
  readonly cursor: EntityCursorPosition | null;
  readonly limitPlusOne: number;
}

const MAX_ENTITY_QUERY_LIMIT = 100;
const EXCERPT_MAX_CHARS = 240;
const QUERYABLE_ENTITY_TYPES: readonly OpenEntityType[] = [
  CORE_ENTITY_TYPES.byKey.Document,
  CORE_ENTITY_TYPES.byKey.Task,
  CORE_ENTITY_TYPES.byKey.Project,
  CORE_ENTITY_TYPES.byKey.EntityComment,
  CORE_ENTITY_TYPES.byKey.EntityLink,
];

function binaryCompare(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function escapeSqlLikePattern(raw: string): string {
  return `%${raw.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`;
}

function sqlText(value: SqlCell | undefined): string {
  return typeof value === "string" ? value : "";
}

function sqlOptText(value: SqlCell | undefined): string | null {
  return typeof value === "string" ? value : null;
}

function sqlNum(value: SqlCell | undefined): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function parseJsonRecord(value: SqlCell | undefined): Record<string, unknown> | null {
  return parseJsonWithSchema(typeof value === "string" ? value : null, jsonRecordSchema, null);
}

function buildBoundedExcerpt(
  rawPrefix: SqlCell | undefined,
  totalChars: number,
): { readonly excerpt: string; readonly chars: number; readonly truncated: boolean } {
  const safeChars = Number.isFinite(totalChars) ? Math.max(0, Math.trunc(totalChars)) : 0;
  const text = sqlText(rawPrefix);
  const truncated = safeChars > EXCERPT_MAX_CHARS || text.length > EXCERPT_MAX_CHARS;
  const excerpt = text.length > EXCERPT_MAX_CHARS ? text.slice(0, EXCERPT_MAX_CHARS) : text;
  return { excerpt, chars: safeChars, truncated };
}

function resolveSortBy(raw: string | undefined): EntitySortBy {
  if (raw === undefined || raw === "updatedAt" || raw === "updated_at") return "updatedAt";
  if (raw === "createdAt" || raw === "created_at") return "createdAt";
  if (raw === "title" || raw === "name") return "title";
  throw new InkadeError("VALIDATION_ERROR", `Unsupported entity query sortBy: "${raw}"`);
}

function normalizeFilterScalar(val: unknown): {
  readonly valueText?: string | undefined;
  readonly valueNumIntMin?: number | undefined;
  readonly valueNumIntMax?: number | undefined;
  readonly valueBool?: boolean | undefined;
} {
  if (typeof val === "boolean") return { valueBool: val };
  if (typeof val === "number" && Number.isFinite(val)) {
    const fixed = Math.round(val * 10000);
    return { valueNumIntMin: fixed, valueNumIntMax: fixed };
  }
  if (typeof val === "string") return { valueText: val };
  if (typeof val === "object" && val !== null && "value" in val) {
    return normalizeFilterScalar(val.value);
  }
  return {};
}

function summarizeTrustResponse(
  items: readonly Readonly<Record<string, unknown>>[],
): { readonly trustTier?: ContentTrustTier | undefined; readonly untrustedDataNotice?: string | undefined } {
  const trustItems: Array<{
    readonly trustTier: ContentTrustTier;
    readonly sourceMeta?: Record<string, unknown> | null | undefined;
  }> = [];
  for (const item of items) {
    const tier = CONTENT_TRUST_TIERS.values.find((t) => t === item.trustTier);
    if (!tier) continue;
    trustItems.push({
      trustTier: tier,
      ...(isPlainRecord(item.sourceMeta) ? { sourceMeta: item.sourceMeta } : {}),
    });
  }
  if (trustItems.length === 0) return {};
  const summary = summarizeCollectionTrust(trustItems);
  return {
    trustTier: summary.trustTier,
    ...(summary.untrustedDataNotice ? { untrustedDataNotice: summary.untrustedDataNotice } : {}),
  };
}

function appendKeysetClause(
  where: string[],
  params: Array<string | number>,
  colExpr: string,
  idExpr: string,
  entityType: string,
  sortDir: EntitySortDir,
  cursor: EntityCursorPosition | null,
): void {
  if (!cursor) return;
  const cmp = binaryCompare(entityType, cursor.entityType);
  const op = sortDir === SORT_DIRECTIONS.byKey.Asc ? ">" : "<";
  if (cmp === 0) {
    where.push(`(${colExpr} ${op} ? OR (${colExpr} = ? AND ${idExpr} > ?))`);
    params.push(cursor.sortValue, cursor.sortValue, cursor.id);
    return;
  }
  where.push(cmp > 0 ? `(${colExpr} ${op} ? OR ${colExpr} = ?)` : `${colExpr} ${op} ?`);
  params.push(cursor.sortValue);
  if (cmp > 0) params.push(cursor.sortValue);
}

function appendListScopeClauses(
  where: string[],
  params: Array<string | number>,
  cols: {
    readonly spaceId: string;
    readonly entityId: string;
    readonly entityTypeExpr: string;
    readonly trustTier?: string | undefined;
    readonly visibility?: string | undefined;
  },
  scope: EntityScopePushdownFilter,
  options: {
    readonly workspaceId: string;
    readonly spaceId?: SpaceId | undefined;
    readonly trustTier?: ContentTrustTier | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly propertyIds?: ReadonlySet<string> | null | undefined;
  },
): boolean {
  if (options.spaceId) {
    where.push(`${cols.spaceId} = ?`);
    params.push(options.spaceId);
  }
  if (scope.spaceIds !== undefined) {
    if (scope.spaceIds.length === 0) return false;
    where.push(`${cols.spaceId} IN (${scope.spaceIds.map(() => "?").join(", ")})`);
    params.push(...scope.spaceIds);
  }
  if (cols.visibility && !scope.includeSystem) {
    where.push(`${cols.visibility} = 'user'`);
  }
  if (cols.trustTier) {
    if (options.trustTier) {
      where.push(`${cols.trustTier} = ?`);
      params.push(options.trustTier);
    }
    if (scope.allowedTrustTiers !== undefined) {
      if (scope.allowedTrustTiers.length === 0) return false;
      where.push(`${cols.trustTier} IN (${scope.allowedTrustTiers.map(() => "?").join(", ")})`);
      params.push(...scope.allowedTrustTiers);
    }
  }
  if (scope.tagAllowlist !== undefined) {
    if (scope.tagAllowlist.length === 0) return false;
    const ph = scope.tagAllowlist.map(() => "?").join(", ");
    where.push(
      `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ? AND et.entity_type = ${cols.entityTypeExpr} AND et.entity_id = ${cols.entityId} AND et.deleted_at IS NULL AND LOWER(et.tag_key) IN (${ph}))`,
    );
    params.push(options.workspaceId, ...scope.tagAllowlist.map((t) => t.toLowerCase()));
  }
  for (const tag of options.tags ?? []) {
    where.push(
      `EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ? AND et.entity_type = ${cols.entityTypeExpr} AND et.entity_id = ${cols.entityId} AND et.deleted_at IS NULL AND LOWER(et.tag_key) = ?)`,
    );
    params.push(options.workspaceId, tag);
  }
  if (options.propertyIds) {
    if (options.propertyIds.size === 0) return false;
    const ids = [...options.propertyIds];
    where.push(`${cols.entityId} IN (${ids.map(() => "?").join(", ")})`);
    params.push(...ids);
  }
  return true;
}

function appendEntityTypePatternFilter(
  where: string[],
  params: Array<string | number>,
  typeExpr: string,
  allowedPatterns: readonly EntityTypePattern[] | undefined,
): boolean {
  if (allowedPatterns === undefined) return true;
  if (allowedPatterns.length === 0) return false;
  if (allowedPatterns.includes("*")) return true;
  const exact: string[] = [];
  let hasCustom = false;
  for (const pat of allowedPatterns) {
    if (pat === "custom:*") hasCustom = true;
    else exact.push(pat);
  }
  const branches: string[] = [];
  if (exact.length > 0) {
    branches.push(`${typeExpr} IN (${exact.map(() => "?").join(", ")})`);
    params.push(...exact);
  }
  if (hasCustom) branches.push(`(${typeExpr} >= 'custom:' AND ${typeExpr} < 'custom;')`);
  if (branches.length === 0) return false;
  const firstBranch = branches[0];
  if (branches.length === 1 && firstBranch !== undefined) where.push(firstBranch);
  else where.push(`(${branches.join(" OR ")})`);
  return true;
}

const TRUST_TIER_SCOPED_SQL_VALUES = [...TRUST_TIER_ENTITY_TYPES]
  .map((entityType) => `'${entityType}'`)
  .join(", ");

function buildEndpointTrustTierClause(
  typeExpr: string,
  trustExpr: string,
  allowedTrustTiers: readonly ContentTrustTier[],
): string {
  const placeholders = allowedTrustTiers.map(() => "?").join(", ");
  return `((${typeExpr} NOT IN (${TRUST_TIER_SCOPED_SQL_VALUES}) AND NOT (${typeExpr} >= 'custom:' AND ${typeExpr} < 'custom;')) OR ${trustExpr} IN (${placeholders}))`;
}

function loadTagsBatchSync(
  kernel: InkadeDbKernel,
  workspaceId: string,
  entityType: string,
  ids: readonly string[],
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  for (const id of ids) map.set(id, []);
  if (ids.length === 0) return map;
  const ph = ids.map(() => "?").join(", ");
  const rows = kernel.sqlite
    .query<{ readonly entity_id: string; readonly tag_key: string }, string[]>(
      `SELECT entity_id, tag_key FROM entity_tags
       WHERE workspace_id = ? AND entity_type = ? AND deleted_at IS NULL AND entity_id IN (${ph})
       ORDER BY tag_key ASC`,
    )
    .all(workspaceId, entityType, ...ids);
  for (const row of rows) {
    map.get(row.entity_id)?.push(row.tag_key);
  }
  return map;
}

async function filterEntityIdsByProperties(
  deps: EntityQueryDeps,
  principal: Principal,
  entityType: OpenEntityType,
  propertyFilters: Readonly<Record<string, unknown>> | undefined,
  scope: EntityScopePushdownFilter,
): Promise<Set<string> | null> {
  if (!propertyFilters || Object.keys(propertyFilters).length === 0) return null;
  let matched: Set<string> | null = null;
  for (const [fieldKey, rawFilter] of Object.entries(propertyFilters)) {
    const rows = await deps.kernel.object.queryPropertyIndex(principal.workspaceId, {
      entityType,
      fieldKey,
      ...normalizeFilterScalar(rawFilter),
      scope,
    });
    const ids = new Set(rows.map((r) => r.entityId));
    if (matched === null) {
      matched = ids;
    } else {
      const next = new Set<string>();
      for (const id of matched) {
        if (ids.has(id)) next.add(id);
      }
      matched = next;
    }
    if (matched.size === 0) return matched;
  }
  return matched;
}

function sortColExpr(sortBy: EntitySortBy, titleCol: string, createdCol: string, updatedCol: string): string {
  if (sortBy === "title") return titleCol;
  return sortBy === "createdAt" ? createdCol : updatedCol;
}

function addOptionalText(target: Record<string, unknown>, key: string, value: SqlCell | undefined): void {
  const text = sqlOptText(value);
  if (text !== null) target[key] = text;
}

function queryDocumentsSlice(ctx: TypeSliceContext): MergedEntityEntry[] {
  if (ctx.input.projectId || ctx.input.statusId) return [];
  const col = sortColExpr(ctx.sortBy, "d.title", "d.created_at", "d.updated_at");
  const where: string[] = ["d.workspace_id = ?", "d.trashed_at IS NULL"];
  const params: Array<string | number> = [ctx.principal.workspaceId];
  const scopeOk = appendListScopeClauses(
    where,
    params,
    { spaceId: "d.space_id", entityId: "d.id", entityTypeExpr: "'document'", trustTier: "d.trust_tier", visibility: "d.visibility" },
    ctx.scope,
    { workspaceId: ctx.principal.workspaceId, spaceId: ctx.input.spaceId, trustTier: ctx.input.trustTier, tags: ctx.tags, propertyIds: ctx.propertyIds },
  );
  if (!scopeOk) return [];
  if (ctx.input.q?.trim()) {
    const pat = escapeSqlLikePattern(ctx.input.q.trim());
    where.push("(LOWER(d.title) LIKE ? ESCAPE '\\' OR LOWER(d.excerpt) LIKE ? ESCAPE '\\')");
    params.push(pat, pat);
  }
  appendKeysetClause(where, params, col, "d.id", "document", ctx.sortDir, ctx.cursor);
  params.push(ctx.limitPlusOne);
  const rows = ctx.deps.kernel.sqlite
    .query<SqlRow, Array<string | number>>(
      `SELECT d.id, d.workspace_id, d.space_id, d.kind, d.visibility, d.trust_tier,
              d.owner_attested_at, d.owner_attested_by, d.owner_attested_hash,
              d.title, d.icon, d.doc_status, d.slug, d.daily_date, d.excerpt,
              d.source_url, d.source_meta_json, d.properties_json, d.version,
              d.pinned, d.unread_agent_update, d.last_edited_by_type, d.trashed_at,
              d.created_at, d.updated_at, ${col} AS sort_val
       FROM documents d WHERE ${where.join(" AND ")}
       ORDER BY ${col} ${ctx.sortDir.toUpperCase()}, d.id ASC LIMIT ?`,
    )
    .all(...params);
  const tagsMap = loadTagsBatchSync(ctx.deps.kernel, ctx.principal.workspaceId, "document", rows.map((r) => sqlText(r.id)));
  return rows.map((r) => {
    const id = sqlText(r.id);
    const item: Record<string, unknown> = {
      entityType: "document",
      id,
      workspaceId: sqlText(r.workspace_id),
      spaceId: sqlText(r.space_id),
      kind: sqlText(r.kind),
      visibility: sqlText(r.visibility),
      trustTier: sqlText(r.trust_tier),
      title: sqlText(r.title),
      slug: sqlText(r.slug),
      dailyDate: sqlOptText(r.daily_date),
      excerpt: sqlText(r.excerpt),
      tags: tagsMap.get(id),
      sourceMeta: parseJsonRecord(r.source_meta_json),
      properties: parseJsonRecord(r.properties_json),
      version: sqlNum(r.version),
      pinned: Boolean(r.pinned),
      unreadAgentUpdate: Boolean(r.unread_agent_update),
      lastEditedByType: sqlText(r.last_edited_by_type),
      trashedAt: sqlOptText(r.trashed_at),
      createdAt: sqlText(r.created_at),
      updatedAt: sqlText(r.updated_at),
    };
    addOptionalText(item, "ownerAttestedAt", r.owner_attested_at);
    addOptionalText(item, "ownerAttestedBy", r.owner_attested_by);
    addOptionalText(item, "ownerAttestedHash", r.owner_attested_hash);
    addOptionalText(item, "icon", r.icon);
    addOptionalText(item, "docStatus", r.doc_status);
    addOptionalText(item, "sourceUrl", r.source_url);
    return { sortValue: sqlText(r.sort_val), entityType: "document", id, item };
  });
}

function queryTasksSlice(ctx: TypeSliceContext): MergedEntityEntry[] {
  const col = sortColExpr(ctx.sortBy, "t.title", "t.created_at", "t.updated_at");
  const where: string[] = ["t.workspace_id = ?", "t.trashed_at IS NULL"];
  const params: Array<string | number> = [ctx.principal.workspaceId];
  const scopeOk = appendListScopeClauses(
    where,
    params,
    { spaceId: "t.space_id", entityId: "t.id", entityTypeExpr: "'task'", trustTier: "t.trust_tier" },
    ctx.scope,
    { workspaceId: ctx.principal.workspaceId, spaceId: ctx.input.spaceId, trustTier: ctx.input.trustTier, tags: ctx.tags, propertyIds: ctx.propertyIds },
  );
  if (!scopeOk) return [];
  if (ctx.input.projectId) {
    where.push("t.project_id = ?");
    params.push(ctx.input.projectId);
  }
  if (ctx.input.statusId) {
    where.push("t.status_id = ?");
    params.push(ctx.input.statusId);
  }
  if (ctx.input.q?.trim()) {
    const pat = escapeSqlLikePattern(ctx.input.q.trim());
    where.push("(LOWER(t.title) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(t.task_key, '')) LIKE ? ESCAPE '\\' OR LOWER(t.description_text) LIKE ? ESCAPE '\\')");
    params.push(pat, pat, pat);
  }
  appendKeysetClause(where, params, col, "t.id", "task", ctx.sortDir, ctx.cursor);
  params.push(ctx.limitPlusOne);
  const rows = ctx.deps.kernel.sqlite
    .query<SqlRow, Array<string | number>>(
      `SELECT t.id, t.space_id, t.project_id, t.milestone_id, t.parent_task_id,
              t.sequence_number, t.task_key, t.title,
              substr(COALESCE(NULLIF(t.description_markdown, ''), t.description_text), 1, ${EXCERPT_MAX_CHARS + 1}) AS desc_prefix,
              length(COALESCE(NULLIF(t.description_markdown, ''), t.description_text)) AS desc_chars,
              t.status_id, t.priority, t.assignee_id, t.delegated_binding_id,
              t.scheduled_date, t.scheduled_end_date, t.due_date, t.trust_tier,
              t.properties_json, t.version, t.completed_at, t.canceled_at,
              t.trashed_at, t.created_at, t.updated_at, ${col} AS sort_val
       FROM tasks t WHERE ${where.join(" AND ")}
       ORDER BY ${col} ${ctx.sortDir.toUpperCase()}, t.id ASC LIMIT ?`,
    )
    .all(...params);
  const tagsMap = loadTagsBatchSync(ctx.deps.kernel, ctx.principal.workspaceId, "task", rows.map((r) => sqlText(r.id)));
  return rows.map((r) => {
    const id = sqlText(r.id);
    const desc = buildBoundedExcerpt(r.desc_prefix, sqlNum(r.desc_chars));
    const props = parseJsonRecord(r.properties_json);
    const item: Record<string, unknown> = {
      entityType: "task",
      id,
      spaceId: sqlText(r.space_id),
      title: sqlText(r.title),
      descriptionExcerpt: desc.excerpt,
      descriptionChars: desc.chars,
      descriptionTruncated: desc.truncated,
      statusId: sqlText(r.status_id),
      priority: sqlText(r.priority),
      trustTier: sqlText(r.trust_tier),
      tags: tagsMap.get(id),
      version: sqlNum(r.version),
      createdAt: sqlText(r.created_at),
      updatedAt: sqlText(r.updated_at),
    };
    if (typeof r.sequence_number === "number") item.sequenceNumber = r.sequence_number;
    if (props && Object.keys(props).length > 0) item.properties = props;
    addOptionalText(item, "projectId", r.project_id);
    addOptionalText(item, "milestoneId", r.milestone_id);
    addOptionalText(item, "parentTaskId", r.parent_task_id);
    addOptionalText(item, "taskKey", r.task_key);
    addOptionalText(item, "assigneeId", r.assignee_id);
    addOptionalText(item, "delegatedBindingId", r.delegated_binding_id);
    addOptionalText(item, "scheduledDate", r.scheduled_date);
    addOptionalText(item, "scheduledEndDate", r.scheduled_end_date);
    addOptionalText(item, "dueDate", r.due_date);
    addOptionalText(item, "completedAt", r.completed_at);
    addOptionalText(item, "canceledAt", r.canceled_at);
    addOptionalText(item, "trashedAt", r.trashed_at);
    return { sortValue: sqlText(r.sort_val), entityType: "task", id, item };
  });
}

function queryProjectsSlice(ctx: TypeSliceContext): MergedEntityEntry[] {
  if (ctx.input.statusId) return [];
  const col = sortColExpr(ctx.sortBy, "p.name", "p.created_at", "p.updated_at");
  const where: string[] = ["p.workspace_id = ?", "p.archived_at IS NULL"];
  const params: Array<string | number> = [ctx.principal.workspaceId];
  const scopeOk = appendListScopeClauses(
    where,
    params,
    { spaceId: "p.space_id", entityId: "p.id", entityTypeExpr: "'project'" },
    ctx.scope,
    { workspaceId: ctx.principal.workspaceId, spaceId: ctx.input.spaceId, tags: ctx.tags, propertyIds: ctx.propertyIds },
  );
  if (!scopeOk) return [];
  if (ctx.input.projectId) {
    where.push("p.id = ?");
    params.push(ctx.input.projectId);
  }
  if (ctx.input.q?.trim()) {
    const pat = escapeSqlLikePattern(ctx.input.q.trim());
    where.push("(LOWER(p.name) LIKE ? ESCAPE '\\' OR LOWER(p.summary) LIKE ? ESCAPE '\\')");
    params.push(pat, pat);
  }
  appendKeysetClause(where, params, col, "p.id", "project", ctx.sortDir, ctx.cursor);
  params.push(ctx.limitPlusOne);
  const rows = ctx.deps.kernel.sqlite
    .query<SqlRow, Array<string | number>>(
      `SELECT p.id, p.workspace_id, p.space_id, p.slug, p.key_prefix, p.name, p.summary,
              p.icon, p.color, p.status, p.lead_id, p.description_doc_id, p.guidance_doc_id,
              p.start_date, p.target_date, p.properties_json, p.sort_order, p.version,
              p.archived_at, p.created_at, p.updated_at, ${col} AS sort_val
       FROM projects p WHERE ${where.join(" AND ")}
       ORDER BY ${col} ${ctx.sortDir.toUpperCase()}, p.id ASC LIMIT ?`,
    )
    .all(...params);
  const tagsMap = loadTagsBatchSync(ctx.deps.kernel, ctx.principal.workspaceId, "project", rows.map((r) => sqlText(r.id)));
  return rows.map((r) => {
    const id = sqlText(r.id);
    return {
      sortValue: sqlText(r.sort_val),
      entityType: "project",
      id,
      item: {
        entityType: "project",
        id,
        workspaceId: sqlText(r.workspace_id),
        spaceId: sqlText(r.space_id),
        slug: sqlText(r.slug),
        keyPrefix: sqlText(r.key_prefix),
        name: sqlText(r.name),
        summary: sqlText(r.summary),
        icon: sqlOptText(r.icon),
        color: sqlText(r.color),
        status: sqlText(r.status),
        leadId: sqlOptText(r.lead_id),
        descriptionDocId: sqlOptText(r.description_doc_id),
        guidanceDocId: sqlOptText(r.guidance_doc_id),
        startDate: sqlOptText(r.start_date),
        targetDate: sqlOptText(r.target_date),
        properties: parseJsonRecord(r.properties_json),
        sortOrder: sqlNum(r.sort_order),
        version: sqlNum(r.version),
        archivedAt: sqlOptText(r.archived_at),
        createdAt: sqlText(r.created_at),
        updatedAt: sqlText(r.updated_at),
        tags: tagsMap.get(id),
      },
    };
  });
}

function queryCommentsSlice(ctx: TypeSliceContext): MergedEntityEntry[] {
  if (ctx.input.projectId || ctx.input.statusId) return [];
  const col = sortColExpr(ctx.sortBy, "''", "ec.created_at", "ec.updated_at");
  const where: string[] = ["ec.workspace_id = ?", "ec.deleted_at IS NULL", "er.trashed_at IS NULL"];
  const params: Array<string | number> = [ctx.principal.workspaceId];
  if (!ctx.scope.includeSystem) {
    where.push("(d.id IS NULL OR d.visibility = 'user')", "(od.id IS NULL OR od.visibility = 'user')", "er.visibility = 'user'");
  }
  const scopeOk = appendListScopeClauses(
    where,
    params,
    { spaceId: "ec.space_id", entityId: "ec.target_id", entityTypeExpr: "ec.target_type", trustTier: "ec.trust_tier" },
    ctx.scope,
    { workspaceId: ctx.principal.workspaceId, spaceId: ctx.input.spaceId, trustTier: ctx.input.trustTier, tags: ctx.tags, propertyIds: ctx.propertyIds },
  );
  if (!scopeOk) return [];
  if (ctx.scope.allowedTrustTiers !== undefined) {
    where.push(`er.trust_tier IN (${ctx.scope.allowedTrustTiers.map(() => "?").join(", ")})`);
    params.push(...ctx.scope.allowedTrustTiers);
  }
  if (ctx.input.q?.trim()) {
    const pat = escapeSqlLikePattern(ctx.input.q.trim());
    where.push("(LOWER(ec.body_markdown) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(json_extract(ec.anchor_json, '$.quote'), '')) LIKE ? ESCAPE '\\')");
    params.push(pat, pat);
  }
  appendKeysetClause(where, params, col, "ec.id", "entity_comment", ctx.sortDir, ctx.cursor);
  params.push(ctx.limitPlusOne);
  const rows = ctx.deps.kernel.sqlite
    .query<SqlRow, Array<string | number>>(
      `SELECT ec.id, ec.space_id, ec.target_type, ec.target_id, ec.parent_id,
              ec.anchor_kind, ec.color, ec.anchor_json,
              substr(ec.body_markdown, 1, ${EXCERPT_MAX_CHARS + 1}) AS body_prefix,
              length(ec.body_markdown) AS body_chars,
              ec.status, ec.trust_tier, ec.author_type, ec.author_name,
              ec.binding_id, ec.resolved_at, ec.version, ec.created_at, ec.updated_at, ${col} AS sort_val
       FROM entity_comments ec
       INNER JOIN objects er ON er.type_id = ec.target_type AND er.id = ec.target_id
       LEFT JOIN documents d ON ec.target_type = 'document' AND d.id = ec.target_id
       LEFT JOIN outline_nodes o ON ec.target_type = 'outline_node' AND o.id = ec.target_id
       LEFT JOIN documents od ON ec.target_type = 'outline_node' AND od.id = o.document_id
       WHERE ${where.join(" AND ")}
       ORDER BY ${col} ${ctx.sortDir.toUpperCase()}, ec.id ASC LIMIT ?`,
    )
    .all(...params);
  return rows.map((r) => {
    const id = sqlText(r.id);
    const body = buildBoundedExcerpt(r.body_prefix, sqlNum(r.body_chars));
    const anchor = parseJsonRecord(r.anchor_json);
    const item: Record<string, unknown> = {
      entityType: "entity_comment",
      id,
      spaceId: sqlText(r.space_id),
      targetType: sqlText(r.target_type),
      targetId: sqlText(r.target_id),
      anchorKind: sqlText(r.anchor_kind),
      color: sqlText(r.color),
      bodyExcerpt: body.excerpt,
      bodyChars: body.chars,
      bodyTruncated: body.truncated,
      status: sqlText(r.status),
      trustTier: sqlText(r.trust_tier),
      authorType: sqlText(r.author_type),
      authorName: sqlText(r.author_name),
      version: sqlNum(r.version),
      createdAt: sqlText(r.created_at),
      updatedAt: sqlText(r.updated_at),
    };
    if (anchor) item.anchor = anchor;
    addOptionalText(item, "parentId", r.parent_id);
    addOptionalText(item, "bindingId", r.binding_id);
    addOptionalText(item, "resolvedAt", r.resolved_at);
    return { sortValue: sqlText(r.sort_val), entityType: "entity_comment", id, item };
  });
}

function queryLinksSlice(ctx: TypeSliceContext): MergedEntityEntry[] {
  if (ctx.input.projectId || ctx.input.statusId || ctx.tags.length > 0) return [];
  const effectiveTrustTiers = ctx.principal.scope.allowedTrustTiers;
  if (effectiveTrustTiers !== undefined && effectiveTrustTiers.length === 0) return [];
  const col = sortColExpr(ctx.sortBy, "el.relation_kind", "el.created_at", "el.updated_at");
  const where: string[] = ["el.workspace_id = ?", "er_src.trashed_at IS NULL", "(el.dst_id IS NULL OR er_dst.trashed_at IS NULL)"];
  const params: Array<string | number> = [ctx.principal.workspaceId];
  const srcOk = appendListScopeClauses(
    where,
    params,
    { spaceId: "el.src_space_id", entityId: "el.src_id", entityTypeExpr: "el.src_type", trustTier: "er_src.trust_tier", visibility: "er_src.visibility" },
    ctx.scope,
    { workspaceId: ctx.principal.workspaceId, spaceId: ctx.input.spaceId, trustTier: ctx.input.trustTier, propertyIds: ctx.propertyIds },
  );
  if (!srcOk) return [];
  if (!appendEntityTypePatternFilter(where, params, "el.src_type", ctx.scope.allowedEntityTypes)) return [];
  if (!appendEntityTypePatternFilter(where, params, "el.dst_type", ctx.scope.allowedEntityTypes)) return [];
  if (ctx.scope.spaceIds !== undefined) {
    if (ctx.scope.spaceIds.length === 0) return [];
    where.push(`(el.dst_id IS NULL OR el.dst_space_id IN (${ctx.scope.spaceIds.map(() => "?").join(", ")}))`);
    params.push(...ctx.scope.spaceIds);
  }
  if (!ctx.scope.includeSystem) where.push("(el.dst_id IS NULL OR er_dst.visibility = 'user')");
  if (ctx.scope.tagAllowlist !== undefined) {
    if (ctx.scope.tagAllowlist.length === 0) return [];
    const ph = ctx.scope.tagAllowlist.map(() => "?").join(", ");
    where.push(
      `(el.dst_id IS NULL OR EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ? AND et.entity_type = el.dst_type AND et.entity_id = el.dst_id AND et.deleted_at IS NULL AND LOWER(et.tag_key) IN (${ph})))`,
    );
    params.push(ctx.principal.workspaceId, ...ctx.scope.tagAllowlist.map((t) => t.toLowerCase()));
  }
  if (effectiveTrustTiers !== undefined) {
    where.push(buildEndpointTrustTierClause("el.src_type", "er_src.trust_tier", effectiveTrustTiers));
    params.push(...effectiveTrustTiers);
    where.push(
      `(el.dst_id IS NULL OR ${buildEndpointTrustTierClause("el.dst_type", "er_dst.trust_tier", effectiveTrustTiers)})`,
    );
    params.push(...effectiveTrustTiers);
  }
  if (ctx.input.q?.trim()) {
    where.push("LOWER(el.relation_kind) LIKE ? ESCAPE '\\'");
    params.push(escapeSqlLikePattern(ctx.input.q.trim()));
  }
  appendKeysetClause(where, params, col, "el.id", "entity_link", ctx.sortDir, ctx.cursor);
  params.push(ctx.limitPlusOne);
  const rows = ctx.deps.kernel.sqlite
    .query<SqlRow, Array<string | number>>(
      `SELECT el.id, el.workspace_id, el.src_type, el.src_id, el.src_space_id,
              el.dst_type, el.dst_id, el.dst_space_id, el.dst_unresolved_key,
              el.relation_kind, el.anchor_json, el.reanchor_status, el.version,
              el.created_at, el.updated_at, ${col} AS sort_val
       FROM entity_links el
       INNER JOIN objects er_src ON er_src.type_id = el.src_type AND er_src.id = el.src_id
       LEFT JOIN objects er_dst ON er_dst.type_id = el.dst_type AND er_dst.id = el.dst_id
       WHERE ${where.join(" AND ")}
       ORDER BY ${col} ${ctx.sortDir.toUpperCase()}, el.id ASC LIMIT ?`,
    )
    .all(...params);
  return rows.map((r) => {
    const id = sqlText(r.id);
    return {
      sortValue: sqlText(r.sort_val),
      entityType: "entity_link",
      id,
      item: {
        entityType: "entity_link",
        id,
        workspaceId: sqlText(r.workspace_id),
        srcType: sqlText(r.src_type),
        srcId: sqlText(r.src_id),
        srcSpaceId: sqlText(r.src_space_id),
        dstType: sqlText(r.dst_type),
        dstId: sqlOptText(r.dst_id),
        dstSpaceId: sqlOptText(r.dst_space_id),
        dstUnresolvedKey: sqlOptText(r.dst_unresolved_key),
        relationKind: sqlText(r.relation_kind),
        anchor: parseJsonRecord(r.anchor_json),
        reanchorStatus: sqlText(r.reanchor_status),
        version: sqlNum(r.version),
        createdAt: sqlText(r.created_at),
        updatedAt: sqlText(r.updated_at),
      },
    };
  });
}

function queryCustomObjectsSlice(ctx: TypeSliceContext, entityType: OpenEntityType): MergedEntityEntry[] {
  const col = sortColExpr(ctx.sortBy, "o.title", "o.created_at", "o.updated_at");
  const where: string[] = ["o.workspace_id = ?", "o.type_id = ?", "o.deleted_at IS NULL", "o.trashed_at IS NULL"];
  const params: Array<string | number> = [ctx.principal.workspaceId, entityType];
  const scopeOk = appendListScopeClauses(
    where,
    params,
    { spaceId: "o.space_id", entityId: "o.id", entityTypeExpr: "o.type_id", trustTier: "o.trust_tier", visibility: "o.visibility" },
    ctx.scope,
    { workspaceId: ctx.principal.workspaceId, spaceId: ctx.input.spaceId, trustTier: ctx.input.trustTier, tags: ctx.tags, propertyIds: ctx.propertyIds },
  );
  if (!scopeOk) return [];
  if (ctx.input.q?.trim()) {
    const pat = escapeSqlLikePattern(ctx.input.q.trim());
    where.push("(LOWER(o.title) LIKE ? ESCAPE '\\' OR LOWER(o.summary) LIKE ? ESCAPE '\\')");
    params.push(pat, pat);
  }
  appendKeysetClause(where, params, col, "o.id", entityType, ctx.sortDir, ctx.cursor);
  params.push(ctx.limitPlusOne);
  const rows = ctx.deps.kernel.sqlite
    .query<SqlRow, Array<string | number>>(
      `SELECT o.id, o.type_id, o.workspace_id, o.space_id, o.parent_id, o.title, o.summary,
              o.icon, o.cover_blob_id, o.trust_tier, o.visibility, o.data_json,
              o.owner_attested_at, o.owner_attested_by, o.owner_attested_hash,
              o.version, o.sync_seq, o.trashed_at, o.deleted_at, o.created_at, o.updated_at, ${col} AS sort_val
       FROM objects o WHERE ${where.join(" AND ")}
       ORDER BY ${col} ${ctx.sortDir.toUpperCase()}, o.id ASC LIMIT ?`,
    )
    .all(...params);
  const tagsMap = loadTagsBatchSync(ctx.deps.kernel, ctx.principal.workspaceId, entityType, rows.map((r) => sqlText(r.id)));
  return rows.map((r) => {
    const id = sqlText(r.id);
    const data = parseJsonRecord(r.data_json);
    return {
      sortValue: sqlText(r.sort_val),
      entityType,
      id,
      item: {
        entityType,
        id,
        typeId: sqlText(r.type_id),
        workspaceId: sqlText(r.workspace_id),
        spaceId: sqlOptText(r.space_id),
        parentId: sqlOptText(r.parent_id),
        title: sqlText(r.title),
        summary: sqlText(r.summary),
        icon: sqlOptText(r.icon),
        coverBlobId: sqlOptText(r.cover_blob_id),
        trustTier: sqlText(r.trust_tier),
        visibility: sqlText(r.visibility),
        data: data ? data : {},
        ownerAttestedAt: sqlOptText(r.owner_attested_at),
        ownerAttestedBy: sqlOptText(r.owner_attested_by),
        ownerAttestedHash: sqlOptText(r.owner_attested_hash),
        version: sqlNum(r.version),
        syncSeq: sqlNum(r.sync_seq),
        trashedAt: sqlOptText(r.trashed_at),
        deletedAt: sqlOptText(r.deleted_at),
        createdAt: sqlText(r.created_at),
        updatedAt: sqlText(r.updated_at),
        tags: tagsMap.get(id),
      },
    };
  });
}

async function fetchKeysetSliceForType(
  deps: EntityQueryDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  entityType: OpenEntityType,
  input: QueryEntitiesInput,
  normalizedTags: readonly string[],
  sortBy: EntitySortBy,
  sortDir: EntitySortDir,
  cursor: EntityCursorPosition | null,
  limitPlusOne: number,
): Promise<MergedEntityEntry[]> {
  const pushdown = buildEntityScopePushdown(principal, allSpaces, entityType, { spaceId: input.spaceId });
  if (pushdown.isEmpty) return [];
  const propertyIds = await filterEntityIdsByProperties(deps, principal, entityType, input.propertyFilters, pushdown.filter);
  if (propertyIds && propertyIds.size === 0) return [];
  const ctx: TypeSliceContext = { deps, principal, scope: pushdown.filter, input, tags: normalizedTags, propertyIds, sortBy, sortDir, cursor, limitPlusOne };
  switch (entityType) {
    case CORE_ENTITY_TYPES.byKey.Document: return queryDocumentsSlice(ctx);
    case CORE_ENTITY_TYPES.byKey.Task: return queryTasksSlice(ctx);
    case CORE_ENTITY_TYPES.byKey.Project: return queryProjectsSlice(ctx);
    case CORE_ENTITY_TYPES.byKey.EntityComment: return queryCommentsSlice(ctx);
    case CORE_ENTITY_TYPES.byKey.EntityLink: return queryLinksSlice(ctx);
    default: return entityType.startsWith("custom:") ? queryCustomObjectsSlice(ctx, entityType) : [];
  }
}

export async function queryEntitiesOp(
  deps: EntityQueryDeps,
  principal: Principal,
  input: QueryEntitiesInput,
): Promise<QueryEntitiesResponse> {
  const limit = Math.max(1, Math.min(MAX_ENTITY_QUERY_LIMIT, input.limit === undefined ? 50 : input.limit));
  const sortBy = resolveSortBy(input.sortBy);
  const sortDir: EntitySortDir = input.sortDir === SORT_DIRECTIONS.byKey.Asc ? "asc" : "desc";
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);

  if (input.spaceId) {
    if (!allSpaces.some((s) => s.id === input.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${input.spaceId}" not found`);
    }
    assertScope(
      {
        permission: principal.scope.permission,
        spaceIds: principal.scope.spaceIds,
        includeDescendants: principal.scope.includeDescendants,
        denyHardDelete: principal.scope.denyHardDelete,
      },
      "read",
      { entityType: "space", spaceId: input.spaceId },
      allSpaces,
    );
  }
  if (input.projectId) {
    await loadAuthorizedProject(deps.kernel, principal, input.projectId, "read");
  }

  const baseTypes: readonly OpenEntityType[] = input.entityTypes?.length ? input.entityTypes : ["document"];
  const requestedTypes = [...new Set(baseTypes.filter((t) => QUERYABLE_ENTITY_TYPES.includes(t) || t.startsWith("custom:")))].sort(binaryCompare);
  const normalizedTags = input.tags ? deduplicateTags(input.tags).map(normalizeTagKey).filter(Boolean).sort(binaryCompare) : [];
  const overallScope = buildScopeFilter(principal, allSpaces);
  const scopeHash = computeBoundCursorScopeHash({
    workspaceId: principal.workspaceId,
    spaceIds: overallScope.spaceIds,
    allowedEntityTypes: overallScope.allowedEntityTypes,
    tagAllowlist: overallScope.tagAllowlist,
    allowedTrustTiers: overallScope.allowedTrustTiers,
    includeSystem: false,
  });
  const sortSpec: readonly BoundCursorSortEntry[] = [{ field: sortBy, dir: sortDir }];
  const fingerprint = computeBoundCursorFingerprint({
    domain: "entities_query",
    entityTypes: requestedTypes,
    spaceId: input.spaceId,
    projectId: input.projectId,
    statusId: input.statusId,
    tags: normalizedTags,
    q: input.q?.trim().toLowerCase(),
    trustTier: input.trustTier,
    propertyFilters: input.propertyFilters,
    scopeHash,
    sortBy,
    sortDir,
  });

  let cursorPos: EntityCursorPosition | null = null;
  if (input.cursor) {
    const decoded = decodeBoundCursor(input.cursor, { domain: "entities_query", fingerprint, sort: sortSpec, keyLength: 3 });
    const [sortValue, entityType, id] = decoded.key;
    if (typeof sortValue !== "string" || typeof entityType !== "string" || typeof id !== "string") {
      throw new InkadeError("VALIDATION_ERROR", "Invalid entity query cursor key");
    }
    cursorPos = { sortValue, entityType, id };
  }

  const allBatches = await Promise.all(
    requestedTypes.map((entityType) =>
      fetchKeysetSliceForType(deps, principal, allSpaces, entityType, input, normalizedTags, sortBy, sortDir, cursorPos, limit + 1),
    ),
  );
  const dirFactor = sortDir === SORT_DIRECTIONS.byKey.Asc ? 1 : -1;
  const merged = allBatches.flat().sort((a, b) => {
    const byVal = binaryCompare(a.sortValue, b.sortValue) * dirFactor;
    if (byVal !== 0) return byVal;
    const byType = binaryCompare(a.entityType, b.entityType);
    return byType !== 0 ? byType : binaryCompare(a.id, b.id);
  });

  const hasMore = merged.length > limit;
  const pageEntries = hasMore ? merged.slice(0, limit) : merged;
  const lastEntry = pageEntries[pageEntries.length - 1];
  const nextCursor = hasMore && lastEntry
    ? encodeBoundCursor({ domain: "entities_query", fingerprint, sort: sortSpec, key: [lastEntry.sortValue, lastEntry.entityType, lastEntry.id] })
    : null;
  const items = pageEntries.map((entry) => entry.item);
  return { items, hasMore, nextCursor, ...summarizeTrustResponse(items) };
}
