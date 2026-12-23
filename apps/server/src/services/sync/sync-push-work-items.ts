import {
  asProjectId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  createMilestoneInputSchema,
  createProjectInputSchema,
  createWorkflowStateInputSchema,
  deleteWorkflowStateInputSchema,
  ID_PREFIXES,
  InkadeError,
  SCOPE_ACTIONS,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_OP_NAMES,
  TOKEN_PERMISSIONS,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
  updateWorkflowStateInputSchema,
  WORKFLOW_SCOPE_TYPES,
  type Space,
  type WorkflowScopeType,
  SYNC_MUTATION_STATUSES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertValidProjectDescriptionDoc,
  assertValidProjectGuidanceDoc,
  resolveUniqueProjectKeyPrefix,
  resolveUniqueProjectSlug,
} from "../project-helpers.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
  loadAuthorizedProject,
  rethrowAsResourceNotFound,
} from "../scope-guard.ts";
import {
  assertSyncDeterministicId,
  assertVisibleThenScope,
} from "./sync-push-document-helpers.ts";
import {
  SyncRejectedError,
  type SyncEntityHandlerDeps,
  type SyncOpHandledResult,
  type SyncTaskOp,
  type SyncWorkItemOp as SharedSyncWorkItemOp,
} from "./sync-push-entity-types.ts";
import { handleTaskSyncOp } from "./sync-push-tasks.ts";

export type SyncWorkItemOp = SyncTaskOp | SharedSyncWorkItemOp;

async function handleProjectCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { op: "object.upsert"; entityType: "project" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create project");
  assertSyncDeterministicId(ID_PREFIXES.project, op.entityId, "project.upsert");
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, wsId);

  const existing = await deps.kernel.work.getProjectById(wsId, op.entityId);
  if (existing) {
    if (!hasScopeAccess(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: existing.spaceId }, allSpaces)) {
      throw new InkadeError("CONFLICT", `Project ID "${op.entityId}" conflicts with existing project`);
    }
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, newVersion: existing.version, entity: existing, mutated: false };
  }

  const parsed = createProjectInputSchema.parse(op.payload);
  if (
    !allSpaces.some((s) => s.id === parsed.spaceId) ||
    !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: parsed.spaceId }, allSpaces)
  ) {
    throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
  }
  assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: parsed.spaceId }, allSpaces);
  await assertValidProjectDescriptionDoc(deps.kernel, principal, parsed.descriptionDocId);
  await assertValidProjectGuidanceDoc(deps.kernel, principal, op.entityId, parsed.guidanceDocId);

  const [slug, keyPrefix] = await Promise.all([
    resolveUniqueProjectSlug(deps.kernel, principal, parsed.name, parsed.slug),
    resolveUniqueProjectKeyPrefix(deps.kernel, principal, parsed.name, parsed.keyPrefix),
  ]);
  const created = await deps.kernel.work.createProject(wsId, { ...parsed, slug, keyPrefix }, { id: op.entityId });
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: created.id, newVersion: created.version, entity: created, mutated: true };
}

async function handleProjectUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { op: "object.patch"; entityType: "project" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update project");
  const { project: existing, allSpaces } = await loadAuthorizedProject(
    deps.kernel,
    principal,
    op.entityId,
    "write",
  );
  const expectedVersion = op.expectedVersion ?? op.patch.expectedVersion;
  if (expectedVersion !== undefined && existing.version !== expectedVersion) {
    throw new SyncRejectedError("VERSION_CONFLICT", `Project "${op.entityId}" version mismatch`);
  }
  const parsed = updateProjectInputSchema.parse(op.patch);
  if (parsed.spaceId !== undefined) {
    if (
      !allSpaces.some((s) => s.id === parsed.spaceId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: parsed.spaceId }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
    }
    assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.Project, spaceId: parsed.spaceId }, allSpaces);
  }
  await assertValidProjectDescriptionDoc(deps.kernel, principal, parsed.descriptionDocId);
  await assertValidProjectGuidanceDoc(deps.kernel, principal, existing.id, parsed.guidanceDocId);

  const updated = await deps.kernel.work.updateProject(wsId, existing.id, parsed);
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, newVersion: updated.version, entity: updated, mutated: true };
}

async function handleProjectLifecycle(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { op: "object.lifecycle"; entityType: "project" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  const isDelete = op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Delete || op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete;
  if (isDelete) {
    const [existing, allSpaces] = await Promise.all([
      deps.kernel.work.getProjectById(wsId, op.entityId),
      getAllWorkspaceSpaces(deps.kernel, wsId),
    ]);
    if (!existing) {
      if (!hasUnrestrictedEntityReadScope(principal)) {
        throw new SyncRejectedError("NOT_FOUND", `Project "${op.entityId}" not found`);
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
    const tags =
      principal.scope.tagAllowlist !== undefined
        ? await deps.kernel.object.listTagsForEntity(wsId, "project", existing.id)
        : undefined;
    const target = {
      entityType: "project" as const,
      spaceId: existing.spaceId,
      ...(tags !== undefined ? { tags } : {}),
    };
    if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
      throw new SyncRejectedError("NOT_FOUND", `Project "${op.entityId}" not found`);
    }
    assertScope(principal.scope, "hard_delete", target, allSpaces, { hideUnseen: true });
    if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
      throw new SyncRejectedError("VERSION_CONFLICT", `Project "${op.entityId}" version mismatch`);
    }
    await deps.kernel.work.deleteProject(wsId, existing.id);
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
  }
  assertNonEmptyWritePrincipal(principal, `project.${op.transition}`);
  const { project } = await loadAuthorizedProject(deps.kernel, principal, op.entityId, "write");
  if (op.expectedVersion !== undefined && project.version !== op.expectedVersion) {
    throw new SyncRejectedError("VERSION_CONFLICT", `Project "${op.entityId}" version mismatch`);
  }
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Archive) {
    const updated = await deps.kernel.work.archiveProject(wsId, project.id);
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, newVersion: updated.version, entity: updated, mutated: true };
  }
  if (op.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore) {
    const updated = await deps.kernel.work.updateProject(wsId, project.id, { archived: false });
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, newVersion: updated.version, entity: updated, mutated: true };
  }
  throw new SyncRejectedError("VALIDATION_ERROR", `Unsupported project transition "${op.transition}"`);
}

async function handleMilestoneSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { entityType: "project_milestone" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, `${op.op}:${op.entityType}`);
  const projectId =
    op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle ? op.transitionParams?.projectId : op.payload.projectId;
  if (!projectId) {
    throw new InkadeError("VALIDATION_ERROR", `Project milestone op requires projectId`);
  }
  const { project, allSpaces } = await loadAuthorizedProject(
    deps.kernel,
    principal,
    projectId,
    "write",
  );
  if (!hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.ProjectMilestone, spaceId: project.spaceId }, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Milestone "${op.entityId}" not found`);
  }
  assertScope(
    principal.scope,
    op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle ? "soft_delete" : "write",
    { entityType: CORE_ENTITY_TYPES.byKey.ProjectMilestone, spaceId: project.spaceId },
    allSpaces,
  );

  const existing = await deps.kernel.work.getMilestoneById(wsId, op.entityId);
  if (existing && existing.projectId !== project.id) {
    throw new InkadeError("NOT_FOUND", `Milestone "${op.entityId}" not found`);
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Milestone "${op.entityId}" not found`);
    }
    if (op.expectedVersion !== undefined && existing.version !== op.expectedVersion) {
      throw new SyncRejectedError("VERSION_CONFLICT", `Milestone "${op.entityId}" version mismatch`);
    }
    await deps.kernel.work.deleteMilestone(wsId, existing.id, { projectId: project.id });
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
  }
  if (existing) {
    const updated = await deps.kernel.work.updateMilestone(
      wsId,
      existing.id,
      updateMilestoneInputSchema.parse(op.payload),
      { projectId: project.id },
    );
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, newVersion: updated.version, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.projectMilestone, op.entityId, "project_milestone.upsert");
  const created = await deps.kernel.work.createMilestone(
    wsId,
    project.id,
    createMilestoneInputSchema.parse({ ...op.payload, projectId: project.id }),
    { id: op.entityId },
  );
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: created.id, newVersion: created.version, entity: created, mutated: true };
}

async function authorizeWorkflowStateScope(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  scopeType: WorkflowScopeType,
  scopeId: string | null | undefined,
  allSpaces: readonly Space[],
  action: typeof SCOPE_ACTIONS.byKey.Read | typeof SCOPE_ACTIONS.byKey.Write = "write",
  notFoundMessage = "Workflow state not found",
): Promise<void> {
  if (action === SCOPE_ACTIONS.byKey.Write) {
    assertNonEmptyWritePrincipal(principal, "mutate workflow state");
  }
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace) {
    if (
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, spaceId: null }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    if (action === SCOPE_ACTIONS.byKey.Write) {
      assertAdminPrincipal(principal, allSpaces);
      assertScope(principal.scope, "write", { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, spaceId: null }, allSpaces);
    }
    return;
  }
  if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space) {
    if (
      !scopeId ||
      !allSpaces.some((s) => s.id === scopeId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: asSpaceId(scopeId) }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    assertVisibleThenScope(
      principal,
      action,
      { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, spaceId: asSpaceId(scopeId) },
      allSpaces,
      notFoundMessage,
    );
    return;
  }
  if (!scopeId) {
    throw new InkadeError("VALIDATION_ERROR", "project workflow state requires scopeId");
  }
  let projectSpaceId: Space["id"];
  try {
    const { project } = await loadAuthorizedProject(
      deps.kernel,
      principal,
      asProjectId(scopeId),
      action,
      { allSpaces },
    );
    projectSpaceId = project.spaceId;
  } catch (err) {
    rethrowAsResourceNotFound(err, notFoundMessage);
  }
  assertVisibleThenScope(
    principal,
    action,
    { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, spaceId: projectSpaceId },
    allSpaces,
    notFoundMessage,
  );
}

async function handleWorkflowStateSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { entityType: "workflow_state" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.kernel, wsId);

  if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    const parsed = deleteWorkflowStateInputSchema.parse({
      fallbackStateId: op.transitionParams?.fallbackStateId,
    });
    assertNonEmptyWritePrincipal(principal, "delete workflow state");
    const existing = await deps.kernel.work.getWorkflowStateById(wsId, op.entityId);
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Workflow state "${op.entityId}" not found`);
    }
    await authorizeWorkflowStateScope(
      deps,
      principal,
      existing.scopeType,
      existing.scopeId,
      spaces,
      "write",
      `Workflow state "${op.entityId}" not found`,
    );
    const fallback = await deps.kernel.work.getWorkflowStateById(wsId, parsed.fallbackStateId);
    if (!fallback) throw new InkadeError("NOT_FOUND", `Fallback workflow state "${parsed.fallbackStateId}" not found`);
    await authorizeWorkflowStateScope(
      deps,
      principal,
      fallback.scopeType,
      fallback.scopeId,
      spaces,
      "read",
      `Fallback workflow state "${parsed.fallbackStateId}" not found`,
    );
    await deps.kernel.work.deleteWithFallback(wsId, existing.id, fallback.id);
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: existing.id, mutated: true };
  }

  const existing = await deps.kernel.work.getWorkflowStateById(wsId, op.entityId);
  if (existing) {
    await authorizeWorkflowStateScope(
      deps,
      principal,
      existing.scopeType,
      existing.scopeId,
      spaces,
      "write",
      `Workflow state "${op.entityId}" not found`,
    );
    const updated = await deps.kernel.work.updateWorkflowState(
      wsId,
      existing.id,
      updateWorkflowStateInputSchema.parse(op.payload),
    );
    return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: updated.id, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.workflowState, op.entityId, "workflow_state.upsert");
  const parsed = createWorkflowStateInputSchema.parse(op.payload);
  await authorizeWorkflowStateScope(deps, principal, parsed.scopeType, parsed.scopeId, spaces, "write");
  const created = await deps.kernel.work.createWorkflowState(wsId, parsed, { id: op.entityId });
  return { status: SYNC_MUTATION_STATUSES.byKey.Applied, canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleWorkItemSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncWorkItemOp,
): Promise<SyncOpHandledResult> {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return handleTaskSyncOp(deps, principal, op);
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) return handleProjectCreate(deps, principal, op);
    if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch) return handleProjectUpdate(deps, principal, op);
    return handleProjectLifecycle(deps, principal, op);
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone) {
    return handleMilestoneSyncOp(deps, principal, op);
  }
  return handleWorkflowStateSyncOp(deps, principal, op);
}
