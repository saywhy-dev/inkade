import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  asWorkflowStateId,
  buildTaskQuerySpec,
  compileObjectQueryToSql,
  decodeObjectQueryCursor,
  encodeObjectQueryCursor,
  InkadeError,
  OBJECT_QUERY_SORT_FIELDS,
  shouldIncludeCompletedTasks,
  todayLocalDateString,
  type ObjectQueryAST,
  type ObjectQueryFilterClause,
  type ObjectQueryScopeFilter,
  type PaginatedTaskListResponse,
  type TaskId,
  type TaskPriority,
  type TaskProjectionStats,
  type TaskRecord,
  type TaskRecurrenceMode,
  type TaskScheduleSlot,
  type TaskSourceKind,
  type ContentTrustTier,
  type WorkflowScopeType,
  type WorkflowStateCategory,
  type WorkflowStateId,
  type WorkspaceId,
  QUERY_FILTER_OPERATORS,
  SORT_DIRECTIONS,
  WORKFLOW_SCOPE_TYPES,
} from "@inkade/core";
import { tasks, workflowStates } from "../../schema/sqlite.ts";
import type { ListTasksOptions } from "./stores/work.store.ts";
import {
  loadTagsForEntitiesSync,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import { mapTaskRow } from "./mappers/work-items.ts";
import {
  appendScheduledStateFilter,
  fetchTerminalWorkflowStatusIdsSync,
  translateTaskSpecToAstPartsSync,
} from "./task-query-conditions.ts";

export interface DecodedTaskCursor {
  readonly orderKey: string;
  readonly id: string;
}

interface RawSqliteTaskRow {
  readonly id: string;
  readonly workspace_id: string;
  readonly space_id: string;
  readonly project_id: string | null;
  readonly milestone_id: string | null;
  readonly parent_task_id: string | null;
  readonly tree_depth: number;
  readonly sequence_number: number | null;
  readonly task_key: string | null;
  readonly order_key: string;
  readonly title: string;
  readonly description_markdown: string;
  readonly description_text: string;
  readonly status_id: string;
  readonly cancel_revert_status_id: string | null;
  readonly priority: TaskPriority;
  readonly assignee_id: string | null;
  readonly delegated_binding_id: string | null;
  readonly reporter_id: string | null;
  readonly estimate: number | null;
  readonly scheduled_date: string | null;
  readonly scheduled_end_date: string | null;
  readonly scheduled_slot: TaskScheduleSlot | null;
  readonly scheduled_start_min: number | null;
  readonly duration_min: number | null;
  readonly due_date: string | null;
  readonly due_time_min: number | null;
  readonly timezone: string;
  readonly recurrence_rule: string | null;
  readonly recurrence_mode: TaskRecurrenceMode;
  readonly spawned_next_task_id: string | null;
  readonly source_kind: TaskSourceKind;
  readonly trust_tier: ContentTrustTier;
  readonly properties_json: string | null;
  readonly version: number;
  readonly completed_at: string | null;
  readonly canceled_at: string | null;
  readonly trashed_at: string | null;
  readonly created_at: string;
  readonly updated_at: string;
}

function toDrizzleTaskRow(raw: RawSqliteTaskRow): typeof tasks.$inferSelect {
  return {
    id: raw.id,
    workspaceId: raw.workspace_id,
    spaceId: raw.space_id,
    projectId: raw.project_id,
    milestoneId: raw.milestone_id,
    parentTaskId: raw.parent_task_id,
    treeDepth: raw.tree_depth,
    sequenceNumber: raw.sequence_number,
    taskKey: raw.task_key,
    orderKey: raw.order_key,
    title: raw.title,
    descriptionMarkdown: raw.description_markdown,
    descriptionText: raw.description_text,
    statusId: raw.status_id,
    cancelRevertStatusId: raw.cancel_revert_status_id,
    priority: raw.priority,
    assigneeId: raw.assignee_id,
    delegatedBindingId: raw.delegated_binding_id,
    reporterId: raw.reporter_id,
    estimate: raw.estimate,
    scheduledDate: raw.scheduled_date,
    scheduledEndDate: raw.scheduled_end_date,
    scheduledSlot: raw.scheduled_slot,
    scheduledStartMin: raw.scheduled_start_min,
    durationMin: raw.duration_min,
    dueDate: raw.due_date,
    dueTimeMin: raw.due_time_min,
    timezone: raw.timezone,
    recurrenceRule: raw.recurrence_rule,
    recurrenceMode: raw.recurrence_mode,
    spawnedNextTaskId: raw.spawned_next_task_id,
    sourceKind: raw.source_kind,
    trustTier: raw.trust_tier,
    propertiesJson: raw.properties_json,
    version: raw.version,
    completedAt: raw.completed_at,
    canceledAt: raw.canceled_at,
    trashedAt: raw.trashed_at,
    createdAt: raw.created_at,
    updatedAt: raw.updated_at,
  };
}

function encodeTaskCursor(orderKey: string, id: string): string {
  return Buffer.from(JSON.stringify({ orderKey, id }), "utf8").toString("base64url");
}

function decodeTaskCursor(cursor: string): DecodedTaskCursor {
  try {
    const unified = decodeObjectQueryCursor(cursor);
    const firstVal = unified.values[0];
    if (
      unified.sort[0]?.field === OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey &&
      typeof firstVal === "string" &&
      firstVal.length > 0
    ) {
      return { orderKey: firstVal, id: unified.id };
    }
  } catch {
    // intentional-fallback: fall back to legacy { orderKey, id } task cursor format
  }

  let raw = "";
  try {
    raw = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    // Treat malformed base64url cursor as a validation error.
    throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "orderKey" in parsed &&
      "id" in parsed &&
      typeof parsed.orderKey === "string" &&
      typeof parsed.id === "string" &&
      parsed.orderKey.length > 0 &&
      parsed.id.length > 0
    ) {
      return { orderKey: parsed.orderKey, id: parsed.id };
    }
  } catch {
    // intentional-fallback: treat malformed JSON cursor as validation error
  }
  throw new InkadeError("VALIDATION_ERROR", "Invalid task pagination cursor");
}

export function hydrateTaskRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  rows: readonly (typeof tasks.$inferSelect)[],
): TaskRecord[] {
  if (rows.length === 0) return [];
  const tagsMap = loadTagsForEntitiesSync(
    ctx.db,
    workspaceId,
    "task",
    rows.map((row) => row.id),
  );
  return rows.map((row) => mapTaskRow(row, tagsMap.get(row.id) ?? []));
}

function collectTaskScalarFilters(options: ListTasksOptions | undefined): ObjectQueryFilterClause[] {
  const filters: ObjectQueryFilterClause[] = [];
  if (options?.spaceId) filters.push({ field: "space_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.spaceId });
  if (options?.projectId) filters.push({ field: "project_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.projectId });
  if (options?.milestoneId) filters.push({ field: "milestone_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.milestoneId });
  if (options?.parentTaskId) filters.push({ field: "parent_task_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.parentTaskId });
  if (options?.statusId) filters.push({ field: "status_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.statusId });
  if (options?.delegatedBindingId) {
    filters.push({ field: "delegated_binding_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.delegatedBindingId });
  }
  if (options?.scheduledDate) filters.push({ field: "scheduled_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.scheduledDate });
  if (options?.dueDate) filters.push({ field: "due_date", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: options.dueDate });
  appendScheduledStateFilter(filters, options?.scheduledState);
  return filters;
}

function buildTaskScopeFilter(
  workspaceId: WorkspaceId,
  scopeFilterOpt: ListTasksOptions["scope"],
): ObjectQueryScopeFilter {
  return {
    workspaceId,
    ...(scopeFilterOpt?.spaceIds !== undefined ? { spaceIds: scopeFilterOpt.spaceIds } : {}),
    ...(scopeFilterOpt?.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: scopeFilterOpt.allowedEntityTypes }
      : {}),
    ...(scopeFilterOpt?.tagAllowlist !== undefined
      ? { tagAllowlist: scopeFilterOpt.tagAllowlist }
      : {}),
    ...(scopeFilterOpt?.allowedTrustTiers !== undefined
      ? { allowedTrustTiers: scopeFilterOpt.allowedTrustTiers }
      : {}),
    ...(scopeFilterOpt?.visibility !== undefined
      ? { allowedVisibilities: [scopeFilterOpt.visibility] }
      : {}),
    ...(scopeFilterOpt?.entitySubtypes !== undefined
      ? { entitySubtypes: scopeFilterOpt.entitySubtypes }
      : {}),
  };
}

function buildCompiledTaskQuery(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options: ListTasksOptions | undefined,
  limit: number,
  cursorToken: string | undefined,
) {
  const scopeFilterOpt = options?.scope;
  const spec = buildTaskQuerySpec(options ?? {});
  const filters = collectTaskScalarFilters(options);

  if (options?.statusCategory) {
    const statusRows = ctx.sqlite
      .query<{ readonly id: string }, [string, string]>(
        "SELECT id FROM workflow_states WHERE workspace_id = ? AND category = ?",
      )
      .all(workspaceId, options.statusCategory);
    if (statusRows.length === 0) return null;
    filters.push({
      field: "status_id",
      op: QUERY_FILTER_OPERATORS.byKey.In,
      value: statusRows.map((r) => r.id),
    });
  }

  const translated = translateTaskSpecToAstPartsSync(ctx, workspaceId, spec, {
    shouldIncludeCompleted: shouldIncludeCompletedTasks(spec),
    q: options?.q,
  });
  if (translated.failClosed) return null;
  filters.push(...translated.filters);

  const tagGroups: (readonly string[])[] = [...(translated.tagGroups ?? [])];
  if (scopeFilterOpt?.spaceId) {
    filters.push({ field: "space_id", op: QUERY_FILTER_OPERATORS.byKey.Eq, value: scopeFilterOpt.spaceId });
  }
  if (scopeFilterOpt?.tag) {
    tagGroups.push([scopeFilterOpt.tag]);
  }
  if (scopeFilterOpt?.tags !== undefined) {
    if (scopeFilterOpt.tags.length === 0) return null;
    tagGroups.push(scopeFilterOpt.tags);
  }

  const trashedOnly = scopeFilterOpt?.trashedOnly ?? options?.trashedOnly ?? false;
  const includeTrashed = trashedOnly || (scopeFilterOpt?.includeTrashed ?? options?.includeTrashed ?? false);
  const ast: ObjectQueryAST = {
    entityTypes: ["task"],
    ...(scopeFilterOpt?.spaceIds !== undefined ? { spaceIds: scopeFilterOpt.spaceIds } : {}),
    ...(tagGroups.length > 0 ? { tagGroups } : {}),
    ...(translated.excludeTags !== undefined ? { excludeTags: translated.excludeTags } : {}),
    ...(trashedOnly ? { trashedOnly: true } : {}),
    ...(includeTrashed ? { includeTrashed: true } : {}),
    ...(scopeFilterOpt?.includeSystem ? { includeSystem: true } : {}),
    filters,
    sort: [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey, dir: SORT_DIRECTIONS.byKey.Asc }],
    limit,
    ...(cursorToken ? { cursor: cursorToken } : {}),
  };

  const compiled = compileObjectQueryToSql(ast, buildTaskScopeFilter(workspaceId, scopeFilterOpt), "server", {
    overfetchOne: true,
  });
  if (compiled.isEmpty) return null;
  return { compiled };
}

export function listTasksSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options?: ListTasksOptions,
): PaginatedTaskListResponse {
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50));

  let cursorToken: string | undefined;
  if (options?.cursor) {
    const decoded = decodeTaskCursor(options.cursor);
    cursorToken = encodeObjectQueryCursor({
      v: 1,
      sort: [{ field: OBJECT_QUERY_SORT_FIELDS.byKey.OrderKey, dir: SORT_DIRECTIONS.byKey.Asc }],
      values: [decoded.orderKey],
      id: decoded.id,
    });
  }

  const built = buildCompiledTaskQuery(ctx, workspaceId, options, limit, cursorToken);
  if (!built) {
    return { tasks: [], total: 0, hasMore: false, nextCursor: null };
  }
  const { compiled } = built;

  const totalRow = ctx.sqlite
    .query<{ readonly total: number }, (string | number)[]>(compiled.countSql)
    .get(...compiled.countParams);
  const total = totalRow?.total ?? 0;

  const rawRows = ctx.sqlite
    .query<RawSqliteTaskRow, (string | number)[]>(compiled.sql)
    .all(...compiled.params);

  const hasMore = rawRows.length > limit;
  if (hasMore) rawRows.pop();

  const drizzleRows = rawRows.map(toDrizzleTaskRow);
  const lastRow = drizzleRows[drizzleRows.length - 1];
  const nextCursor = hasMore && lastRow ? encodeTaskCursor(lastRow.orderKey, lastRow.id) : null;

  return {
    tasks: hydrateTaskRowsSync(ctx, workspaceId, drizzleRows),
    total,
    hasMore,
    nextCursor,
  };
}

const EMPTY_TASK_PROJECTION_STATS: TaskProjectionStats = {
  open: 0,
  completed: 0,
  total: 0,
  completionPercent: 0,
  today: 0,
  overdue: 0,
  anytime: 0,
  ade: 0,
};

interface RawTaskStatsRow {
  readonly open_count: number | null;
  readonly completed_count: number | null;
  readonly today_count: number | null;
  readonly overdue_count: number | null;
  readonly anytime_count: number | null;
  readonly ade_count: number | null;
}

/**
 * Computes authorized top-level task KPI aggregates in SQL without pagination caps.
 * Matches Web/core semantics: `parent_task_id IS NULL`, caller `today`, non-trashed rows,
 * and `ade` covering both `delegated_binding_id` and `ade_thread_bindings`.
 */
export function getTaskStatsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options?: ListTasksOptions,
): TaskProjectionStats {
  const built = buildCompiledTaskQuery(
    ctx,
    workspaceId,
    {
      ...options,
      includeTrashed: false,
      trashedOnly: false,
    },
    1,
    undefined,
  );
  if (!built) return EMPTY_TASK_PROJECTION_STATS;

  const { compiled } = built;
  const fromMarker = "SELECT COUNT(*) AS total FROM ";
  const markerIdx = compiled.countSql.indexOf(fromMarker);
  if (markerIdx < 0) {
    throw new InkadeError("INTERNAL_ERROR", "Unexpected compiled task count SQL shape");
  }
  const suffixFromWhere = compiled.countSql.slice(markerIdx + fromMarker.length);
  const ctePrefix = compiled.countSql.slice(0, markerIdx);
  const todayIso = options?.today?.trim() || todayLocalDateString();
  const terminalStatusIds = fetchTerminalWorkflowStatusIdsSync(ctx, workspaceId);

  const doneParts = ["e.completed_at IS NOT NULL", "e.canceled_at IS NOT NULL"];
  const doneParams: (string | number)[] = [];
  if (terminalStatusIds.length > 0) {
    doneParts.push(`e.status_id IN (${terminalStatusIds.map(() => "?").join(", ")})`);
    doneParams.push(...terminalStatusIds);
  }
  const doneExpr = `(${doneParts.join(" OR ")})`;
  const effectiveDateExpr = "COALESCE(e.scheduled_date, e.due_date)";
  const adeExpr =
    "(e.delegated_binding_id IS NOT NULL OR EXISTS (SELECT 1 FROM ade_thread_bindings atb WHERE atb.workspace_id = e.workspace_id AND atb.target_type = 'task' AND atb.target_id = e.id))";

  const statsSql = `${ctePrefix}SELECT
    COALESCE(SUM(CASE WHEN e.trashed_at IS NULL AND NOT ${doneExpr} THEN 1 ELSE 0 END), 0) AS open_count,
    COALESCE(SUM(CASE WHEN e.trashed_at IS NULL AND ${doneExpr} THEN 1 ELSE 0 END), 0) AS completed_count,
    COALESCE(SUM(CASE WHEN e.trashed_at IS NULL AND NOT ${doneExpr} AND ${effectiveDateExpr} = ? THEN 1 ELSE 0 END), 0) AS today_count,
    COALESCE(SUM(CASE WHEN e.trashed_at IS NULL AND NOT ${doneExpr} AND ${effectiveDateExpr} IS NOT NULL AND ${effectiveDateExpr} < ? THEN 1 ELSE 0 END), 0) AS overdue_count,
    COALESCE(SUM(CASE WHEN e.trashed_at IS NULL AND NOT ${doneExpr} AND ${effectiveDateExpr} IS NULL THEN 1 ELSE 0 END), 0) AS anytime_count,
    COALESCE(SUM(CASE WHEN e.trashed_at IS NULL AND ${adeExpr} THEN 1 ELSE 0 END), 0) AS ade_count
  FROM ${suffixFromWhere} AND e.parent_task_id IS NULL`;

  const cteParamCount = (ctePrefix.match(/\?/g) ?? []).length;
  const cteParams = compiled.countParams.slice(0, cteParamCount);
  const whereParams = compiled.countParams.slice(cteParamCount);
  const statsParams: (string | number)[] = [
    ...cteParams,
    ...doneParams,
    ...doneParams,
    ...doneParams,
    todayIso,
    ...doneParams,
    todayIso,
    ...doneParams,
    ...whereParams,
  ];

  const row = ctx.sqlite
    .query<RawTaskStatsRow, (string | number)[]>(statsSql)
    .get(...statsParams);
  const open = Number(row?.open_count ?? 0);
  const completed = Number(row?.completed_count ?? 0);
  const total = open + completed;
  return {
    open,
    completed,
    total,
    completionPercent: total > 0 ? Math.round((completed / total) * 100) : 0,
    today: Number(row?.today_count ?? 0),
    overdue: Number(row?.overdue_count ?? 0),
    anytime: Number(row?.anytime_count ?? 0),
    ade: Number(row?.ade_count ?? 0),
  };
}

export function getTaskByIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  taskId: TaskId,
): TaskRecord | null {
  const row = ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId)))
    .get();
  if (!row) return null;
  return hydrateTaskRowsSync(ctx, workspaceId, [row])[0] ?? null;
}

export function getTaskByKeySync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  taskKey: string,
): TaskRecord | null {
  const row = ctx.db
    .select()
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.taskKey, taskKey)))
    .get();
  if (!row) return null;
  return hydrateTaskRowsSync(ctx, workspaceId, [row])[0] ?? null;
}

export function listSubtasksSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  parentTaskId: TaskId,
  scope?: ListTasksOptions["scope"],
): TaskRecord[] {
  const built = buildCompiledTaskQuery(
    ctx,
    workspaceId,
    { parentTaskId, includeCompleted: true, scope },
    500,
    undefined,
  );
  if (!built) return [];
  const rawRows = ctx.sqlite
    .query<RawSqliteTaskRow, (string | number)[]>(built.compiled.sql)
    .all(...built.compiled.params);
  return hydrateTaskRowsSync(ctx, workspaceId, rawRows.map(toDrizzleTaskRow));
}

export interface SubtreeIdRow {
  readonly id: string;
  readonly depth: number;
  readonly spaceId: string;
  readonly sourceKind: string;
  readonly trashedAt: string | null;
}

export function collectTaskSubtreeRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  rootTaskId: string,
): SubtreeIdRow[] {
  const sqlRows = ctx.sqlite
    .prepare(
      `WITH RECURSIVE tree(id, depth, space_id, source_kind, trashed_at) AS (
         SELECT id, 0 AS depth, space_id, source_kind, trashed_at
         FROM tasks
         WHERE workspace_id = ? AND id = ?
         UNION ALL
         SELECT t.id, tree.depth + 1, t.space_id, t.source_kind, t.trashed_at
         FROM tasks t
         JOIN tree ON t.parent_task_id = tree.id
         WHERE t.workspace_id = ? AND tree.depth < 65
       )
       SELECT id, depth, space_id AS spaceId, source_kind AS sourceKind, trashed_at AS trashedAt
       FROM tree
       ORDER BY depth ASC, id ASC`,
    )
    .all(workspaceId, rootTaskId, workspaceId) as SubtreeIdRow[];
  return sqlRows;
}

export function getTaskSubtreeSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  rootTaskId: TaskId,
): TaskRecord[] {
  const idRows = collectTaskSubtreeRowsSync(ctx, workspaceId, rootTaskId);
  if (idRows.length === 0) return [];
  const rows = ctx.db
    .select()
    .from(tasks)
    .where(
      and(
        eq(tasks.workspaceId, workspaceId),
        sql`${tasks.id} IN (${sql.join(
          idRows.map((r) => sql`${r.id}`),
          sql`, `,
        )})`,
      ),
    )
    .orderBy(asc(tasks.treeDepth), asc(tasks.orderKey), asc(tasks.id))
    .all();
  return hydrateTaskRowsSync(ctx, workspaceId, rows);
}

export function findWorkflowStateByCategorySync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  spaceId: string,
  projectId: string | null,
  category: WorkflowStateCategory,
): WorkflowStateId | null {
  const scopeCandidates: { scopeType: WorkflowScopeType; scopeId: string | null }[] =
    [];
  if (projectId) scopeCandidates.push({ scopeType: WORKFLOW_SCOPE_TYPES.byKey.Project, scopeId: projectId });
  scopeCandidates.push({ scopeType: WORKFLOW_SCOPE_TYPES.byKey.Space, scopeId: spaceId });
  scopeCandidates.push({ scopeType: WORKFLOW_SCOPE_TYPES.byKey.Workspace, scopeId: null });

  for (const candidate of scopeCandidates) {
    const row = ctx.db
      .select({ id: workflowStates.id })
      .from(workflowStates)
      .where(
        and(
          eq(workflowStates.workspaceId, workspaceId),
          eq(workflowStates.scopeType, candidate.scopeType),
          candidate.scopeId === null
            ? isNull(workflowStates.scopeId)
            : eq(workflowStates.scopeId, candidate.scopeId),
          eq(workflowStates.category, category),
        ),
      )
      .orderBy(desc(workflowStates.isDefault), asc(workflowStates.position))
      .limit(1)
      .get();
    if (row) return asWorkflowStateId(row.id);
  }
  return null;
}
