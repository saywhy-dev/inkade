import {
  asProjectId,
  asSpaceId,
  createTaskInputSchema,
  formatLocalIsoDate,
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  resolveAllowedSpaceIds,
  resolveTaskScheduleSpan,
  TASK_PRIORITIES,
  updateTaskInputSchema,
  WORKFLOW_SCOPE_TYPES,
  WORKFLOW_STATE_CATEGORIES,
  type CreateTaskInput,
  type ParsedCreateTaskInput,
  type Space,
  type SpaceId,
  type TaskCreateContextDefaults,
  type TaskId,
  type TaskRecord,
  type UpdateTaskInput,
  type WorkflowStateId,
  type WorkflowStateRecord,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { assertTaskFinalStateLimits } from "@inkade/core/validators";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { resolveFallbackSpace } from "../../lib/default-space-resolver.ts";
import type { Principal } from "../../types.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  assertTrustTierAllowedForWrite,
  getAllWorkspaceSpaces,
  loadAuthorizedProject,
  loadAuthorizedTask,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  prepareInlineBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "../inline-blob-refs.ts";
import { reconcileTaskRecurrenceOnUpdate } from "./recurrence.ts";
import {
  buildTaskDeleteUndoPayload,
  buildTaskRestoreUndoPayload,
  canPrepareTaskCreate,
  isWorkflowStateAllowedForTask,
  pickApplicableWorkflowState,
  pickMinimumTrustTier,
  publishTaskEvent,
  recordTaskAudit,
  resolveReporterId,
  resolveTaskAuthorTrustTier,
  resolveVisibleSpacesMap,
  type TaskServiceDeps,
} from "./types.ts";

export type CreateTaskServiceInput = Omit<CreateTaskInput, "spaceId"> & {
  readonly spaceId?: SpaceId | undefined;
};

/**
 * Collects only the fields the caller actually supplied, so quick-syntax parsing never
 * overrides an explicit picker value (except the `"none"` priority sentinel, which means
 * "unspecified" for every composer surface).
 */
function collectExplicitCreateOverrides(
  input: CreateTaskServiceInput,
): Partial<TaskCreateContextDefaults> {
  const priority = input.priority;
  return {
    ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
    ...(input.projectId !== undefined ? { projectId: input.projectId } : {}),
    ...(input.milestoneId !== undefined ? { milestoneId: input.milestoneId } : {}),
    ...(input.parentTaskId !== undefined ? { parentTaskId: input.parentTaskId } : {}),
    ...(input.statusId !== undefined ? { workflowStateId: input.statusId } : {}),
    ...(priority !== undefined && priority !== TASK_PRIORITIES.byKey.None ? { priority } : {}),
    ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
    ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
    ...(input.scheduledStartMin !== undefined
      ? { scheduledStartMin: input.scheduledStartMin }
      : {}),
    ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
    ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
    ...(input.dueTimeMin !== undefined ? { dueTimeMin: input.dueTimeMin } : {}),
    ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
  };
}

/**
 * Resolves `parseQuickSyntax: true` through the single core pipeline: every structured field is
 * extracted, consumed tokens are stripped from the title, and the repo re-parses nothing.
 */
async function resolveQuickSyntaxCreateInput(
  rawInput: CreateTaskServiceInput,
  parsed: ParsedCreateTaskInput,
): Promise<{ readonly input: CreateTaskInput; readonly tags: readonly string[] }> {
  if (!parsed.parseQuickSyntax) {
    return {
      input: { ...rawInput, spaceId: parsed.spaceId },
      tags: parsed.tags,
    };
  }
  const { resolveTaskCreateIntent } = await import("@inkade/core/schedule-runtime");
  const intent = resolveTaskCreateIntent({
    rawText: parsed.title,
    referenceDate: parsed.referenceDate ?? formatLocalIsoDate(new Date()),
    explicitOverrides: collectExplicitCreateOverrides(rawInput),
  });
  // Quick syntax never parses multi-day spans, so the explicit end date is normalized against
  // the intent-resolved start date before the repo re-parses the payload.
  const scheduleSpan = resolveTaskScheduleSpan({
    scheduledDate: intent.fields.scheduledDate,
    scheduledEndDate: parsed.scheduledEndDate,
  });
  return {
    tags: intent.fields.tags,
    input: {
      ...rawInput,
      spaceId: parsed.spaceId,
      title: intent.title,
      parseQuickSyntax: false,
      priority: intent.fields.priority,
      scheduledDate: scheduleSpan.scheduledDate,
      scheduledEndDate: scheduleSpan.scheduledEndDate,
      scheduledSlot: intent.fields.scheduledSlot,
      scheduledStartMin: intent.fields.scheduledStartMin,
      durationMin: intent.fields.durationMin,
      dueDate: intent.fields.dueDate,
      dueTimeMin: intent.fields.dueTimeMin,
      recurrenceRule: intent.fields.recurrenceRule,
      tags: [...intent.fields.tags],
    },
  };
}

export interface PreparedQuickSyntaxCreate {
  readonly input: CreateTaskServiceInput;
  /** Deferred schedule-span `VALIDATION_ERROR` thrown only after `createTaskOp` authorizes scope. */
  readonly scheduleSpanError?: InkadeError | undefined;
}

/**
 * Lock-free quick-syntax pre-resolution for REST/MCP task creation so `openTx: true`
 * idempotent commits never suspend on dynamic `@inkade/core/schedule-runtime` imports.
 */
export async function prepareQuickSyntaxCreateInput(
  rawInput: CreateTaskServiceInput,
): Promise<PreparedQuickSyntaxCreate> {
  if (rawInput.parseQuickSyntax === false) return { input: rawInput };
  const { resolveTaskCreateIntent } = await import("@inkade/core/schedule-runtime");
  const intent = resolveTaskCreateIntent({
    rawText: rawInput.title,
    referenceDate: rawInput.referenceDate ?? formatLocalIsoDate(new Date()),
    explicitOverrides: collectExplicitCreateOverrides(rawInput),
  });
  let scheduleSpan: ReturnType<typeof resolveTaskScheduleSpan>;
  let scheduleSpanError: InkadeError | undefined;
  try {
    scheduleSpan = resolveTaskScheduleSpan({
      scheduledDate: intent.fields.scheduledDate,
      scheduledEndDate: rawInput.scheduledEndDate,
    });
  } catch (err) {
    if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.ValidationError) {
      // Avoid schema-stage leak before `createTaskOp` enforces space/scope authorization.
      scheduleSpan = {
        scheduledDate: null,
        scheduledEndDate: rawInput.scheduledEndDate ?? null,
      };
      scheduleSpanError = err;
    } else {
      throw err;
    }
  }
  return {
    input: {
      ...rawInput,
      title: intent.title,
      parseQuickSyntax: false,
      priority: intent.fields.priority,
      scheduledDate: scheduleSpan.scheduledDate,
      scheduledEndDate: scheduleSpan.scheduledEndDate,
      scheduledSlot: intent.fields.scheduledSlot,
      scheduledStartMin: intent.fields.scheduledStartMin,
      durationMin: intent.fields.durationMin,
      dueDate: intent.fields.dueDate,
      dueTimeMin: intent.fields.dueTimeMin,
      recurrenceRule: intent.fields.recurrenceRule,
      tags: [...intent.fields.tags],
    },
    ...(scheduleSpanError !== undefined ? { scheduleSpanError } : {}),
  };
}

async function resolveTargetSpaceForTask(
  deps: TaskServiceDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  requestedSpaceId: SpaceId | undefined,
  projectId: string | null | undefined,
): Promise<SpaceId> {
  const spaceMap = resolveVisibleSpacesMap(allSpaces);
  if (projectId) {
    const { project } = await loadAuthorizedProject(
      deps.kernel,
      principal,
      projectId as Parameters<typeof loadAuthorizedProject>[2],
      "write",
    );
    if (requestedSpaceId && requestedSpaceId !== project.spaceId) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Task spaceId "${requestedSpaceId}" does not match project spaceId "${project.spaceId}"`,
      );
    }
    return project.spaceId;
  }

  if (requestedSpaceId) {
    const found = spaceMap.get(requestedSpaceId);
    if (!found) {
      throw new InkadeError("NOT_FOUND", `Space "${requestedSpaceId}" not found`);
    }
    return found.id;
  }

  const fallback = resolveFallbackSpace(allSpaces, {
    preferredPresets: ["inbox", "daily"],
    allowFirstActiveFallback: true,
  });
  if (!fallback) {
    throw new InkadeError("NOT_FOUND", "No active space available for task creation");
  }
  return fallback.id;
}

export type WorkflowStateValidationDeps = Pick<
  InkadeDbKernel,
  "work" | "object" | "getCachedWorkspaceSpaces"
>;

async function isWorkflowStateVisibleToPrincipal(
  deps: WorkflowStateValidationDeps,
  principal: Principal,
  state: WorkflowStateRecord,
  allSpaces: readonly Space[],
): Promise<boolean> {
  if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) return true;
  const visibleSpaces = resolveVisibleSpacesMap(allSpaces);
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  if (state.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) {
    if (!state.scopeId) return false;
    const spaceId = asSpaceId(state.scopeId);
    return visibleSpaces.has(spaceId) && (allowedSpaces === "*" || allowedSpaces.has(spaceId));
  }
  if (state.scopeType !== WORKFLOW_SCOPE_TYPES.byKey.Project || !state.scopeId) return false;
  const projectId = asProjectId(state.scopeId);
  const project = await deps.work.getProjectById(principal.workspaceId, projectId);
  if (!project || project.archivedAt !== null || !visibleSpaces.has(project.spaceId)) {
    return false;
  }
  if (allowedSpaces !== "*" && !allowedSpaces.has(project.spaceId)) {
    return false;
  }
  try {
    await loadAuthorizedProject(deps, principal, projectId, "read");
    return true;
  } catch (error) {
    return !(isInkadeError(error) && error.code === INKADE_ERROR_CODES.byKey.NotFound);
  }
}

export async function resolveValidatedWorkflowState(
  deps: WorkflowStateValidationDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  statusId: WorkflowStateId,
  targetSpaceId: SpaceId,
  targetProjectId: string | null,
  outOfScopeMessage: string,
): Promise<WorkflowStateRecord> {
  const state = await deps.work.getWorkflowStateById(principal.workspaceId, statusId);
  if (!state) {
    throw new InkadeError("NOT_FOUND", `Workflow state "${statusId}" not found`);
  }
  if (!isWorkflowStateAllowedForTask(state, targetSpaceId, targetProjectId)) {
    const visible = await isWorkflowStateVisibleToPrincipal(deps, principal, state, allSpaces);
    if (!visible) {
      throw new InkadeError("NOT_FOUND", `Workflow state "${statusId}" not found`);
    }
    throw new InkadeError("VALIDATION_ERROR", outOfScopeMessage);
  }
  return state;
}

async function resolveStatusTransition(
  deps: TaskServiceDeps,
  principal: Principal,
  allSpaces: readonly Space[],
  existing: TaskRecord,
  targetSpaceId: SpaceId,
  targetProjectId: string | null,
  input: UpdateTaskInput,
): Promise<{
  readonly statusId?: WorkflowStateRecord["id"] | undefined;
  readonly completedAt?: string | null | undefined;
  readonly canceledAt?: string | null | undefined;
}> {
  const now = new Date().toISOString();

  if (input.statusId !== undefined) {
    const state = await resolveValidatedWorkflowState(
      deps.kernel,
      principal,
      allSpaces,
      input.statusId,
      targetSpaceId,
      targetProjectId,
      `Workflow state "${input.statusId}" is outside the task's space/project scope`,
    );
    if (state.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed) {
      return { statusId: state.id, completedAt: existing.completedAt ?? now, canceledAt: null };
    }
    if (state.category === WORKFLOW_STATE_CATEGORIES.byKey.Canceled) {
      return { statusId: state.id, completedAt: null, canceledAt: existing.canceledAt ?? now };
    }
    return { statusId: state.id, completedAt: null, canceledAt: null };
  }

  if (input.completed === true) {
    const completedState = await pickApplicableWorkflowState(
      deps.kernel,
      principal.workspaceId,
      targetSpaceId,
      targetProjectId,
      ["completed"],
    );
    return {
      ...(completedState ? { statusId: completedState.id } : {}),
      completedAt: existing.completedAt ?? now,
      canceledAt: null,
    };
  }

  if (input.completed === false) {
    const reopenState = await pickApplicableWorkflowState(
      deps.kernel,
      principal.workspaceId,
      targetSpaceId,
      targetProjectId,
      ["unstarted", "backlog", "started"],
    );
    return {
      ...(reopenState ? { statusId: reopenState.id } : {}),
      completedAt: null,
      canceledAt: null,
    };
  }

  if (input.canceled === true) {
    const canceledState = await pickApplicableWorkflowState(
      deps.kernel,
      principal.workspaceId,
      targetSpaceId,
      targetProjectId,
      ["canceled"],
    );
    return {
      ...(canceledState ? { statusId: canceledState.id } : {}),
      completedAt: null,
      canceledAt: existing.canceledAt ?? now,
    };
  }

  if (input.canceled === false) {
    const openState = await pickApplicableWorkflowState(
      deps.kernel,
      principal.workspaceId,
      targetSpaceId,
      targetProjectId,
      ["unstarted", "backlog", "started"],
    );
    return {
      ...(openState ? { statusId: openState.id } : {}),
      canceledAt: null,
    };
  }

  return {};
}

function parseTaskSchemaOrThrow<T>(
  result:
    | { readonly success: true; readonly data: T }
    | { readonly success: false; readonly error: { readonly issues: readonly { readonly message: string }[] } },
  fallbackMessage: string,
): T {
  if (result.success) return result.data;
  const firstMessage = result.error.issues[0]?.message;
  throw new InkadeError("VALIDATION_ERROR", firstMessage || fallbackMessage, {
    issues: result.error.issues,
  });
}

export interface CreateTaskOpOptions {
  readonly scheduleSpanError?: InkadeError | undefined;
}

export async function createTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  rawInput: CreateTaskServiceInput,
  ctx?: ExecutionContext,
  options?: CreateTaskOpOptions,
): Promise<TaskRecord> {
  assertNonEmptyWritePrincipal(principal, "create task");
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  const resolvedSpaceId = await resolveTargetSpaceForTask(
    deps,
    principal,
    allSpaces,
    rawInput.spaceId,
    rawInput.projectId,
  );
  const parsed = parseTaskSchemaOrThrow(
    createTaskInputSchema.safeParse({ ...rawInput, spaceId: resolvedSpaceId }),
    "Invalid task payload",
  );
  const trustTier = resolveTaskAuthorTrustTier(principal);
  if (!canPrepareTaskCreate(principal)) {
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: parsed.spaceId, tags: parsed.tags, trustTier },
      allSpaces,
    );
  } else {
    // Reject unauthorized target spaces before lazy-loading `@inkade/core/schedule-runtime`.
    assertScope(
      { ...principal.scope, tagAllowlist: undefined },
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: parsed.spaceId, trustTier },
      allSpaces,
    );
  }
  assertTrustTierAllowedForWrite(principal.scope, "task", trustTier);
  const { input: createInput, tags: effectiveTags } = await resolveQuickSyntaxCreateInput(
    rawInput,
    parsed,
  );
  assertScope(
    principal.scope,
    "write",
    { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: parsed.spaceId, tags: effectiveTags, trustTier },
    allSpaces,
  );
  if (options?.scheduleSpanError !== undefined) {
    throw options.scheduleSpanError;
  }
  assertTaskFinalStateLimits({
    title: createInput.title,
    descriptionMarkdown: createInput.descriptionMarkdown,
    tags: effectiveTags,
  });

  if (parsed.parentTaskId) {
    const { task: parent } = await loadAuthorizedTask(
      deps.kernel,
      principal,
      parsed.parentTaskId,
      "read",
    );
    if (parent.spaceId !== parsed.spaceId) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Parent task "${parent.id}" belongs to space "${parent.spaceId}", expected "${parsed.spaceId}"`,
      );
    }
  }

  let statusId = parsed.statusId;
  if (statusId) {
    await resolveValidatedWorkflowState(
      deps.kernel,
      principal,
      allSpaces,
      statusId,
      parsed.spaceId,
      parsed.projectId ?? null,
      `Workflow state "${statusId}" is outside the target space/project scope`,
    );
  } else {
    const defaultState = await pickApplicableWorkflowState(
      deps.kernel,
      principal.workspaceId,
      parsed.spaceId,
      parsed.projectId,
      ["unstarted", "backlog", "triage", "started"],
    );
    statusId = defaultState?.id;
  }

  const reporterId = resolveReporterId(principal);
  const prepared = await prepareInlineBlobRefs(
    deps.kernel,
    principal,
    [createInput.descriptionMarkdown ?? ""],
    allSpaces,
  );
  const created = await deps.kernel.withTx(async () => {
    const seq = await deps.kernel.work.allocateTaskSequence(
      principal.workspaceId,
      parsed.projectId ?? null,
    );
    const task = await deps.kernel.work.createTask(
      principal.workspaceId,
      createInput,
      {
        sequenceNumber: seq.sequenceNumber,
        taskKey: seq.taskKey,
        ...(statusId ? { statusId } : {}),
        reporterId,
        trustTier,
      },
    );
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.Task,
      objectId: task.id,
      prepared,
      spaceId: task.spaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });
    return task;
  });

  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.create",
      spaceId: created.spaceId,
      summary: `Create task ${created.taskKey ?? created.id}: ${created.title}`,
      entityId: created.id,
      entityVersionBefore: null,
      entityVersionAfter: created.version,
      reversible: true,
      undoPayload: buildTaskDeleteUndoPayload(created.id),
    },
    ctx,
  );
  publishTaskEvent(deps, principal, "created", created, ctx);
  return created;
}

export async function updateTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  rawInput: UpdateTaskInput,
  ctx?: ExecutionContext,
): Promise<TaskRecord> {
  assertNonEmptyWritePrincipal(principal, "update task");
  const parsed = parseTaskSchemaOrThrow(
    updateTaskInputSchema.safeParse(rawInput),
    "Invalid task update payload",
  );
  assertTaskFinalStateLimits({
    title: parsed.title,
    descriptionMarkdown: parsed.descriptionMarkdown,
    tags: parsed.tags,
  });
  const { task: existing, allSpaces } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    taskId,
    "write",
  );

  const targetSpaceId = parsed.spaceId ?? existing.spaceId;
  const targetProjectId =
    parsed.projectId !== undefined ? parsed.projectId : existing.projectId;

  if (parsed.spaceId && parsed.spaceId !== existing.spaceId) {
    if (!resolveVisibleSpacesMap(allSpaces).has(parsed.spaceId)) {
      throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        spaceId: parsed.spaceId,
        tags: parsed.tags ?? existing.tags,
        trustTier: existing.trustTier,
      },
      allSpaces,
    );
  }
  if (parsed.projectId) {
    const { project } = await loadAuthorizedProject(
      deps.kernel,
      principal,
      parsed.projectId,
      "write",
    );
    if (project.spaceId !== targetSpaceId) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Target project "${project.id}" belongs to space "${project.spaceId}"`,
      );
    }
  }
  if (parsed.tags) {
    assertScope(
      principal.scope,
      "write",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        spaceId: targetSpaceId,
        tags: parsed.tags,
        trustTier: existing.trustTier,
      },
      allSpaces,
    );
  }
  if (parsed.parentTaskId) {
    const { task: parent } = await loadAuthorizedTask(
      deps.kernel,
      principal,
      parsed.parentTaskId,
      "read",
    );
    if (parent.spaceId !== targetSpaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Parent task must belong to the same space");
    }
  }

  const transition = await resolveStatusTransition(
    deps,
    principal,
    allSpaces,
    existing,
    targetSpaceId,
    targetProjectId,
    parsed,
  );
  const nextTrustTier = pickMinimumTrustTier(existing.trustTier, resolveTaskAuthorTrustTier(principal));
  assertTrustTierAllowedForWrite(principal.scope, "task", nextTrustTier);
  const reporterId = resolveReporterId(principal);
  const prepared = await prepareInlineBlobRefs(
    deps.kernel,
    principal,
    [parsed.descriptionMarkdown ?? existing.descriptionMarkdown ?? ""],
    allSpaces,
    [],
    [existing.descriptionMarkdown ?? ""],
  );

  const result = await deps.kernel.withTx(async () => {
    const txBefore = (await deps.kernel.work.getTaskById(principal.workspaceId, taskId)) ?? existing;
    if (txBefore.trashedAt !== null && parsed.trashed !== false) {
      throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
    }
    const tagsDrifted =
      txBefore.tags.length !== existing.tags.length ||
      txBefore.tags.some((tag, i) => tag !== existing.tags[i]);
    if (
      txBefore.spaceId !== existing.spaceId ||
      tagsDrifted ||
      txBefore.trustTier !== existing.trustTier
    ) {
      const freshSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
      assertScope(
        principal.scope,
        "read",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Task,
          spaceId: txBefore.spaceId,
          tags: txBefore.tags,
          trustTier: txBefore.trustTier,
        },
        freshSpaces,
        { hideUnseen: true },
      );
      assertScope(
        principal.scope,
        "write",
        {
          entityType: CORE_ENTITY_TYPES.byKey.Task,
          spaceId: parsed.spaceId ?? txBefore.spaceId,
          tags: parsed.tags ?? txBefore.tags,
          trustTier: txBefore.trustTier,
        },
        freshSpaces,
      );
    }
    const effectiveTrustTier = pickMinimumTrustTier(
      txBefore.trustTier,
      resolveTaskAuthorTrustTier(principal),
    );
    assertTrustTierAllowedForWrite(principal.scope, "task", effectiveTrustTier);
    const txNow = new Date().toISOString();
    const txTransition =
      txBefore.completedAt !== existing.completedAt || txBefore.canceledAt !== existing.canceledAt
        ? {
            ...transition,
            ...(transition.completedAt !== undefined && transition.completedAt !== null
              ? { completedAt: txBefore.completedAt ?? txNow }
              : {}),
            ...(transition.canceledAt !== undefined && transition.canceledAt !== null
              ? { canceledAt: txBefore.canceledAt ?? txNow }
              : {}),
          }
        : transition;
    const updated = await deps.kernel.work.updateTask(principal.workspaceId, taskId, parsed, {
      ...txTransition,
      ...(effectiveTrustTier !== txBefore.trustTier ? { trustTier: effectiveTrustTier } : {}),
    });
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.Task,
      objectId: updated.id,
      prepared,
      spaceId: updated.spaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });
    return reconcileTaskRecurrenceOnUpdate(
      deps.kernel,
      principal.workspaceId,
      txBefore,
      updated,
      reporterId,
    );
  });

  await recordTaskAudit(
    deps,
    principal,
    {
      action: "task.update",
      spaceId: result.task.spaceId,
      summary: `Update task ${result.task.taskKey ?? result.task.id}`,
      entityId: result.task.id,
      entityVersionBefore: existing.version,
      entityVersionAfter: result.task.version,
      reversible: true,
      undoPayload: buildTaskRestoreUndoPayload(existing),
      ...(result.spawnedTask ? { recordImmediately: true } : {}),
    },
    ctx,
  );
  if (result.spawnedTask) {
    await recordTaskAudit(
      deps,
      principal,
      {
        action: "task.create",
        spaceId: result.spawnedTask.spaceId,
        summary: `Spawn recurring task ${result.spawnedTask.taskKey ?? result.spawnedTask.id}: ${result.spawnedTask.title}`,
        entityId: result.spawnedTask.id,
        entityVersionBefore: null,
        entityVersionAfter: result.spawnedTask.version,
        reversible: true,
        undoPayload: buildTaskDeleteUndoPayload(result.spawnedTask.id),
        recordImmediately: true,
      },
      ctx,
    );
  }
  publishTaskEvent(deps, principal, "updated", result.task, ctx);
  if (result.spawnedTask) {
    publishTaskEvent(deps, principal, "created", result.spawnedTask, ctx);
  }
  return result.task;
}

export function completeTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  completed = true,
  expectedVersion?: number,
  ctx?: ExecutionContext,
): Promise<TaskRecord> {
  return updateTaskOp(
    deps,
    principal,
    taskId,
    {
      completed,
      ...(expectedVersion !== undefined ? { expectedVersion } : {}),
    },
    ctx,
  );
}

export function reorderTaskOp(
  deps: TaskServiceDeps,
  principal: Principal,
  taskId: TaskId,
  input: {
    readonly orderKey: string;
    readonly parentTaskId?: TaskId | null | undefined;
    readonly expectedVersion?: number | undefined;
  },
  ctx?: ExecutionContext,
): Promise<TaskRecord> {
  return updateTaskOp(
    deps,
    principal,
    taskId,
    {
      orderKey: input.orderKey,
      ...(input.parentTaskId !== undefined ? { parentTaskId: input.parentTaskId } : {}),
      ...(input.expectedVersion !== undefined ? { expectedVersion: input.expectedVersion } : {}),
    },
    ctx,
  );
}
