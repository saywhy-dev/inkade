import { and, asc, desc, eq, isNull, sql } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  WORKFLOW_SCOPE_TYPES,
  type CreateWorkflowStateInput,
  type ProjectId,
  type SpaceId,
  type SyncChangelogOp,
  type UpdateWorkflowStateInput,
  type WorkflowScopeType,
  type WorkflowStateCategory,
  type WorkflowStateId,
  type WorkflowStateRecord,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  WORKFLOW_STATE_CATEGORIES,
} from "@inkade/core";
import { projects, spaces, tasks, workflowStates } from "../../../../schema/sqlite.ts";
import type { ListWorkflowStatesOptions } from "../work.store.ts";
import { syncObjectRootTitleTrustSync } from "../../helpers/objects-root.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapWorkflowStateRow } from "../../mappers/work-items.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

const DEFAULT_WORKSPACE_STATES: readonly {
  readonly name: string; readonly category: WorkflowStateCategory;
  readonly color: string; readonly position: number; readonly isDefault: boolean;
}[] = [
  { name: "Triage", category: WORKFLOW_STATE_CATEGORIES.byKey.Triage, color: "slate", position: 0, isDefault: false },
  { name: "Backlog", category: WORKFLOW_STATE_CATEGORIES.byKey.Backlog, color: "slate", position: 10, isDefault: false },
  { name: "Todo", category: WORKFLOW_STATE_CATEGORIES.byKey.Unstarted, color: "indigo", position: 20, isDefault: true },
  { name: "In Progress", category: WORKFLOW_STATE_CATEGORIES.byKey.Started, color: "amber", position: 30, isDefault: false },
  { name: "Done", category: WORKFLOW_STATE_CATEGORIES.byKey.Completed, color: "emerald", position: 40, isDefault: false },
  { name: "Canceled", category: WORKFLOW_STATE_CATEGORIES.byKey.Canceled, color: "rose", position: 50, isDefault: false },
];

function buildScopeConds(workspaceId: string, scopeType: WorkflowScopeType, scopeId: string | null) {
  return [
    eq(workflowStates.workspaceId, workspaceId),
    eq(workflowStates.scopeType, scopeType),
    scopeId === null ? isNull(workflowStates.scopeId) : eq(workflowStates.scopeId, scopeId),
  ];
}

function resolveStateSpaceIdSync(
  ctx: SqliteRepoContext, workspaceId: string, scopeType: WorkflowScopeType, scopeId: string | null,
): SpaceId | null {
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && scopeId) return asSpaceId(scopeId);
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && scopeId) {
    const project = ctx.db.select({ spaceId: projects.spaceId }).from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, scopeId))).get();
    return project ? asSpaceId(project.spaceId) : null;
  }
  return null;
}

function emitWorkflowStateSync(
  ctx: SqliteRepoContext, workspaceId: string, stateIds: readonly string[],
  op: SyncChangelogOp, scopeType: WorkflowScopeType, scopeId: string | null, spaceId: SpaceId | null, ts: string,
): void {
  if (stateIds.length === 0) return;
  const scopeRootType = scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space || scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project ? scopeType : "workflow_state";
  recordSyncChangeSync(
    ctx.sqlite, workspaceId,
    stateIds.map((id) => ({
      entityType: "workflow_state" as const, entityId: id, op,
      scopeRootType, scopeRootId: scopeId ?? id, spaceId, occurredAt: ts,
    })),
    ts,
  );
}

function assertScopeTargetSync(
  ctx: SqliteRepoContext, workspaceId: string, scopeType: WorkflowScopeType, scopeId: string | null,
): SpaceId | null {
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) {
    if (scopeId !== null) throw new InkadeError("VALIDATION_ERROR", "scopeId must be null for workspace scope");
    return null;
  }
  if (!scopeId) throw new InkadeError("VALIDATION_ERROR", `scopeId is required for ${scopeType} scope`);
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) {
    const space = ctx.db.select({ id: spaces.id }).from(spaces)
      .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, scopeId))).get();
    if (!space) throw new InkadeError("NOT_FOUND", `Space "${scopeId}" not found`);
    return asSpaceId(space.id);
  }
  const project = ctx.db.select({ id: projects.id, spaceId: projects.spaceId }).from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, scopeId))).get();
  if (!project) throw new InkadeError("NOT_FOUND", `Project "${scopeId}" not found`);
  return asSpaceId(project.spaceId);
}

function clearDefaultInScopeSync(
  ctx: SqliteRepoContext, workspaceId: string, scopeType: WorkflowScopeType, scopeId: string | null, ts: string,
): void {
  const conds = [...buildScopeConds(workspaceId, scopeType, scopeId), eq(workflowStates.isDefault, true)];
  const prev = ctx.db.select({ id: workflowStates.id }).from(workflowStates).where(and(...conds)).all();
  if (prev.length === 0) return;
  ctx.db.update(workflowStates).set({ isDefault: false, updatedAt: ts }).where(and(...conds)).run();
  emitWorkflowStateSync(ctx, workspaceId, prev.map((r) => r.id), "put", scopeType, scopeId, resolveStateSpaceIdSync(ctx, workspaceId, scopeType, scopeId), ts);
}

function assertUniqueNameAndPosSync(
  ctx: SqliteRepoContext, workspaceId: string, scopeType: WorkflowScopeType, scopeId: string | null,
  name: string, position: number, excludeId?: string,
): void {
  const siblings = ctx.db
    .select({ id: workflowStates.id, name: workflowStates.name, position: workflowStates.position })
    .from(workflowStates)
    .where(and(...buildScopeConds(workspaceId, scopeType, scopeId)))
    .all();
  for (const row of siblings) {
    if (row.id === excludeId) continue;
    if (row.name === name) throw new InkadeError("CONFLICT", `Workflow state name "${name}" already exists in scope`);
    if (row.position === position) throw new InkadeError("CONFLICT", `Workflow state position ${position} already exists in scope`);
  }
}

function findScopedDefaultRowSync(
  ctx: SqliteRepoContext, workspaceId: string, scopeType: WorkflowScopeType,
  scopeId: string | null, category?: WorkflowStateCategory,
): typeof workflowStates.$inferSelect | null {
  const conds = [...buildScopeConds(workspaceId, scopeType, scopeId)];
  conds.push(category ? eq(workflowStates.category, category) : eq(workflowStates.isDefault, true));
  return ctx.db.select().from(workflowStates).where(and(...conds))
    .orderBy(desc(workflowStates.isDefault), asc(workflowStates.position), asc(workflowStates.id))
    .limit(1).get() ?? null;
}

function assertFallbackInLegalScopeSync(
  ctx: SqliteRepoContext, workspaceId: string,
  source: typeof workflowStates.$inferSelect, fallback: typeof workflowStates.$inferSelect,
): void {
  if (fallback.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return;
  if (source.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) {
    throw new InkadeError("VALIDATION_ERROR", "Workspace workflow state can only fall back to another workspace workflow state");
  }
  if (source.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) {
    if (fallback.scopeType !== WORKFLOW_SCOPE_TYPES.byKey.Space || fallback.scopeId !== source.scopeId) {
      throw new InkadeError("VALIDATION_ERROR", "Space workflow state fallback must belong to the same space or workspace scope");
    }
    return;
  }
  if (fallback.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project) {
    if (fallback.scopeId !== source.scopeId) {
      throw new InkadeError("VALIDATION_ERROR", "Project workflow state cannot fall back to a different project");
    }
    return;
  }
  const project = source.scopeId
    ? ctx.db.select({ spaceId: projects.spaceId }).from(projects)
        .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, source.scopeId))).get()
    : null;
  if (!project || fallback.scopeId !== project.spaceId) {
    throw new InkadeError("VALIDATION_ERROR", "Project workflow state space fallback must belong to the project's owning space");
  }
}

export function ensureWorkspaceDefaultStatesSync(
  ctx: SqliteRepoContext, workspaceId: string,
): readonly WorkflowStateRecord[] {
  const existing = ctx.db.select().from(workflowStates)
    .where(and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.scopeType, "workspace")))
    .orderBy(asc(workflowStates.position), asc(workflowStates.id)).all();
  if (existing.length > 0) return existing.map(mapWorkflowStateRow);

  const ts = nowIso();
  const rows: (typeof workflowStates.$inferSelect)[] = DEFAULT_WORKSPACE_STATES.map((spec) => ({
    id: createId(ID_PREFIXES.workflowState),
    workspaceId,
    scopeType: "workspace",
    scopeId: null,
    name: spec.name,
    category: spec.category,
    color: spec.color,
    position: spec.position,
    isDefault: spec.isDefault,
    createdAt: ts,
    updatedAt: ts,
  }));
  ctx.db.insert(workflowStates).values(rows).run();
  emitWorkflowStateSync(ctx, workspaceId, rows.map((r) => r.id), "put", "workspace", null, null, ts);
  return rows.map(mapWorkflowStateRow);
}

export class WorkflowStateOps {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listWorkflowStates(workspaceId: WorkspaceId, options?: ListWorkflowStatesOptions): Promise<readonly WorkflowStateRecord[]> {
    return syncToPromise(() => {
      const conds = [eq(workflowStates.workspaceId, workspaceId)];
      if (options?.scopeType) conds.push(eq(workflowStates.scopeType, options.scopeType));
      if (options?.scopeId !== undefined) {
        conds.push(options.scopeId === null ? isNull(workflowStates.scopeId) : eq(workflowStates.scopeId, options.scopeId));
      }
      if (options?.category) conds.push(eq(workflowStates.category, options.category));
      return this.ctx.db.select().from(workflowStates).where(and(...conds))
        .orderBy(asc(workflowStates.position), asc(workflowStates.createdAt), asc(workflowStates.id))
        .all().map(mapWorkflowStateRow);
    });
  }

  getWorkflowStateById(workspaceId: WorkspaceId, stateId: WorkflowStateId): Promise<WorkflowStateRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(workflowStates)
        .where(and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.id, stateId))).get();
      return row ? mapWorkflowStateRow(row) : null;
    });
  }

  getDefaultWorkflowState(
    workspaceId: WorkspaceId,
    options?: {
      readonly spaceId?: SpaceId | null | undefined;
      readonly projectId?: ProjectId | null | undefined;
      readonly category?: WorkflowStateCategory | undefined;
    },
  ): Promise<WorkflowStateRecord | null> {
    return syncToPromise(() => {
      let resolvedSpaceId = options?.spaceId ?? null;
      if (options?.projectId) {
        const projHit = findScopedDefaultRowSync(this.ctx, workspaceId, "project", options.projectId, options.category);
        if (projHit) return mapWorkflowStateRow(projHit);
        if (!resolvedSpaceId) resolvedSpaceId = resolveStateSpaceIdSync(this.ctx, workspaceId, "project", options.projectId);
      }
      if (resolvedSpaceId) {
        const spaceHit = findScopedDefaultRowSync(this.ctx, workspaceId, "space", resolvedSpaceId, options?.category);
        if (spaceHit) return mapWorkflowStateRow(spaceHit);
      }
      const wsHit = findScopedDefaultRowSync(this.ctx, workspaceId, "workspace", null, options?.category);
      return wsHit ? mapWorkflowStateRow(wsHit) : null;
    });
  }

  ensureWorkspaceDefaultStates(workspaceId: WorkspaceId): Promise<readonly WorkflowStateRecord[]> {
    return this.ctx.tx.runAtomic(() => ensureWorkspaceDefaultStatesSync(this.ctx, workspaceId));
  }

  createWorkflowState(
    workspaceId: WorkspaceId,
    input: CreateWorkflowStateInput,
    options?: { readonly id?: WorkflowStateId | undefined },
  ): Promise<WorkflowStateRecord> {
    return this.ctx.tx.runAtomic(() => {
      const scopeType = input.scopeType ?? "workspace";
      const scopeId = input.scopeId ?? null;
      const spaceId = assertScopeTargetSync(this.ctx, workspaceId, scopeType, scopeId);
      const name = input.name.trim();
      let position = input.position;
      if (position === undefined) {
        const maxRow = this.ctx.db
          .select({ maxPos: sql<number | null>`max(${workflowStates.position})` })
          .from(workflowStates).where(and(...buildScopeConds(workspaceId, scopeType, scopeId))).get();
        position = maxRow?.maxPos !== null && maxRow?.maxPos !== undefined ? Number(maxRow.maxPos) + 10 : 0;
      }
      assertUniqueNameAndPosSync(this.ctx, workspaceId, scopeType, scopeId, name, position);
      const ts = nowIso();
      const isDefault = Boolean(input.isDefault);
      if (isDefault) clearDefaultInScopeSync(this.ctx, workspaceId, scopeType, scopeId, ts);

      const row: typeof workflowStates.$inferSelect = {
        id: options?.id ?? createId(ID_PREFIXES.workflowState),
        workspaceId, scopeType, scopeId, name, category: input.category,
        color: input.color ?? "slate", position, isDefault, createdAt: ts, updatedAt: ts,
      };
      this.ctx.db.insert(workflowStates).values(row).run();
      emitWorkflowStateSync(this.ctx, workspaceId, [row.id], "put", scopeType, scopeId, spaceId, ts);
      return mapWorkflowStateRow(row);
    });
  }

  updateWorkflowState(
    workspaceId: WorkspaceId, stateId: WorkflowStateId, input: UpdateWorkflowStateInput,
  ): Promise<WorkflowStateRecord> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db.select().from(workflowStates)
        .where(and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.id, stateId))).get();
      if (!current) throw new InkadeError("NOT_FOUND", `Workflow state "${stateId}" not found`);

      const nextName = input.name !== undefined ? input.name.trim() : current.name;
      const nextPosition = input.position ?? current.position;
      assertUniqueNameAndPosSync(this.ctx, workspaceId, current.scopeType, current.scopeId, nextName, nextPosition, stateId);
      const ts = nowIso();
      const nextDefault = input.isDefault ?? current.isDefault;
      if (input.isDefault === true && !current.isDefault) {
        clearDefaultInScopeSync(this.ctx, workspaceId, current.scopeType, current.scopeId, ts);
      }

      const nextRow: typeof workflowStates.$inferSelect = {
        ...current,
        name: nextName,
        category: input.category ?? current.category,
        color: input.color ?? current.color,
        position: nextPosition,
        isDefault: nextDefault,
        updatedAt: ts,
      };
      this.ctx.db.update(workflowStates)
        .set({ name: nextRow.name, category: nextRow.category, color: nextRow.color, position: nextRow.position, isDefault: nextRow.isDefault, updatedAt: ts })
        .where(eq(workflowStates.id, stateId)).run();
      emitWorkflowStateSync(this.ctx, workspaceId, [stateId], "put", current.scopeType, current.scopeId, resolveStateSpaceIdSync(this.ctx, workspaceId, current.scopeType, current.scopeId), ts);
      return mapWorkflowStateRow(nextRow);
    });
  }

  deleteWithFallback(
    workspaceId: WorkspaceId, stateId: WorkflowStateId, fallbackStateId: WorkflowStateId,
  ): Promise<{ readonly migratedTasks: number }> {
    return this.ctx.tx.runAtomic(() => {
      if (stateId === fallbackStateId) {
        throw new InkadeError("VALIDATION_ERROR", "Fallback workflow state must be different from the state being deleted");
      }
      const source = this.ctx.db.select().from(workflowStates)
        .where(and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.id, stateId))).get();
      if (!source) throw new InkadeError("NOT_FOUND", `Workflow state "${stateId}" not found`);
      const fallback = this.ctx.db.select().from(workflowStates)
        .where(and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.id, fallbackStateId))).get();
      if (!fallback) throw new InkadeError("NOT_FOUND", `Fallback workflow state "${fallbackStateId}" not found`);
      assertFallbackInLegalScopeSync(this.ctx, workspaceId, source, fallback);

      const ts = nowIso();
      const affected = this.ctx.db
        .select({ id: tasks.id, spaceId: tasks.spaceId, sourceKind: tasks.sourceKind, trashedAt: tasks.trashedAt })
        .from(tasks).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.statusId, stateId))).all();

      if (affected.length > 0) {
        const updatedTasks = this.ctx.db.update(tasks).set({ statusId: fallbackStateId, version: sql`${tasks.version} + 1`, updatedAt: ts })
          .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.statusId, stateId)))
          .returning({ id: tasks.id, version: tasks.version })
          .all();
        for (const task of updatedTasks) {
          syncObjectRootTitleTrustSync(
            this.ctx.db,
            workspaceId,
            CORE_ENTITY_TYPES.byKey.Task,
            task.id,
            { version: task.version },
            ts,
          );
        }
        const taskChanges = affected.filter((t) => t.trashedAt === null).map((t) => ({
          entityType: "task" as const, entityId: t.id, op: "put" as const,
          scopeRootType: "task" as const, scopeRootId: t.id,
          spaceId: asSpaceId(t.spaceId), entitySubtype: t.sourceKind, occurredAt: ts,
        }));
        if (taskChanges.length > 0) recordSyncChangeSync(this.ctx.sqlite, workspaceId, taskChanges, ts);
      }
      this.ctx.db.update(tasks).set({ cancelRevertStatusId: null })
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.cancelRevertStatusId, stateId))).run();
      this.ctx.db.delete(workflowStates)
        .where(and(eq(workflowStates.workspaceId, workspaceId), eq(workflowStates.id, stateId))).run();
      emitWorkflowStateSync(this.ctx, workspaceId, [stateId], "del", source.scopeType, source.scopeId, resolveStateSpaceIdSync(this.ctx, workspaceId, source.scopeType, source.scopeId), ts);
      return { migratedTasks: affected.length };
    });
  }
}

