import { and, asc, desc, eq, gt, isNull, like, or, sql, type SQL } from "drizzle-orm";
import {
  asWorkflowStateId,
  InkadeError,
  type PaginatedTaskListResponse,
  type TaskId,
  type TaskRecord,
  type WorkflowStateCategory,
  type WorkflowStateId,
  type WorkspaceId,
} from "@inkade/core";
import { tasks, workflowStates } from "../../schema/sqlite.ts";
import type { ListTasksOptions } from "../ports/task.port.ts";
import {
  loadTagsForEntitiesSync,
  toSqlLikePattern,
  type SqliteRepoContext,
} from "./helpers/index.ts";
import { mapTaskRow } from "./mappers/work-items.ts";
import { buildEntityScopeConditions } from "./scope-pushdown.ts";

export interface DecodedTaskCursor {
  readonly orderKey: string;
  readonly id: string;
}

export function encodeTaskCursor(orderKey: string, id: string): string {
  return Buffer.from(JSON.stringify({ orderKey, id }), "utf8").toString("base64url");
}

export function decodeTaskCursor(cursor: string): DecodedTaskCursor {
  let raw = "";
  try {
    raw = Buffer.from(cursor, "base64url").toString("utf8");
  } catch {
    // intentional-fallback: treat malformed base64url cursor as validation error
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

export function buildTaskBaseConditionsSync(
  workspaceId: WorkspaceId,
  options?: ListTasksOptions,
): SQL[] | null {
  const scopeFilter = options?.scope;
  const scopeConds = buildEntityScopeConditions(
    workspaceId,
    ["task"],
    {
      ...scopeFilter,
      includeTrashed: scopeFilter?.includeTrashed ?? options?.includeTrashed ?? false,
    },
    {
      workspaceCol: tasks.workspaceId,
      spaceIdCol: tasks.spaceId,
      fixedEntityType: "task",
      entitySubtypeCol: tasks.sourceKind,
      entityIdCol: tasks.id,
      trashedAtCol: tasks.trashedAt,
      trustTierCol: tasks.trustTier,
    },
  );
  if (scopeConds === null) return null;

  const conds: SQL[] = [...scopeConds];
  if (options?.spaceId) conds.push(eq(tasks.spaceId, options.spaceId));
  if (options?.projectId) conds.push(eq(tasks.projectId, options.projectId));
  if (options?.milestoneId) conds.push(eq(tasks.milestoneId, options.milestoneId));
  if (options?.parentTaskId) conds.push(eq(tasks.parentTaskId, options.parentTaskId));
  if (options?.statusId) conds.push(eq(tasks.statusId, options.statusId));
  if (options?.priority) conds.push(eq(tasks.priority, options.priority));
  if (options?.assigneeId) conds.push(eq(tasks.assigneeId, options.assigneeId));
  if (options?.delegatedBindingId) {
    conds.push(eq(tasks.delegatedBindingId, options.delegatedBindingId));
  }
  if (options?.scheduledDate) conds.push(eq(tasks.scheduledDate, options.scheduledDate));
  if (options?.dueDate) conds.push(eq(tasks.dueDate, options.dueDate));
  if (options?.statusCategory) {
    conds.push(
      sql`EXISTS (SELECT 1 FROM workflow_states ws WHERE ws.id = ${tasks.statusId} AND ws.category = ${options.statusCategory})`,
    );
  }
  const includeDone =
    options?.includeCompleted === true ||
    options?.statusCategory === "completed" ||
    options?.statusCategory === "canceled";
  if (!includeDone) {
    conds.push(isNull(tasks.completedAt), isNull(tasks.canceledAt));
  }
  if (options?.tag) {
    conds.push(
      sql`EXISTS (SELECT 1 FROM entity_tags et WHERE et.workspace_id = ${workspaceId} AND et.entity_type = 'task' AND et.entity_id = ${tasks.id} AND et.deleted_at IS NULL AND et.tag_key = ${options.tag})`,
    );
  }
  const trimmedQ = options?.q?.trim();
  if (trimmedQ) {
    const pattern = toSqlLikePattern(trimmedQ);
    const searchExpr = or(
      like(tasks.taskKey, pattern),
      like(tasks.title, pattern),
      like(tasks.descriptionText, pattern),
    );
    if (searchExpr) conds.push(searchExpr);
  }
  return conds;
}

export function listTasksSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  options?: ListTasksOptions,
): PaginatedTaskListResponse {
  const baseConds = buildTaskBaseConditionsSync(workspaceId, options);
  if (baseConds === null) {
    return { tasks: [], total: 0, hasMore: false, nextCursor: null };
  }
  const limit = Math.max(1, Math.min(200, options?.limit ?? 50));
  const offset = options?.cursor ? 0 : Math.max(0, options?.offset ?? 0);
  const totalRow = ctx.db
    .select({ count: sql<number>`count(*)` })
    .from(tasks)
    .where(and(...baseConds))
    .get();
  const total = totalRow?.count ?? 0;

  const pageConds: SQL[] = [...baseConds];
  if (options?.cursor) {
    const decoded = decodeTaskCursor(options.cursor);
    const cursorCond = or(
      gt(tasks.orderKey, decoded.orderKey),
      and(eq(tasks.orderKey, decoded.orderKey), gt(tasks.id, decoded.id)),
    );
    if (cursorCond) pageConds.push(cursorCond);
  }

  const rows = ctx.db
    .select()
    .from(tasks)
    .where(and(...pageConds))
    .orderBy(asc(tasks.orderKey), asc(tasks.id))
    .limit(limit)
    .offset(offset)
    .all();

  let hasMore = false;
  if (options?.cursor) {
    const afterRow = ctx.db
      .select({ count: sql<number>`count(*)` })
      .from(tasks)
      .where(and(...pageConds))
      .get();
    hasMore = (afterRow?.count ?? 0) > rows.length;
  } else {
    hasMore = offset + rows.length < total;
  }

  const lastRow = rows[rows.length - 1];
  const nextCursor = hasMore && lastRow ? encodeTaskCursor(lastRow.orderKey, lastRow.id) : null;
  return {
    tasks: hydrateTaskRowsSync(ctx, workspaceId, rows),
    total,
    hasMore,
    nextCursor,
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
  const conds = buildTaskBaseConditionsSync(workspaceId, {
    parentTaskId,
    includeCompleted: true,
    scope,
  });
  if (conds === null) return [];
  const rows = ctx.db
    .select()
    .from(tasks)
    .where(and(...conds))
    .orderBy(asc(tasks.orderKey), asc(tasks.id))
    .all();
  return hydrateTaskRowsSync(ctx, workspaceId, rows);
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
  const scopeCandidates: { scopeType: "project" | "space" | "workspace"; scopeId: string | null }[] =
    [];
  if (projectId) scopeCandidates.push({ scopeType: "project", scopeId: projectId });
  scopeCandidates.push({ scopeType: "space", scopeId: spaceId });
  scopeCandidates.push({ scopeType: "workspace", scopeId: null });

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
