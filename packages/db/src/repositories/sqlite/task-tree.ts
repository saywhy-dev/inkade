import { and, asc, desc, eq, inArray, isNull, sql } from "drizzle-orm";
import {
  asSpaceId,
  asWorkflowStateId,
  asWorkspaceId,
  InkadeError,
  WORKFLOW_SCOPE_TYPES,
  type ContentTrustTier,
  type ProjectId,
  type SpaceId,
  type TaskId,
  type TaskSourceKind,
  type WorkflowScopeType,
  type WorkflowStateCategory,
  type WorkflowStateId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
  WORKFLOW_STATE_CATEGORIES,
} from "@inkade/core";
import { projectMilestones, projects, spaces, tasks, workflowStates } from "../../schema/sqlite.ts";
import { orphanIncomingEntityLinksSync } from "./stores/prose-tree/document-lifecycle.ts";
import {
  deleteObjectRootSync, syncObjectRootTitleTrustSync, syncObjectRootTrashStateSync, upsertObjectRootSync,
} from "./helpers/objects-root.ts";
import {
  chunkIdsForInArray, deleteEntitySearchIndexSync, loadTagsForEntitiesSync,
  migrateEntitySpaceSync, nowIso, upsertSearchIndexAndFtsSync, type SqliteRepoContext,
} from "./helpers/index.ts";
import {
  deleteScopeRootChildChecksumsSync, recordRestoredEntityChildrenSync,
  recordSyncChangeSync,
} from "./sync-tracker.ts";
import { collectTaskSubtreeRowsSync, findWorkflowStateByCategorySync } from "./task-queries.ts";
import type { TaskSequenceAllocation } from "./stores/work.store.ts";
import { ensureWorkspaceDefaultStatesSync } from "./stores/work/workflow-state-ops.ts";

const MAX_TASK_TREE_DEPTH = 64;
const DEFAULT_WORKSPACE_KEY_PREFIX = "TSK";
const WORKSPACE_COUNTER_SCOPE_KEY = "ws";

export function assertTaskSpaceAndProjectSync(
  ctx: SqliteRepoContext, workspaceId: string, spaceId: string, projectId: string | null,
): { readonly keyPrefix: string | null } {
  const spaceRow = ctx.db.select({ id: spaces.id }).from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
  if (!spaceRow) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
  if (projectId === null) return { keyPrefix: null };

  const proj = ctx.db.select({ id: projects.id, spaceId: projects.spaceId, keyPrefix: projects.keyPrefix })
    .from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).get();
  if (!proj) throw new InkadeError("NOT_FOUND", `Project "${projectId}" not found`);
  if (proj.spaceId !== spaceId) {
    throw new InkadeError("VALIDATION_ERROR", `Task spaceId "${spaceId}" must match project spaceId "${proj.spaceId}"`);
  }
  return { keyPrefix: proj.keyPrefix };
}

export function assertTaskMilestoneSync(
  ctx: SqliteRepoContext, workspaceId: string, projectId: string | null, milestoneId: string | null,
): void {
  if (milestoneId === null) return;
  if (projectId === null) throw new InkadeError("VALIDATION_ERROR", "Cannot assign milestone without projectId");
  const milestone = ctx.db.select({ id: projectMilestones.id, projectId: projectMilestones.projectId })
    .from(projectMilestones).where(and(eq(projectMilestones.workspaceId, workspaceId), eq(projectMilestones.id, milestoneId))).get();
  if (!milestone) throw new InkadeError("NOT_FOUND", `Project milestone "${milestoneId}" not found`);
  if (milestone.projectId !== projectId) throw new InkadeError("VALIDATION_ERROR", "Milestone belongs to a different project");
}

export function assertTaskStatusInScopeSync(
  ctx: SqliteRepoContext, workspaceId: string, statusId: string, spaceId: string, projectId: string | null,
): typeof workflowStates.$inferSelect {
  const row = ctx.db.select().from(workflowStates)
    .where(and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.id, statusId))).get();
  if (!row) throw new InkadeError("NOT_FOUND", `Workflow state "${statusId}" not found`);
  if (row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && row.scopeId !== spaceId) {
    throw new InkadeError("VALIDATION_ERROR", `Workflow state "${statusId}" belongs to space "${row.scopeId}" instead of "${spaceId}"`);
  }
  if (row.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && (projectId === null || row.scopeId !== projectId)) {
    throw new InkadeError("VALIDATION_ERROR", `Workflow state "${statusId}" belongs to project "${row.scopeId}" and is out of scope`);
  }
  return row;
}

export function resolveDefaultWorkflowStateForTaskSync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, spaceId: string, projectId: string | null,
): WorkflowStateId {
  const scopes: { scopeType: WorkflowScopeType; scopeId: string | null }[] = [];
  if (projectId) scopes.push({ scopeType: WORKFLOW_SCOPE_TYPES.byKey.Project, scopeId: projectId });
  scopes.push({ scopeType: WORKFLOW_SCOPE_TYPES.byKey.Space, scopeId: spaceId }, { scopeType: WORKFLOW_SCOPE_TYPES.byKey.Workspace, scopeId: null });
  for (const s of scopes) {
    const row = ctx.db.select({ id: workflowStates.id }).from(workflowStates)
      .where(and(
        eq(workflowStates.workspaceId, workspaceId),
        eq(workflowStates.scopeType, s.scopeType),
        s.scopeId === null ? isNull(workflowStates.scopeId) : eq(workflowStates.scopeId, s.scopeId),
      ))
      .orderBy(desc(workflowStates.isDefault), asc(workflowStates.position)).limit(1).get();
    if (row) return asWorkflowStateId(row.id);
  }
  const seeded = ensureWorkspaceDefaultStatesSync(ctx, workspaceId);
  const preferred = seeded.find((s) => s.isDefault) ?? seeded[0];
  if (!preferred) throw new InkadeError("CONFLICT", "No workflow states exist for workspace");
  return preferred.id;
}

export function resolveTaskStatusTransitionSync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, existing: typeof tasks.$inferSelect,
  spaceId: string, projectId: string | null,
  flags: { readonly explicitStatusId?: WorkflowStateId | undefined; readonly completed?: boolean | undefined; readonly canceled?: boolean | undefined },
): { readonly statusId: string; readonly category: WorkflowStateCategory } {
  if (flags.explicitStatusId !== undefined) {
    const state = assertTaskStatusInScopeSync(ctx, workspaceId, flags.explicitStatusId, spaceId, projectId);
    return { statusId: state.id, category: state.category };
  }
  if (flags.completed === true) {
    const id = findWorkflowStateByCategorySync(ctx, workspaceId, spaceId, projectId, "completed");
    if (id) return { statusId: id, category: WORKFLOW_STATE_CATEGORIES.byKey.Completed };
  }
  if (flags.canceled === true) {
    const id = findWorkflowStateByCategorySync(ctx, workspaceId, spaceId, projectId, "canceled");
    if (id) return { statusId: id, category: WORKFLOW_STATE_CATEGORIES.byKey.Canceled };
  }
  if (flags.completed === false || flags.canceled === false) {
    const id = findWorkflowStateByCategorySync(ctx, workspaceId, spaceId, projectId, "unstarted")
      ?? resolveDefaultWorkflowStateForTaskSync(ctx, workspaceId, spaceId, projectId);
    const state = assertTaskStatusInScopeSync(ctx, workspaceId, id, spaceId, projectId);
    return { statusId: state.id, category: state.category };
  }
  const current = assertTaskStatusInScopeSync(ctx, workspaceId, existing.statusId, spaceId, projectId);
  return { statusId: current.id, category: current.category };
}

export function assertTaskParentCycleSync(
  ctx: SqliteRepoContext, workspaceId: string, taskId: string, parentTaskId: string | null,
): number {
  if (parentTaskId === null) return 0;
  if (parentTaskId === taskId) throw new InkadeError("VALIDATION_ERROR", "Task cannot be its own parent");
  const visited = new Set<string>([taskId]);
  let cursor: string | null = parentTaskId;
  let hops = 0;
  while (cursor !== null) {
    if (visited.has(cursor)) throw new InkadeError("VALIDATION_ERROR", "Task hierarchy cycle detected");
    visited.add(cursor);
    const parentRow = ctx.db.select({ id: tasks.id, parentTaskId: tasks.parentTaskId, trashedAt: tasks.trashedAt })
      .from(tasks).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, cursor))).get();
    if (!parentRow) throw new InkadeError("NOT_FOUND", `Parent task "${cursor}" not found`);
    if (cursor === parentTaskId && parentRow.trashedAt !== null) {
      throw new InkadeError("VALIDATION_ERROR", "Cannot attach task under a trashed parent");
    }
    hops += 1;
    if (hops > MAX_TASK_TREE_DEPTH) {
      throw new InkadeError("VALIDATION_ERROR", `Task nesting exceeds maximum depth of ${MAX_TASK_TREE_DEPTH}`);
    }
    cursor = parentRow.parentTaskId;
  }
  const subtree = collectTaskSubtreeRowsSync(ctx, workspaceId, taskId);
  const maxOffset = subtree.reduce((acc, row) => Math.max(acc, row.depth), 0);
  if (hops + maxOffset > MAX_TASK_TREE_DEPTH) {
    throw new InkadeError("VALIDATION_ERROR", `Task subtree depth (${hops + maxOffset}) exceeds maximum of ${MAX_TASK_TREE_DEPTH}`);
  }
  return hops;
}

export function syncDescendantDepthsSync(
  ctx: SqliteRepoContext, workspaceId: string, rootTaskId: string, rootDepth: number, ts: string,
): void {
  const wsId = asWorkspaceId(workspaceId);
  for (const row of collectTaskSubtreeRowsSync(ctx, workspaceId, rootTaskId)) {
    if (row.id === rootTaskId) continue;
    const updated = ctx.db.update(tasks).set({ treeDepth: rootDepth + row.depth, version: sql`${tasks.version} + 1`, updatedAt: ts })
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, row.id)))
      .returning({ version: tasks.version })
      .get();
    if (updated) {
      syncObjectRootTitleTrustSync(
        ctx.db,
        wsId,
        CORE_ENTITY_TYPES.byKey.Task,
        row.id,
        { version: updated.version },
        ts,
      );
    }
  }
}

export function allocateTaskSequenceSync(
  ctx: SqliteRepoContext, workspaceId: string, projectId: ProjectId | null,
  explicitSeq?: number | null, explicitTaskKey?: string | null,
): TaskSequenceAllocation {
  let prefix = DEFAULT_WORKSPACE_KEY_PREFIX;
  if (projectId !== null) {
    const proj = ctx.db.select({ keyPrefix: projects.keyPrefix }).from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projectId))).get();
    if (!proj) throw new InkadeError("NOT_FOUND", `Project "${projectId}" not found`);
    prefix = proj.keyPrefix;
  }
  if (typeof explicitSeq === "number" && Number.isInteger(explicitSeq) && explicitSeq > 0) {
    ctx.sqlite.prepare(
      `INSERT INTO task_sequence_counters (workspace_id, scope_key, next_seq) VALUES (?, ?, ?)
       ON CONFLICT(workspace_id, scope_key) DO UPDATE SET next_seq = MAX(task_sequence_counters.next_seq, excluded.next_seq)`,
    ).run(workspaceId, WORKSPACE_COUNTER_SCOPE_KEY, explicitSeq);
    return { sequenceNumber: explicitSeq, taskKey: explicitTaskKey ?? `${prefix}-${explicitSeq}` };
  }
  const row = ctx.sqlite.prepare(
    `INSERT INTO task_sequence_counters (workspace_id, scope_key, next_seq) VALUES (?, ?, 1)
     ON CONFLICT(workspace_id, scope_key) DO UPDATE SET next_seq = next_seq + 1
     RETURNING next_seq AS nextSeq`,
  ).get(workspaceId, WORKSPACE_COUNTER_SCOPE_KEY) as { nextSeq: number } | null;
  if (!row) throw new InkadeError("CONFLICT", "Failed to allocate workspace task sequence number");
  return { sequenceNumber: row.nextSeq, taskKey: explicitTaskKey ?? `${prefix}-${row.nextSeq}` };
}

export function syncTaskIndexAndChangeSync(
  ctx: SqliteRepoContext,
  input: {
    readonly workspaceId: string; readonly taskId: string; readonly spaceId: string;
    readonly projectId: string | null; readonly sourceKind: TaskSourceKind;
    readonly trustTier: ContentTrustTier; readonly title: string; readonly descriptionText: string;
    readonly taskKey: string | null; readonly tags: readonly string[];
    readonly trashedAt: string | null; readonly occurredAt: string; readonly ensureRoot?: boolean;
  },
): void {
  const spaceId = asSpaceId(input.spaceId);
  if (input.ensureRoot) {
    upsertObjectRootSync(ctx.db, {
      workspaceId: asWorkspaceId(input.workspaceId), entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: input.taskId,
      spaceId, trashedAt: input.trashedAt, title: input.title, summary: input.descriptionText,
      trustTier: input.trustTier, updatedAt: input.occurredAt,
    });
  }
  if (input.trashedAt !== null) {
    deleteEntitySearchIndexSync(ctx.sqlite, "task", input.taskId);
    recordSyncChangeSync(ctx.sqlite, input.workspaceId, [{
      entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: input.taskId, op: SYNC_CHANGELOG_OPS.byKey.Del, scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
      scopeRootId: input.taskId, spaceId, entitySubtype: input.sourceKind, occurredAt: input.occurredAt,
    }], input.occurredAt);
    return;
  }
  const body = [input.taskKey ?? "", input.descriptionText, ...input.tags].filter(Boolean).join("\n");
  upsertSearchIndexAndFtsSync(ctx.sqlite, {
    entityKey: `tsk:${input.taskId}`, workspaceId: input.workspaceId, entityType: CORE_ENTITY_TYPES.byKey.Task,
    entitySubtype: input.sourceKind, entityId: input.taskId, scopeRootId: input.taskId,
    projectId: input.projectId, spaceId: input.spaceId, trustTier: input.trustTier,
    trashedAt: null, updatedAt: input.occurredAt, title: input.title, body,
  });
  recordSyncChangeSync(ctx.sqlite, input.workspaceId, [{
    entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: input.taskId, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
    scopeRootId: input.taskId, spaceId, entitySubtype: input.sourceKind, occurredAt: input.occurredAt,
  }], input.occurredAt);
}

export function trashTaskTreeSync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, rootTaskId: TaskId, ts = nowIso(),
): string[] {
  const subtree = collectTaskSubtreeRowsSync(ctx, workspaceId, rootTaskId);
  if (subtree.length === 0) throw new InkadeError("NOT_FOUND", `Task "${rootTaskId}" not found`);
  const activeIds = subtree.map((row) => row.id);
  const updatedVersions = new Map<string, number>();
  for (const chunk of chunkIdsForInArray(activeIds)) {
    const updatedRows = ctx.db.update(tasks).set({ trashedAt: ts, version: sql`${tasks.version} + 1`, updatedAt: ts })
      .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, chunk)))
      .returning({ id: tasks.id, version: tasks.version })
      .all();
    for (const updated of updatedRows) updatedVersions.set(updated.id, updated.version);
  }
  const entries = subtree.map((row) => {
    syncObjectRootTrashStateSync(ctx.db, workspaceId, "task", row.id, ts, undefined, {
      updatedAt: ts,
      version: updatedVersions.get(row.id),
    });
    deleteEntitySearchIndexSync(ctx.sqlite, "task", row.id);
    return {
      entityType: "task" as const, entityId: row.id, op: "del" as const,
      scopeRootType: "task" as const, scopeRootId: row.id,
      spaceId: asSpaceId(row.spaceId), entitySubtype: row.sourceKind, occurredAt: ts,
    };
  });
  recordSyncChangeSync(ctx.sqlite, workspaceId, entries, ts);
  return activeIds;
}

export function restoreTaskSync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, taskId: TaskId, ts = nowIso(),
): void {
  const row = ctx.db.select().from(tasks).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId))).get();
  if (!row) throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
  if (row.parentTaskId) {
    const parent = ctx.db.select({ trashedAt: tasks.trashedAt }).from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, row.parentTaskId))).get();
    if (!parent || parent.trashedAt !== null) {
      throw new InkadeError("VALIDATION_ERROR", "Cannot restore subtask while parent task is trashed");
    }
  }
  const updated = ctx.db.update(tasks).set({ trashedAt: null, version: sql`${tasks.version} + 1`, updatedAt: ts })
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId)))
    .returning({ version: tasks.version })
    .get();
  syncObjectRootTrashStateSync(ctx.db, workspaceId, "task", taskId, null, undefined, {
    updatedAt: ts,
    version: updated?.version,
  });
  const tagsMap = loadTagsForEntitiesSync(ctx.db, workspaceId, "task", [taskId]);
  syncTaskIndexAndChangeSync(ctx, {
    workspaceId, taskId, spaceId: row.spaceId, projectId: row.projectId, sourceKind: row.sourceKind,
    trustTier: row.trustTier, title: row.title, descriptionText: row.descriptionText,
    taskKey: row.taskKey, tags: tagsMap.get(taskId) ?? [], trashedAt: null, occurredAt: ts,
  });
  recordRestoredEntityChildrenSync(ctx.sqlite, workspaceId, {
    entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: taskId, spaceId: asSpaceId(row.spaceId), entitySubtype: row.sourceKind,
  });
}

export function hardDeleteTaskTreeSync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, rootTaskId: TaskId,
): TaskId[] {
  const subtree = collectTaskSubtreeRowsSync(ctx, workspaceId, rootTaskId);
  if (subtree.length === 0) throw new InkadeError("NOT_FOUND", `Task "${rootTaskId}" not found`);
  const ts = nowIso();
  const leafToRoot = [...subtree].reverse();
  orphanIncomingEntityLinksSync(ctx, workspaceId, "task", leafToRoot.map((n) => n.id), ts);
  // `tasks.delegated_binding_id` is ON DELETE RESTRICT: clear it in the same transaction
  // before deleting any task row (bottom-up) so a bound subtree can always be hard-deleted.
  ctx.sqlite
    .query(
      `UPDATE tasks SET delegated_binding_id = NULL
       WHERE workspace_id = ? AND id IN (${leafToRoot.map(() => "?").join(", ")})`,
    )
    .run(workspaceId, ...leafToRoot.map((node) => node.id));
  const deletedIds: TaskId[] = [];
  for (const node of leafToRoot) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [{
      entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: node.id, op: SYNC_CHANGELOG_OPS.byKey.Del, scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
      scopeRootId: node.id, spaceId: asSpaceId(node.spaceId), entitySubtype: node.sourceKind, occurredAt: ts,
    }], ts);
    deleteScopeRootChildChecksumsSync(ctx.sqlite, workspaceId, "task", node.id);
    deleteEntitySearchIndexSync(ctx.sqlite, "task", node.id);
    // Delete child-first task row before entity_root so delegated_binding_id RESTRICT does not block CASCADE.
    ctx.db.delete(tasks).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, node.id))).run();
    deleteObjectRootSync(ctx.db, workspaceId, "task", node.id);
    deletedIds.push(node.id as TaskId);
  }
  return deletedIds;
}

export function moveSpaceForProjectTasksSync(
  ctx: SqliteRepoContext, workspaceId: string, projectId: ProjectId, spaceId: SpaceId,
): number {
  const space = ctx.db.select({ id: spaces.id }).from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
  if (!space) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
  const affected = ctx.db.select({
    id: tasks.id, title: tasks.title, descriptionText: tasks.descriptionText, taskKey: tasks.taskKey,
    sourceKind: tasks.sourceKind, trustTier: tasks.trustTier, trashedAt: tasks.trashedAt,
  }).from(tasks).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.projectId, projectId))).all();
  if (affected.length === 0) return 0;

  const ts = nowIso();
  const wsId = asWorkspaceId(workspaceId);
  const tagsMap = loadTagsForEntitiesSync(ctx.db, workspaceId, "task", affected.map((r) => r.id));
  const updatedTasks = ctx.db.update(tasks).set({ spaceId, version: sql`${tasks.version} + 1`, updatedAt: ts })
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.projectId, projectId)))
    .returning({ id: tasks.id, version: tasks.version })
    .all();
  for (const task of updatedTasks) {
    syncObjectRootTitleTrustSync(
      ctx.db,
      wsId,
      CORE_ENTITY_TYPES.byKey.Task,
      task.id,
      { version: task.version },
      ts,
    );
  }

  migrateEntitySpaceSync(
    ctx,
    workspaceId,
    "task",
    affected.map((r) => r.id),
    spaceId,
    ts,
  );
  for (const row of affected) {
    if (row.trashedAt === null) {
      syncTaskIndexAndChangeSync(ctx, {
        workspaceId, taskId: row.id, spaceId, projectId, sourceKind: row.sourceKind, trustTier: row.trustTier,
        title: row.title, descriptionText: row.descriptionText, taskKey: row.taskKey,
        tags: tagsMap.get(row.id) ?? [], trashedAt: null, occurredAt: ts,
      });
    }
  }
  return affected.length;
}
