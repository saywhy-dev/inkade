import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import {
  asSpaceId,
  asTaskId,
  createId,
  createOrderKeyBetween,
  createTaskInputSchema,
  ID_PREFIXES,
  InkadeError,
  markdownToPlainText,
  resolveTaskScheduleSpan,
  updateTaskInputSchema,
  WORKFLOW_STATE_CATEGORIES,
  type BatchUpdateTasksInput,
  type CreateTaskInput,
  type PaginatedTaskListResponse,
  type ProjectId,
  type RescheduleTaskInput,
  type SpaceId,
  type TaskId,
  type TaskProjectionStats,
  type TaskRecord,
  type ThreadBindingId,
  type UpdateTaskInput,
  type WorkflowStateCategory,
  type WorkflowStateId,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
} from "@inkade/core";
import { adeThreadBindings, tasks } from "../../../../schema/sqlite.ts";
import { syncObjectRootTitleTrustSync, upsertObjectRootSync } from "../../helpers/objects-root.ts";
import type {
  CreateTaskRepoOptions,
  ListTasksOptions,
  TaskSequenceAllocation,
  UpdateTaskRepoOptions,
} from "../work.store.ts";
import {
  loadTagsForEntitiesSync, migrateEntitySpaceSync, nowIso, replaceEntityTagsSync, syncToPromise,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import { buildEntityScopeConditions, type EntityScopePushdownFilter } from "../../scope-pushdown.ts";
import {
  getTaskByIdSync, getTaskByKeySync, getTaskStatsSync, getTaskSubtreeSync, hydrateTaskRowsSync, listSubtasksSync, listTasksSync,
} from "../../task-queries.ts";
import {
  allocateTaskSequenceSync, assertTaskMilestoneSync, assertTaskParentCycleSync,
  assertTaskSpaceAndProjectSync, assertTaskStatusInScopeSync, hardDeleteTaskTreeSync,
  moveSpaceForProjectTasksSync, resolveDefaultWorkflowStateForTaskSync, resolveTaskStatusTransitionSync,
  restoreTaskSync, syncDescendantDepthsSync, syncTaskIndexAndChangeSync, trashTaskTreeSync,
} from "../../task-tree.ts";

function serializePropertiesPatch(properties: Record<string, unknown> | null | undefined, existingJson: string | null): string | null {
  if (properties === undefined) return existingJson;
  return properties === null ? null : JSON.stringify(properties);
}

/** Patch semantics: an omitted field keeps the stored value. */
function definedOr<T>(value: T | undefined, fallback: T): T {
  return value === undefined ? fallback : value;
}

/** Patch semantics for nullable columns: an explicit `null` clears the column, omission keeps it. */
function notUndefinedOrNull<T>(value: T | null | undefined, fallback: T | null): T | null {
  return value === undefined ? fallback : value;
}

function resolveStatusTimingForUpdate(
  existing: typeof tasks.$inferSelect, input: UpdateTaskInput, statusCategory: WorkflowStateCategory,
  ts: string, options?: UpdateTaskRepoOptions,
): { readonly completedAt: string | null; readonly canceledAt: string | null } {
  if (options?.completedAt !== undefined || options?.canceledAt !== undefined) {
    return {
      completedAt: options.completedAt !== undefined ? options.completedAt : existing.completedAt,
      canceledAt: options.canceledAt !== undefined ? options.canceledAt : existing.canceledAt,
    };
  }
  if (statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Completed || input.completed === true) return { completedAt: existing.completedAt ?? ts, canceledAt: null };
  if (statusCategory === WORKFLOW_STATE_CATEGORIES.byKey.Canceled || input.canceled === true) return { completedAt: null, canceledAt: existing.canceledAt ?? ts };
  return { completedAt: null, canceledAt: null };
}

async function resolveQuickCreateFields(rawInput: CreateTaskInput) {
  const parsed = createTaskInputSchema.parse(rawInput);
  const refDate = parsed.referenceDate ? new Date(`${parsed.referenceDate}T12:00:00`) : new Date();
  let quick = null;
  if (parsed.parseQuickSyntax) {
    const { parseQuickTaskSyntax } = await import("@inkade/core/schedule-runtime");
    quick = parseQuickTaskSyntax(parsed.title, refDate);
  }
  const scheduleSpan = resolveTaskScheduleSpan({
    scheduledDate: rawInput.scheduledDate !== undefined ? (parsed.scheduledDate ?? null) : (quick?.scheduledDate ?? null),
    scheduledEndDate: parsed.scheduledEndDate,
  });
  return {
    parsed,
    title: (quick?.title ?? parsed.title).trim(),
    priority: rawInput.priority ?? quick?.priority ?? "none",
    scheduledDate: scheduleSpan.scheduledDate,
    scheduledEndDate: scheduleSpan.scheduledEndDate,
    scheduledSlot: rawInput.scheduledSlot !== undefined ? parsed.scheduledSlot : (quick?.scheduledSlot ?? null),
    scheduledStartMin: rawInput.scheduledStartMin !== undefined ? parsed.scheduledStartMin : (quick?.scheduledStartMin ?? null),
    durationMin: rawInput.durationMin !== undefined ? parsed.durationMin : (quick?.durationMin ?? null),
    dueDate: rawInput.dueDate !== undefined ? parsed.dueDate : (quick?.dueDate ?? null),
    dueTimeMin: rawInput.dueTimeMin !== undefined ? parsed.dueTimeMin : (quick?.dueTimeMin ?? null),
    recurrenceRule: rawInput.recurrenceRule !== undefined ? parsed.recurrenceRule : (quick?.recurrenceRule ?? null),
    mergedTags: Array.from(new Set([...parsed.tags, ...(quick?.tags ?? [])])),
  };
}

function applySingleTaskUpdateSync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, existing: typeof tasks.$inferSelect,
  input: UpdateTaskInput, ts: string, options?: UpdateTaskRepoOptions,
): TaskRecord {
  if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
    throw new InkadeError("CONFLICT", `Task "${existing.id}" version conflict`);
  }
  const spaceId = definedOr(input.spaceId, existing.spaceId);
  const projectId = notUndefinedOrNull(input.projectId, existing.projectId);
  const milestoneId = notUndefinedOrNull(input.milestoneId, existing.milestoneId);
  const parentTaskId = notUndefinedOrNull(input.parentTaskId, existing.parentTaskId);
  assertTaskSpaceAndProjectSync(ctx, workspaceId, spaceId, projectId);
  assertTaskMilestoneSync(ctx, workspaceId, projectId, milestoneId);

  const treeDepth = parentTaskId !== existing.parentTaskId
    ? assertTaskParentCycleSync(ctx, workspaceId, existing.id, parentTaskId)
    : existing.treeDepth;
  const statusInfo = resolveTaskStatusTransitionSync(ctx, workspaceId, existing, spaceId, projectId, {
    explicitStatusId: options?.statusId ?? input.statusId, completed: input.completed, canceled: input.canceled,
  });
  const timing = resolveStatusTimingForUpdate(existing, input, statusInfo.category, ts, options);
  const title = input.title !== undefined ? input.title.trim() : existing.title;
  const descMd = definedOr(input.descriptionMarkdown, existing.descriptionMarkdown);
  const descText = input.descriptionMarkdown === undefined ? existing.descriptionText : markdownToPlainText(descMd);
  const trashedNow = input.trashed === true && existing.trashedAt === null;
  const restoredNow = input.trashed === false && existing.trashedAt !== null;
  const nextVersion = trashedNow || restoredNow ? existing.version : existing.version + 1;
  const trustTier = options?.trustTier ?? existing.trustTier;
  const scheduleSpan = resolveTaskScheduleSpan({
    scheduledDate: notUndefinedOrNull(input.scheduledDate, existing.scheduledDate),
    scheduledEndDate: notUndefinedOrNull(input.scheduledEndDate, existing.scheduledEndDate),
  });
  const clearedSchedule = input.scheduledDate === null;

  ctx.db.update(tasks).set({
    spaceId, projectId, milestoneId, parentTaskId, treeDepth,
    orderKey: definedOr(input.orderKey, existing.orderKey), title, descriptionMarkdown: descMd, descriptionText: descText,
    statusId: statusInfo.statusId,
    cancelRevertStatusId: notUndefinedOrNull(options?.cancelRevertStatusId, existing.cancelRevertStatusId),
    priority: definedOr(input.priority, existing.priority),
    assigneeId: notUndefinedOrNull(input.assigneeId, existing.assigneeId),
    estimate: notUndefinedOrNull(input.estimate, existing.estimate),
    scheduledDate: scheduleSpan.scheduledDate,
    scheduledEndDate: scheduleSpan.scheduledEndDate,
    scheduledSlot: clearedSchedule ? null : notUndefinedOrNull(input.scheduledSlot, existing.scheduledSlot),
    scheduledStartMin: clearedSchedule ? null : notUndefinedOrNull(input.scheduledStartMin, existing.scheduledStartMin),
    durationMin: clearedSchedule ? null : notUndefinedOrNull(input.durationMin, existing.durationMin),
    dueDate: notUndefinedOrNull(input.dueDate, existing.dueDate),
    dueTimeMin: notUndefinedOrNull(input.dueTimeMin, existing.dueTimeMin),
    timezone: definedOr(input.timezone, existing.timezone),
    recurrenceRule: notUndefinedOrNull(input.recurrenceRule, existing.recurrenceRule),
    recurrenceMode: definedOr(input.recurrenceMode, existing.recurrenceMode),
    spawnedNextTaskId: notUndefinedOrNull(options?.spawnedNextTaskId, existing.spawnedNextTaskId),
    trustTier, propertiesJson: serializePropertiesPatch(input.properties, existing.propertiesJson),
    version: nextVersion, completedAt: timing.completedAt, canceledAt: timing.canceledAt,
    trashedAt: existing.trashedAt, updatedAt: ts,
  }).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, existing.id))).run();
  syncObjectRootTitleTrustSync(
    ctx.db,
    workspaceId,
    CORE_ENTITY_TYPES.byKey.Task,
    existing.id,
    { title, summary: descText, trustTier, version: nextVersion },
    ts,
  );

  if (treeDepth !== existing.treeDepth) syncDescendantDepthsSync(ctx, workspaceId, existing.id, treeDepth, ts);
  if (spaceId !== existing.spaceId) {
    migrateEntitySpaceSync(ctx, workspaceId, "task", [existing.id], asSpaceId(spaceId), ts);
  }

  const tags = input.tags !== undefined
    ? replaceEntityTagsSync(ctx, { workspaceId, spaceId, entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: existing.id, tags: input.tags })
    : (loadTagsForEntitiesSync(ctx.db, workspaceId, "task", [existing.id]).get(existing.id) ?? []);
  if (trashedNow) {
    trashTaskTreeSync(ctx, workspaceId, existing.id as TaskId, ts);
  } else if (restoredNow) {
    restoreTaskSync(ctx, workspaceId, existing.id as TaskId, ts);
  } else {
    syncTaskIndexAndChangeSync(ctx, {
      workspaceId, taskId: existing.id, spaceId, projectId, sourceKind: existing.sourceKind,
      trustTier, title, descriptionText: descText, taskKey: existing.taskKey, tags,
      trashedAt: existing.trashedAt, occurredAt: ts,
    });
  }
  const updated = getTaskByIdSync(ctx, workspaceId, existing.id as TaskId);
  if (!updated) throw new InkadeError("NOT_FOUND", `Task "${existing.id}" not found after update`);
  return updated;
}

export class TaskOps {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listTasks(workspaceId: WorkspaceId, options?: ListTasksOptions): Promise<PaginatedTaskListResponse> {
    return syncToPromise(() => listTasksSync(this.ctx, workspaceId, options));
  }

  getTaskStats(workspaceId: WorkspaceId, options?: ListTasksOptions): Promise<TaskProjectionStats> {
    return syncToPromise(() => getTaskStatsSync(this.ctx, workspaceId, options));
  }

  getTaskById(workspaceId: WorkspaceId, taskId: TaskId): Promise<TaskRecord | null> {
    return syncToPromise(() => getTaskByIdSync(this.ctx, workspaceId, taskId));
  }

  getTaskByKey(workspaceId: WorkspaceId, taskKey: string): Promise<TaskRecord | null> {
    return syncToPromise(() => getTaskByKeySync(this.ctx, workspaceId, taskKey));
  }

  listSubtasks(workspaceId: WorkspaceId, parentTaskId: TaskId, scope?: EntityScopePushdownFilter): Promise<readonly TaskRecord[]> {
    return syncToPromise(() => listSubtasksSync(this.ctx, workspaceId, parentTaskId, scope));
  }

  getTaskSubtree(workspaceId: WorkspaceId, rootTaskId: TaskId): Promise<readonly TaskRecord[]> {
    return syncToPromise(() => getTaskSubtreeSync(this.ctx, workspaceId, rootTaskId));
  }

  allocateTaskSequence(workspaceId: WorkspaceId, projectId: ProjectId | null): Promise<TaskSequenceAllocation> {
    return this.ctx.tx.runAtomic(() => allocateTaskSequenceSync(this.ctx, workspaceId, projectId));
  }

  async createTask(workspaceId: WorkspaceId, rawInput: CreateTaskInput, options?: CreateTaskRepoOptions): Promise<TaskRecord> {
    const resolved = await resolveQuickCreateFields(rawInput);
    const { parsed, mergedTags } = resolved;
    return this.ctx.tx.runAtomic(() => {
      const projectId = parsed.projectId ?? null;
      const milestoneId = parsed.milestoneId ?? null;
      const parentTaskId = parsed.parentTaskId ?? null;
      assertTaskSpaceAndProjectSync(this.ctx, workspaceId, parsed.spaceId, projectId);
      assertTaskMilestoneSync(this.ctx, workspaceId, projectId, milestoneId);

      const id = options?.id ?? asTaskId(createId(ID_PREFIXES.task));
      const treeDepth = assertTaskParentCycleSync(this.ctx, workspaceId, id, parentTaskId);
      const reqStatus = options?.statusId ?? parsed.statusId;
      const statusId = reqStatus
        ? assertTaskStatusInScopeSync(this.ctx, workspaceId, reqStatus, parsed.spaceId, projectId).id
        : resolveDefaultWorkflowStateForTaskSync(this.ctx, workspaceId, parsed.spaceId, projectId);
      const statusRow = assertTaskStatusInScopeSync(this.ctx, workspaceId, statusId, parsed.spaceId, projectId);
      const alloc = allocateTaskSequenceSync(this.ctx, workspaceId, projectId, options?.sequenceNumber, options?.taskKey);
      const lastOrder = this.ctx.db.select({ orderKey: tasks.orderKey }).from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), parentTaskId ? eq(tasks.parentTaskId, parentTaskId) : isNull(tasks.parentTaskId)))
        .orderBy(desc(tasks.orderKey)).limit(1).get();
      const orderKey = parsed.orderKey ?? createOrderKeyBetween(lastOrder?.orderKey ?? null, null);
      const ts = nowIso();
      const descText = markdownToPlainText(parsed.descriptionMarkdown);
      const trustTier = options?.trustTier ?? "owner_authored";

      upsertObjectRootSync(this.ctx.db, {
        entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: id, workspaceId, spaceId: asSpaceId(parsed.spaceId),
        trashedAt: null, title: resolved.title, summary: descText, trustTier,
        visibility: DOCUMENT_VISIBILITIES.byKey.User, version: 1, createdAt: ts, updatedAt: ts,
      });
      this.ctx.db.insert(tasks).values({
        id, workspaceId, spaceId: parsed.spaceId, projectId, milestoneId, parentTaskId, treeDepth,
        sequenceNumber: alloc.sequenceNumber, taskKey: alloc.taskKey, orderKey, title: resolved.title,
        descriptionMarkdown: parsed.descriptionMarkdown, descriptionText: descText, statusId, cancelRevertStatusId: null,
        priority: resolved.priority, assigneeId: parsed.assigneeId ?? null, delegatedBindingId: null,
        reporterId: options?.reporterId ?? null, estimate: parsed.estimate ?? null,
        scheduledDate: resolved.scheduledDate, scheduledEndDate: resolved.scheduledEndDate,
        scheduledSlot: resolved.scheduledSlot,
        scheduledStartMin: resolved.scheduledStartMin, durationMin: resolved.durationMin,
        dueDate: resolved.dueDate, dueTimeMin: resolved.dueTimeMin, timezone: parsed.timezone,
        recurrenceRule: resolved.recurrenceRule, recurrenceMode: parsed.recurrenceMode, spawnedNextTaskId: null,
        sourceKind: parsed.sourceKind, trustTier, propertiesJson: serializePropertiesPatch(parsed.properties, null),
        version: 1, completedAt: statusRow.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed ? ts : null,
        canceledAt: statusRow.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled ? ts : null, trashedAt: null, createdAt: ts, updatedAt: ts,
      }).run();

      syncTaskIndexAndChangeSync(this.ctx, {
        workspaceId, taskId: id, spaceId: parsed.spaceId, projectId, sourceKind: parsed.sourceKind,
        trustTier, title: resolved.title, descriptionText: descText, taskKey: alloc.taskKey,
        tags: mergedTags, trashedAt: null, occurredAt: ts, ensureRoot: true,
      });
      if (mergedTags.length > 0) {
        replaceEntityTagsSync(this.ctx, { workspaceId, spaceId: parsed.spaceId, entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: id, tags: mergedTags });
      }
      const created = getTaskByIdSync(this.ctx, workspaceId, id);
      if (!created) throw new InkadeError("NOT_FOUND", `Task "${id}" not found after creation`);
      return created;
    });
  }

  updateTask(workspaceId: WorkspaceId, taskId: TaskId, input: UpdateTaskInput, options?: UpdateTaskRepoOptions): Promise<TaskRecord> {
    const parsed = updateTaskInputSchema.parse(input);
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.select().from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
      return applySingleTaskUpdateSync(this.ctx, workspaceId, existing, parsed, nowIso(), options);
    });
  }

  batchUpdateTasks(workspaceId: WorkspaceId, input: BatchUpdateTasksInput, scope?: EntityScopePushdownFilter): Promise<readonly TaskRecord[]> {
    const uniqueIds = Array.from(new Set(input.taskIds));
    if (uniqueIds.length === 0) return syncToPromise(() => []);
    return this.ctx.tx.runAtomic(() => {
      const scopeConds = buildEntityScopeConditions(
        workspaceId, ["task"], { ...scope, includeTrashed: scope?.includeTrashed ?? false },
        { workspaceCol: tasks.workspaceId, spaceIdCol: tasks.spaceId, fixedEntityType: CORE_ENTITY_TYPES.byKey.Task, entitySubtypeCol: tasks.sourceKind, entityIdCol: tasks.id, trashedAtCol: tasks.trashedAt, trustTierCol: tasks.trustTier },
      );
      if (scopeConds === null) throw new InkadeError("FORBIDDEN", "Token scope denies batch task mutation");
      const rows = this.ctx.db.select().from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, uniqueIds), ...scopeConds)).all();
      if (rows.length !== uniqueIds.length) {
        const allExisting = this.ctx.db.select({ id: tasks.id }).from(tasks)
          .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, uniqueIds))).all();
        if (allExisting.length > rows.length) throw new InkadeError("FORBIDDEN", "One or more tasks are outside caller scope");
        throw new InkadeError("NOT_FOUND", "One or more tasks were not found");
      }
      const ts = nowIso();
      const orderedRows = [...rows].sort((a, b) => a.treeDepth - b.treeDepth);
      return orderedRows.map((row) => applySingleTaskUpdateSync(this.ctx, workspaceId, row, input, ts));
    });
  }

  rescheduleTask(workspaceId: WorkspaceId, input: RescheduleTaskInput): Promise<TaskRecord> {
    return this.updateTask(workspaceId, input.taskId, {
      scheduledDate: input.scheduledDate, scheduledEndDate: input.scheduledEndDate,
      scheduledSlot: input.scheduledSlot,
      scheduledStartMin: input.scheduledStartMin, durationMin: input.durationMin,
    });
  }

  trashTaskTree(workspaceId: WorkspaceId, taskId: TaskId, trashedAt?: string): Promise<readonly TaskRecord[]> {
    return this.ctx.tx.runAtomic(() => {
      const ids = trashTaskTreeSync(this.ctx, workspaceId, taskId, trashedAt ?? nowIso());
      const rows = this.ctx.db.select().from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, ids))).all();
      return hydrateTaskRowsSync(this.ctx, workspaceId, rows);
    });
  }

  restoreTask(workspaceId: WorkspaceId, taskId: TaskId): Promise<TaskRecord> {
    return this.ctx.tx.runAtomic(() => {
      restoreTaskSync(this.ctx, workspaceId, taskId, nowIso());
      const restored = getTaskByIdSync(this.ctx, workspaceId, taskId);
      if (!restored) throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
      return restored;
    });
  }

  hardDeleteTaskTree(workspaceId: WorkspaceId, taskId: TaskId): Promise<readonly TaskId[]> {
    return this.ctx.tx.runAtomic(() => hardDeleteTaskTreeSync(this.ctx, workspaceId, taskId));
  }

  setTaskDelegation(
    workspaceId: WorkspaceId, taskId: TaskId,
    input: {
      readonly bindingId: ThreadBindingId | null;
      readonly nextStatusId?: WorkflowStateId | undefined;
      readonly cancelRevertStatusId?: WorkflowStateId | null | undefined;
      readonly expectedVersion?: number | undefined;
    },
  ): Promise<TaskRecord> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.select().from(tasks)
        .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
      if (input.expectedVersion !== undefined && existing.version !== input.expectedVersion) {
        throw new InkadeError("CONFLICT", `Task "${taskId}" version mismatch`);
      }
      if (input.bindingId !== null) {
        const binding = this.ctx.db.select({ id: adeThreadBindings.id }).from(adeThreadBindings)
          .where(and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.id, input.bindingId))).get();
        if (!binding) throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
      }
      const nextStatusId = input.nextStatusId
        ? assertTaskStatusInScopeSync(this.ctx, workspaceId, input.nextStatusId, existing.spaceId, existing.projectId).id
        : existing.statusId;
      const ts = nowIso();
      const nextVersion = existing.version + 1;
      this.ctx.db.update(tasks).set({
        delegatedBindingId: input.bindingId, statusId: nextStatusId,
        cancelRevertStatusId: input.cancelRevertStatusId !== undefined ? input.cancelRevertStatusId : existing.cancelRevertStatusId,
        version: nextVersion, updatedAt: ts,
      }).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId))).run();
      syncObjectRootTitleTrustSync(
        this.ctx.db,
        workspaceId,
        CORE_ENTITY_TYPES.byKey.Task,
        taskId,
        { version: nextVersion },
        ts,
      );
      const updated = getTaskByIdSync(this.ctx, workspaceId, taskId);
      if (!updated) throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
      syncTaskIndexAndChangeSync(this.ctx, ctxSyncInput(workspaceId, updated, ts));
      return updated;
    });
  }

  moveSpaceForProjectTasks(workspaceId: WorkspaceId, projectId: ProjectId, spaceId: SpaceId): Promise<number> {
    return this.ctx.tx.runAtomic(() => moveSpaceForProjectTasksSync(this.ctx, workspaceId, projectId, spaceId));
  }
}

function ctxSyncInput(workspaceId: WorkspaceId, task: TaskRecord, ts: string) {
  return {
    workspaceId, taskId: task.id, spaceId: task.spaceId, projectId: task.projectId,
    sourceKind: task.sourceKind, trustTier: task.trustTier, title: task.title,
    descriptionText: task.descriptionText, taskKey: task.taskKey, tags: task.tags,
    trashedAt: task.trashedAt, occurredAt: ts,
  };
}

