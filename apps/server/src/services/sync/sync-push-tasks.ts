import {
  createTaskInputSchema,
  deduplicateTags,
  ID_PREFIXES,
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  resolveTaskScheduleSpan,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  TOKEN_PERMISSIONS,
  updateTaskInputSchema,
  type CreateTaskInput,
  type ProjectId,
  type ProjectMilestoneId,
  type Space,
  type SpaceId,
  type SyncMutationOp,
  type TaskId,
  type TaskRecord,
  CORE_ENTITY_TYPES,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import { assertTaskFinalStateLimits } from "@inkade/core/validators";
import type { Principal } from "../../types.ts";
import { hasProtectedSyncFields } from "./protected-fields.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  assertTrustTierAllowedForWrite,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "../scope-guard.ts";
import { resolveValidatedWorkflowState } from "../task/mutations.ts";
import { reconcileTaskRecurrenceOnUpdate } from "../task/recurrence.ts";
import {
  canPrepareTaskCreate,
  pickApplicableWorkflowState,
  pickMinimumTrustTier,
  resolveReporterId,
  resolveTaskAuthorTrustTier,
} from "../task/types.ts";
import { assertSyncDeterministicId } from "./sync-push-document-helpers.ts";
import { reconcileInlineBlobRefsInTx } from "../inline-blob-refs.ts";
import { syncInlineRefsKey } from "./sync-push-inline-refs.ts";
import {
  SyncRejectedError,
  type PreparedSyncTaskOp,
  type SyncEntityHandlerDeps,
  type SyncOpHandledResult,
  type SyncTaskOp,
} from "./sync-push-entity-types.ts";

export type { SyncTaskOp };

async function validateTaskSyncRelations(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  targetSpaceId: SpaceId,
  refs: {
    readonly projectId: ProjectId | null | undefined;
    readonly parentTaskId: TaskId | null | undefined;
    readonly milestoneId: ProjectMilestoneId | null | undefined;
  },
): Promise<void> {
  if (refs.projectId) {
    const { project } = await loadAuthorizedProject(
      deps.kernel,
      principal,
      refs.projectId,
      "read",
      { allSpaces },
    );
    if (project.spaceId !== targetSpaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Task project must belong to the same space");
    }
  }
  if (refs.parentTaskId) {
    const { task: parent } = await loadAuthorizedTask(
      deps.kernel,
      principal,
      refs.parentTaskId,
      "read",
      { allSpaces },
    );
    if (parent.spaceId !== targetSpaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Parent task must belong to the same space");
    }
  }
  if (refs.milestoneId) {
    if (!refs.projectId) {
      throw new InkadeError("VALIDATION_ERROR", "Cannot assign milestone without projectId");
    }
    const ms = await deps.kernel.work.getMilestoneById(principal.workspaceId, refs.milestoneId);
    if (!ms) throw new InkadeError("NOT_FOUND", `Project milestone "${refs.milestoneId}" not found`);
    if (ms.projectId !== refs.projectId) {
      try {
        await loadAuthorizedProject(
          deps.kernel,
          principal,
          ms.projectId,
          "read",
          { allSpaces },
        );
      } catch (err) {
        if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
          throw new InkadeError("NOT_FOUND", `Project milestone "${refs.milestoneId}" not found`);
        }
        throw err;
      }
      throw new InkadeError("VALIDATION_ERROR", "Milestone belongs to a different project");
    }
  }
}

async function resolveTaskCreateStatusId(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  spaceId: SpaceId,
  projectId: ProjectId | null,
  explicitStatusId: TaskRecord["statusId"] | undefined,
) {
  if (explicitStatusId) {
    await resolveValidatedWorkflowState(
      deps.kernel,
      principal,
      allSpaces,
      explicitStatusId,
      spaceId,
      projectId,
      `Workflow state "${explicitStatusId}" is outside the target space/project scope`,
    );
    return explicitStatusId;
  }
  const defaultState = await pickApplicableWorkflowState(
    deps.kernel,
    principal.workspaceId,
    spaceId,
    projectId,
    ["unstarted", "backlog", "triage", "started"],
  );
  return defaultState?.id;
}

/**
 * Lock-free task sync preparation run outside `kernel.withTx` so dynamic `@inkade/core/schedule-runtime`
 * (`chrono-node`) loading and quick-syntax parsing never suspend while SQLite holds `BEGIN IMMEDIATE`.
 *
 * Checks only immutable principal scope fields and op metadata (zero DB reads), so atomic groups,
 * concurrent space creation, child-space descendant grants, and trashed-then-recreated tasks can
 * never drift between `prepare` and `commit`.
 */
export async function prepareSyncTaskOp(
  principal: Principal,
  op: SyncMutationOp,
): Promise<PreparedSyncTaskOp | undefined> {
  if (
    op.op !== SYNC_OP_NAMES.byKey.ObjectUpsert ||
    op.entityType !== CORE_ENTITY_TYPES.byKey.Task
  ) {
    return undefined;
  }
  if (!canPrepareTaskCreate(principal)) return undefined;
  if (hasProtectedSyncFields(op)) return undefined;

  const safe = createTaskInputSchema.safeParse(op.payload);
  if (!safe.success || !safe.data.parseQuickSyntax) return undefined;
  const { parseQuickTaskSyntax } = await import("@inkade/core/schedule-runtime");
  const rawPayload = op.payload;
  const refDate = safe.data.referenceDate
    ? new Date(`${safe.data.referenceDate}T12:00:00`)
    : new Date();
  const quick = parseQuickTaskSyntax(safe.data.title, refDate);
  const mergedTags = deduplicateTags([...safe.data.tags, ...(quick.tags ?? [])]);
  const effectiveTags = mergedTags.map((tag) => tag.toLowerCase());
  let scheduleSpan: ReturnType<typeof resolveTaskScheduleSpan>;
  try {
    scheduleSpan = resolveTaskScheduleSpan({
      scheduledDate:
        rawPayload.scheduledDate !== undefined
          ? (safe.data.scheduledDate ?? null)
          : (quick.scheduledDate ?? null),
      scheduledEndDate: safe.data.scheduledEndDate,
    });
  } catch (err) {
    if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.ValidationError) {
      // Defer validation failure until commit runs space/scope checks inside the per-op try/catch.
      return { effectiveTags, scheduleSpanError: err };
    }
    throw err;
  }
  const resolvedCreateInput: CreateTaskInput = {
    ...safe.data,
    title: (quick.title ?? safe.data.title).trim(),
    priority: rawPayload.priority ?? quick.priority ?? "none",
    scheduledDate: scheduleSpan.scheduledDate,
    scheduledEndDate: scheduleSpan.scheduledEndDate,
    scheduledSlot:
      rawPayload.scheduledSlot !== undefined
        ? safe.data.scheduledSlot
        : (quick.scheduledSlot ?? null),
    scheduledStartMin:
      rawPayload.scheduledStartMin !== undefined
        ? safe.data.scheduledStartMin
        : (quick.scheduledStartMin ?? null),
    durationMin:
      rawPayload.durationMin !== undefined
        ? safe.data.durationMin
        : (quick.durationMin ?? null),
    dueDate:
      rawPayload.dueDate !== undefined ? safe.data.dueDate : (quick.dueDate ?? null),
    dueTimeMin:
      rawPayload.dueTimeMin !== undefined
        ? safe.data.dueTimeMin
        : (quick.dueTimeMin ?? null),
    recurrenceRule:
      rawPayload.recurrenceRule !== undefined
        ? safe.data.recurrenceRule
        : (quick.recurrenceRule ?? null),
    tags: mergedTags,
    parseQuickSyntax: false,
  };
  return { effectiveTags, resolvedCreateInput };
}

async function handleTaskCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncTaskOp, { op: "object.upsert" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create task");
  assertSyncDeterministicId(ID_PREFIXES.task, op.entityId, "task.upsert");

  const [existing, allSpaces] = await Promise.all([
    deps.kernel.work.getTaskById(wsId, op.entityId),
    getAllWorkspaceSpaces(deps.kernel, wsId),
  ]);
  if (existing && existing.trashedAt === null) {
    if (!hasScopeAccess(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: existing.spaceId, tags: existing.tags, trustTier: existing.trustTier }, allSpaces)) {
      throw new InkadeError("CONFLICT", `Task ID "${op.entityId}" conflicts with existing task`);
    }
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      assignedFields: { sequenceNumber: existing.sequenceNumber, taskKey: existing.taskKey },
      entity: existing,
      mutated: false,
    };
  }

  const parsed = createTaskInputSchema.parse(op.payload);
  if (!allSpaces.some((s) => s.id === parsed.spaceId) || !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: parsed.spaceId }, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
  }
  const explicitTags = deduplicateTags(parsed.tags ?? []).map((tag) => tag.toLowerCase());
  const taskTrustTier = resolveTaskAuthorTrustTier(principal);
  const preparedCreate = parsed.parseQuickSyntax
    ? deps.preparedTaskOp?.resolvedCreateInput
    : undefined;
  const effectiveTags = parsed.parseQuickSyntax
    ? (deps.preparedTaskOp?.effectiveTags ?? preparedCreate?.tags ?? explicitTags)
    : explicitTags;
  // Authorize space, write permission, and tags before enforcing internal preparation invariants.
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: parsed.spaceId, tags: effectiveTags, trustTier: taskTrustTier },
    allSpaces,
  );
  let createInput: CreateTaskInput = parsed;
  if (parsed.parseQuickSyntax) {
    if (deps.preparedTaskOp?.scheduleSpanError !== undefined) {
      throw deps.preparedTaskOp.scheduleSpanError;
    }
    if (!preparedCreate) {
      throw new InkadeError(
        "INTERNAL_ERROR",
        "Task quick syntax must be resolved in prepare outside SQLite write transactions",
      );
    }
    createInput = {
      ...preparedCreate,
      spaceId: parsed.spaceId,
      projectId: parsed.projectId,
      milestoneId: parsed.milestoneId,
      parentTaskId: parsed.parentTaskId,
      statusId: parsed.statusId,
    };
  }
  assertTaskFinalStateLimits({
    title: parsed.title,
    descriptionMarkdown: parsed.descriptionMarkdown,
    tags: effectiveTags,
  });
  await validateTaskSyncRelations(deps, principal, allSpaces, parsed.spaceId, {
    projectId: parsed.projectId,
    parentTaskId: parsed.parentTaskId,
    milestoneId: parsed.milestoneId,
  });
  const statusId = await resolveTaskCreateStatusId(deps, principal, allSpaces, parsed.spaceId, parsed.projectId ?? null, parsed.statusId);

  const alloc = await deps.kernel.work.allocateTaskSequence(wsId, parsed.projectId ?? null);
  assertTrustTierAllowedForWrite(principal.scope, "task", taskTrustTier);
  const created = await deps.kernel.work.createTask(wsId, createInput, {
    id: op.entityId,
    sequenceNumber: alloc.sequenceNumber,
    taskKey: alloc.taskKey,
    ...(statusId ? { statusId } : {}),
    reporterId: resolveReporterId(principal),
    trustTier: taskTrustTier,
  });
  const taskRefs = deps.preparedInlineRefs?.get(syncInlineRefsKey("task", created.id));
  if (taskRefs) {
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: wsId,
      objectType: CORE_ENTITY_TYPES.byKey.Task,
      objectId: created.id,
      prepared: taskRefs,
      spaceId: created.spaceId,
    });
  }
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: created.id,
    newVersion: created.version,
    assignedFields: { sequenceNumber: created.sequenceNumber ?? alloc.sequenceNumber, taskKey: created.taskKey ?? alloc.taskKey },
    entity: created,
    mutated: true,
  };
}

function buildTaskVersionConflictResult(
  task: TaskRecord,
  baseVersion: number,
): SyncOpHandledResult {
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Conflict,
    canonicalEntityId: task.id,
    newVersion: task.version,
    entity: task,
    conflict: {
      reason: "metadata_version_conflict",
      baseVersion,
      serverVersion: task.version,
      ancestorMarkdown: null,
      serverMarkdown: task.descriptionMarkdown ?? "",
      localMarkdown: task.descriptionMarkdown ?? "",
      serverUpdatedAt: task.updatedAt,
    },
    mutated: false,
  };
}

async function handleTaskUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncTaskOp, { op: "object.patch" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update task");
  const { task: existing, allSpaces } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    op.entityId,
    "write",
    { allowTrashed: op.patch.trashed === false },
  );

  const expectedVersion = op.expectedVersion ?? op.patch.expectedVersion;
  if (expectedVersion !== undefined && existing.version !== expectedVersion) {
    return buildTaskVersionConflictResult(existing, expectedVersion);
  }
  const parsed = updateTaskInputSchema.parse(op.patch);
  assertTaskFinalStateLimits({
    title: parsed.title,
    descriptionMarkdown: parsed.descriptionMarkdown,
    tags: parsed.tags,
  });
  const nextSpaceId = parsed.spaceId ?? existing.spaceId;
  const nextProjectId = parsed.projectId !== undefined ? parsed.projectId : existing.projectId;
  if (
    parsed.spaceId !== undefined &&
    (!allSpaces.some((s) => s.id === parsed.spaceId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: parsed.spaceId }, allSpaces))
  ) {
    throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
  }
  assertScope(
    principal.scope,
    "write",
    {
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      spaceId: nextSpaceId,
      tags: parsed.tags ?? existing.tags,
      trustTier: existing.trustTier,
    },
    allSpaces,
  );
  const nextMilestoneId = parsed.milestoneId !== undefined ? parsed.milestoneId : existing.milestoneId;
  await validateTaskSyncRelations(deps, principal, allSpaces, nextSpaceId, {
    projectId: nextProjectId,
    parentTaskId: parsed.parentTaskId,
    milestoneId: nextMilestoneId,
  });
  if (parsed.statusId !== undefined) {
    await resolveValidatedWorkflowState(
      deps.kernel,
      principal,
      allSpaces,
      parsed.statusId,
      nextSpaceId,
      nextProjectId ?? null,
      `Workflow state "${parsed.statusId}" is outside the task's space/project scope`,
    );
  }

  const nextTrustTier = pickMinimumTrustTier(existing.trustTier, resolveTaskAuthorTrustTier(principal));
  assertTrustTierAllowedForWrite(principal.scope, "task", nextTrustTier);
  const updated: TaskRecord = await deps.kernel.work.updateTask(wsId, existing.id, parsed, {
    ...(nextTrustTier !== existing.trustTier ? { trustTier: nextTrustTier } : {}),
  });
  const taskRefs = deps.preparedInlineRefs?.get(syncInlineRefsKey("task", updated.id));
  if (taskRefs) {
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: wsId,
      objectType: CORE_ENTITY_TYPES.byKey.Task,
      objectId: updated.id,
      prepared: taskRefs,
      spaceId: updated.spaceId,
    });
  }
  const reconciled = await reconcileTaskRecurrenceOnUpdate(
    deps.kernel,
    wsId,
    existing,
    updated,
    resolveReporterId(principal),
  );
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: reconciled.task.id,
    newVersion: reconciled.task.version,
    entity: reconciled.task,
    mutated: true,
  };
}

async function handleTaskLifecycle(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncTaskOp, { op: "object.lifecycle" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  const isHardDelete = op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete;
  if (isHardDelete) {
    const [existing, allSpaces] = await Promise.all([
      deps.kernel.work.getTaskById(wsId, op.entityId),
      getAllWorkspaceSpaces(deps.kernel, wsId),
    ]);
    if (!existing) {
      if (!hasUnrestrictedEntityReadScope(principal)) {
        throw new SyncRejectedError("NOT_FOUND", `Task "${op.entityId}" not found`);
      }
      if (principal.scope.denyHardDelete !== false) {
        throw new SyncRejectedError(
          "HARD_DELETE_BLOCKED",
          "hard_delete is blocked by token policy (denyHardDelete)",
        );
      }
      if (principal.scope.permission !== TOKEN_PERMISSIONS.byKey.Admin) {
        throw new SyncRejectedError("FORBIDDEN", "Hard delete requires admin permission");
      }
      return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: op.entityId, mutated: false };
    }
    const target = {
      entityType: "task" as const,
      spaceId: existing.spaceId,
      tags: existing.tags,
      trustTier: existing.trustTier,
    };
    if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
      throw new SyncRejectedError("NOT_FOUND", `Task "${op.entityId}" not found`);
    }
    assertScope(principal.scope, "hard_delete", target, allSpaces, { hideUnseen: true });
    if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
      throw new SyncRejectedError(
        "VERSION_CONFLICT",
        `Task "${existing.id}" version mismatch: expected ${op.expectedVersion}, got ${existing.version}`,
      );
    }
    await deps.kernel.work.hardDeleteTaskTree(wsId, existing.id);
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
  }
  assertNonEmptyWritePrincipal(principal, `task.${op.transition}`);
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore) {
    const { task: existing } = await loadAuthorizedTask(
      deps.kernel,
      principal,
      op.entityId,
      "write",
      { allowTrashed: true },
    );
    if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
      return buildTaskVersionConflictResult(existing, op.expectedVersion);
    }
    if (existing.trashedAt === null) {
      return {
        status: SYNC_MUTATION_STATUSES.byKey.Applied,
        canonicalEntityId: existing.id,
        newVersion: existing.version,
        entity: existing,
        mutated: false,
      };
    }
    const restored = await deps.kernel.work.restoreTask(wsId, existing.id);
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: restored.id,
      newVersion: restored.version,
      entity: restored,
      mutated: true,
    };
  }
  const { task: existing } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    op.entityId,
    "soft_delete",
    { allowTrashed: true },
  );
  if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
    return buildTaskVersionConflictResult(existing, op.expectedVersion);
  }
  if (existing.trashedAt !== null) {
    return {
      status: SYNC_MUTATION_STATUSES.byKey.Applied,
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      entity: existing,
      mutated: false,
    };
  }
  const trashed = await deps.kernel.work.trashTaskTree(wsId, existing.id);
  const rootTrashed = trashed.find((t) => t.id === existing.id) ?? existing;
  return {
    status: SYNC_MUTATION_STATUSES.byKey.Applied,
    canonicalEntityId: existing.id,
    newVersion: rootTrashed.version,
    entity: rootTrashed,
    mutated: true,
  };
}

export async function handleTaskSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncTaskOp,
): Promise<SyncOpHandledResult> {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      return handleTaskCreate(deps, principal, op);
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      return handleTaskUpdate(deps, principal, op);
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return handleTaskLifecycle(deps, principal, op);
  }
}
