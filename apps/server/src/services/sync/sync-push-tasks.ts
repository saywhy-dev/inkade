import {
  createTaskInputSchema,
  ID_PREFIXES,
  InkadeError,
  updateTaskInputSchema,
  type SyncMutationOp,
  type TaskRecord,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "../scope-guard.ts";
import { reconcileTaskRecurrenceOnUpdate } from "../task/recurrence.ts";
import {
  collectEffectiveCreateTags,
  isWorkflowStateAllowedForTask,
  pickApplicableWorkflowState,
  pickMinimumTrustTier,
  resolveReporterId,
  resolveTaskAuthorTrustTier,
} from "../task/types.ts";
import { assertSyncDeterministicId } from "./sync-push-document-helpers.ts";
import {
  SyncRejectedError,
  type SyncEntityHandlerDeps,
  type SyncOpHandledResult,
} from "./sync-push-entity-types.ts";

export type SyncTaskOp = Extract<
  SyncMutationOp,
  { readonly kind: "task.create" | "task.update" | "task.delete" }
>;

async function handleTaskCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncTaskOp, { kind: "task.create" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create task");
  assertSyncDeterministicId(ID_PREFIXES.task, op.entityId, "task.create");

  const existing = await deps.taskRepo.getTaskById(wsId, op.entityId);
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, wsId);
  if (existing && existing.trashedAt === null) {
    if (
      !hasScopeAccess(
        principal.scope,
        "write",
        { entityType: "task", spaceId: existing.spaceId, tags: existing.tags },
        allSpaces,
      )
    ) {
      throw new InkadeError("CONFLICT", `Task ID "${op.entityId}" conflicts with existing task`);
    }
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      assignedFields: { sequenceNumber: existing.sequenceNumber, taskKey: existing.taskKey },
      entity: existing,
      mutated: false,
    };
  }

  const parsed = createTaskInputSchema.parse(op.input);
  if (
    !allSpaces.some((s) => s.id === parsed.spaceId) ||
    !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: parsed.spaceId }, allSpaces)
  ) {
    throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
  }
  const effectiveTags = collectEffectiveCreateTags(parsed.title, parsed.tags, parsed.parseQuickSyntax);
  assertScope(
    principal.scope,
    "write",
    { entityType: "task", spaceId: parsed.spaceId, tags: effectiveTags },
    allSpaces,
  );

  if (parsed.projectId) {
    const { project } = await loadAuthorizedProject(
      { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
      principal,
      parsed.projectId,
      "read",
      { allSpaces },
    );
    if (project.spaceId !== parsed.spaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Task project must belong to the same space");
    }
  }
  if (parsed.parentTaskId) {
    const { task: parent } = await loadAuthorizedTask(
      { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
      principal,
      parsed.parentTaskId,
      "read",
      { allSpaces },
    );
    if (parent.spaceId !== parsed.spaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Parent task must belong to the same space");
    }
  }

  let statusId = parsed.statusId;
  if (statusId) {
    const state = await deps.workflowStateRepo.getWorkflowStateById(wsId, statusId);
    if (!state || !isWorkflowStateAllowedForTask(state, parsed.spaceId, parsed.projectId ?? null)) {
      throw new InkadeError("VALIDATION_ERROR", `Workflow state "${statusId}" not allowed in target scope`);
    }
  } else {
    const defaultState = await pickApplicableWorkflowState(
      deps.workflowStateRepo,
      wsId,
      parsed.spaceId,
      parsed.projectId ?? null,
      ["unstarted", "backlog", "triage", "started"],
    );
    statusId = defaultState?.id;
  }

  const alloc = await deps.taskRepo.allocateTaskSequence(wsId, parsed.projectId ?? null);
  const created = await deps.taskRepo.createTask(wsId, parsed, {
    id: op.entityId,
    sequenceNumber: alloc.sequenceNumber,
    taskKey: alloc.taskKey,
    ...(statusId ? { statusId } : {}),
    reporterId: resolveReporterId(principal),
    trustTier: resolveTaskAuthorTrustTier(principal),
  });

  return {
    status: "applied",
    canonicalEntityId: created.id,
    newVersion: created.version,
    assignedFields: {
      sequenceNumber: created.sequenceNumber ?? alloc.sequenceNumber,
      taskKey: created.taskKey ?? alloc.taskKey,
    },
    entity: created,
    mutated: true,
  };
}

async function handleTaskUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncTaskOp, { kind: "task.update" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update task");
  const { task: existing, allSpaces } = await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    op.entityId,
    "write",
    { allowTrashed: op.patch.trashed === false },
  );

  if (op.baseVersion !== undefined && existing.version !== op.baseVersion) {
    throw new SyncRejectedError(
      "VERSION_CONFLICT",
      `Task "${op.entityId}" version mismatch (expected ${op.baseVersion}, got ${existing.version})`,
    );
  }
  const parsed = updateTaskInputSchema.parse(op.patch);
  const nextSpaceId = parsed.spaceId ?? existing.spaceId;
  const nextProjectId = parsed.projectId !== undefined ? parsed.projectId : existing.projectId;
  if (
    parsed.spaceId !== undefined &&
    (!allSpaces.some((s) => s.id === parsed.spaceId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: parsed.spaceId }, allSpaces))
  ) {
    throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
  }
  assertScope(
    principal.scope,
    "write",
    { entityType: "task", spaceId: nextSpaceId, tags: parsed.tags ?? existing.tags },
    allSpaces,
  );
  if (nextProjectId) {
    const { project } = await loadAuthorizedProject(
      { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
      principal,
      nextProjectId,
      "read",
      { allSpaces },
    );
    if (project.spaceId !== nextSpaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Task project must belong to the same space");
    }
  }
  if (parsed.parentTaskId) {
    const { task: parent } = await loadAuthorizedTask(
      { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
      principal,
      parsed.parentTaskId,
      "read",
      { allSpaces },
    );
    if (parent.spaceId !== nextSpaceId) {
      throw new InkadeError("VALIDATION_ERROR", "Parent task must belong to the same space");
    }
  }

  const nextTrustTier = pickMinimumTrustTier(existing.trustTier, resolveTaskAuthorTrustTier(principal));
  const updated: TaskRecord = await deps.taskRepo.updateTask(wsId, existing.id, parsed, {
    ...(nextTrustTier !== existing.trustTier ? { trustTier: nextTrustTier } : {}),
  });
  const reconciled = await reconcileTaskRecurrenceOnUpdate(
    { taskRepo: deps.taskRepo, workflowStateRepo: deps.workflowStateRepo },
    wsId,
    existing,
    updated,
    resolveReporterId(principal),
  );
  return {
    status: "applied",
    canonicalEntityId: reconciled.task.id,
    newVersion: reconciled.task.version,
    entity: reconciled.task,
    mutated: true,
  };
}

async function handleTaskDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncTaskOp, { kind: "task.delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  const existing = await deps.taskRepo.getTaskById(wsId, op.entityId);
  if (!existing) {
    assertNonEmptyWritePrincipal(principal, "delete task");
    if (op.hard && (principal.scope.permission !== "admin" || principal.scope.denyHardDelete)) {
      throw new SyncRejectedError("HARD_DELETE_BLOCKED", "Hard delete is blocked for this principal");
    }
    return { status: "applied", canonicalEntityId: op.entityId, mutated: false };
  }
  await loadAuthorizedTask(
    { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    existing.id,
    op.hard ? "hard_delete" : "soft_delete",
    { allowTrashed: true },
  );
  if (op.hard) {
    await deps.taskRepo.hardDeleteTaskTree(wsId, existing.id);
    return { status: "applied", canonicalEntityId: existing.id, mutated: true };
  }
  if (existing.trashedAt !== null) {
    return {
      status: "applied",
      canonicalEntityId: existing.id,
      newVersion: existing.version,
      entity: existing,
      mutated: false,
    };
  }
  const trashed = await deps.taskRepo.trashTaskTree(wsId, existing.id);
  const rootTrashed = trashed.find((t) => t.id === existing.id) ?? existing;
  return {
    status: "applied",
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
  switch (op.kind) {
    case "task.create":
      return handleTaskCreate(deps, principal, op);
    case "task.update":
      return handleTaskUpdate(deps, principal, op);
    case "task.delete":
      return handleTaskDelete(deps, principal, op);
  }
}
