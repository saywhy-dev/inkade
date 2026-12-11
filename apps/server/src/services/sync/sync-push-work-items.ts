import {
  asProjectId,
  asSpaceId,
  createMilestoneInputSchema,
  createProjectInputSchema,
  createWorkflowStateInputSchema,
  deleteWorkflowStateInputSchema,
  ID_PREFIXES,
  InkadeError,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
  updateWorkflowStateInputSchema,
  type Space,
  type SyncMutationOp,
  type WorkflowScopeType,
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
} from "./sync-push-entity-types.ts";
import { handleTaskSyncOp } from "./sync-push-tasks.ts";

export type SyncWorkItemOp = Extract<
  SyncMutationOp,
  {
    readonly kind:
      | "task.create"
      | "task.update"
      | "task.delete"
      | "project.create"
      | "project.update"
      | "project.delete"
      | "project_milestone.upsert"
      | "project_milestone.delete"
      | "workflow_state.upsert"
      | "workflow_state.delete";
  }
>;

async function handleProjectCreate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { kind: "project.create" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "create project");
  assertSyncDeterministicId(ID_PREFIXES.project, op.entityId, "project.create");
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, wsId);

  const existing = await deps.projectRepo.getProjectById(wsId, op.entityId);
  if (existing) {
    if (!hasScopeAccess(principal.scope, "write", { entityType: "project", spaceId: existing.spaceId }, allSpaces)) {
      throw new InkadeError("CONFLICT", `Project ID "${op.entityId}" conflicts with existing project`);
    }
    return { status: "applied", canonicalEntityId: existing.id, newVersion: existing.version, entity: existing, mutated: false };
  }

  const parsed = createProjectInputSchema.parse(op.input);
  if (
    !allSpaces.some((s) => s.id === parsed.spaceId) ||
    !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: parsed.spaceId }, allSpaces)
  ) {
    throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
  }
  assertScope(principal.scope, "write", { entityType: "project", spaceId: parsed.spaceId }, allSpaces);
  await assertValidProjectDescriptionDoc({ documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo }, principal, parsed.descriptionDocId);
  await assertValidProjectGuidanceDoc({ documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo }, principal, op.entityId, parsed.guidanceDocId);

  const [slug, keyPrefix] = await Promise.all([
    resolveUniqueProjectSlug(deps.projectRepo, principal, parsed.name, parsed.slug),
    resolveUniqueProjectKeyPrefix(deps.projectRepo, principal, parsed.name, parsed.keyPrefix),
  ]);
  const created = await deps.projectRepo.createProject(wsId, { ...parsed, slug, keyPrefix }, { id: op.entityId });
  return { status: "applied", canonicalEntityId: created.id, newVersion: created.version, entity: created, mutated: true };
}

async function handleProjectUpdate(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { kind: "project.update" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "update project");
  const { project: existing, allSpaces } = await loadAuthorizedProject(
    { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
    principal,
    op.entityId,
    "write",
  );
  if (op.baseVersion !== undefined && existing.version !== op.baseVersion) {
    throw new SyncRejectedError("VERSION_CONFLICT", `Project "${op.entityId}" version mismatch`);
  }
  const parsed = updateProjectInputSchema.parse(op.patch);
  if (parsed.spaceId !== undefined) {
    if (
      !allSpaces.some((s) => s.id === parsed.spaceId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: parsed.spaceId }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", `Space "${parsed.spaceId}" not found`);
    }
    assertScope(principal.scope, "write", { entityType: "project", spaceId: parsed.spaceId }, allSpaces);
  }
  await assertValidProjectDescriptionDoc({ documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo }, principal, parsed.descriptionDocId);
  await assertValidProjectGuidanceDoc({ documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo }, principal, existing.id, parsed.guidanceDocId);

  const updated = await deps.projectRepo.updateProject(wsId, existing.id, parsed);
  return { status: "applied", canonicalEntityId: updated.id, newVersion: updated.version, entity: updated, mutated: true };
}

async function handleProjectDelete(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { kind: "project.delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, "delete project");
  const { project } = await loadAuthorizedProject(
    { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
    principal,
    op.entityId,
    "hard_delete",
  );
  await deps.projectRepo.deleteProject(wsId, project.id);
  return { status: "applied", canonicalEntityId: project.id, mutated: true };
}

async function handleMilestoneSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { kind: "project_milestone.upsert" | "project_milestone.delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  assertNonEmptyWritePrincipal(principal, op.kind);
  const { project, allSpaces } = await loadAuthorizedProject(
    { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
    principal,
    op.projectId,
    "write",
  );
  if (!hasScopeAccess(principal.scope, "read", { entityType: "project_milestone", spaceId: project.spaceId }, allSpaces)) {
    throw new InkadeError("NOT_FOUND", `Milestone "${op.entityId}" not found`);
  }
  assertScope(
    principal.scope,
    op.kind === "project_milestone.delete" ? "soft_delete" : "write",
    { entityType: "project_milestone", spaceId: project.spaceId },
    allSpaces,
  );

  const existing = await deps.projectRepo.getMilestoneById(wsId, op.entityId);
  if (existing && existing.projectId !== project.id) {
    throw new InkadeError("NOT_FOUND", `Milestone "${op.entityId}" not found`);
  }
  if (op.kind === "project_milestone.delete") {
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Milestone "${op.entityId}" not found`);
    }
    await deps.projectRepo.deleteMilestone(wsId, existing.id, { projectId: project.id });
    return { status: "applied", canonicalEntityId: existing.id, mutated: true };
  }
  if (existing) {
    const updated = await deps.projectRepo.updateMilestone(
      wsId,
      existing.id,
      updateMilestoneInputSchema.parse(op.input),
      { projectId: project.id },
    );
    return { status: "applied", canonicalEntityId: updated.id, newVersion: updated.version, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.projectMilestone, op.entityId, "project_milestone.upsert");
  const created = await deps.projectRepo.createMilestone(
    wsId,
    project.id,
    createMilestoneInputSchema.parse({ ...op.input, projectId: project.id }),
    { id: op.entityId },
  );
  return { status: "applied", canonicalEntityId: created.id, newVersion: created.version, entity: created, mutated: true };
}

async function authorizeWorkflowStateScope(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  scopeType: WorkflowScopeType,
  scopeId: string | null | undefined,
  allSpaces: readonly Space[],
  action: "read" | "write" = "write",
  notFoundMessage = "Workflow state not found",
): Promise<void> {
  if (action === "write") {
    assertNonEmptyWritePrincipal(principal, "mutate workflow state");
  }
  if (scopeType === "workspace") {
    if (
      !hasScopeAccess(principal.scope, "read", { entityType: "workflow_state", spaceId: null }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    if (action === "write") {
      assertAdminPrincipal(principal, allSpaces);
      assertScope(principal.scope, "write", { entityType: "workflow_state", spaceId: null }, allSpaces);
    }
    return;
  }
  if (scopeType === "space") {
    if (
      !scopeId ||
      !allSpaces.some((s) => s.id === scopeId) ||
      !hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId: asSpaceId(scopeId) }, allSpaces)
    ) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    assertVisibleThenScope(
      principal,
      action,
      { entityType: "workflow_state", spaceId: asSpaceId(scopeId) },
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
      { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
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
    { entityType: "workflow_state", spaceId: projectSpaceId },
    allSpaces,
    notFoundMessage,
  );
}

async function handleWorkflowStateSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: Extract<SyncWorkItemOp, { kind: "workflow_state.upsert" | "workflow_state.delete" }>,
): Promise<SyncOpHandledResult> {
  const wsId = principal.workspaceId;
  const spaces = await getAllWorkspaceSpaces(deps.spaceRepo, wsId);

  if (op.kind === "workflow_state.delete") {
    const parsed = deleteWorkflowStateInputSchema.parse({ fallbackStateId: op.fallbackStateId });
    assertNonEmptyWritePrincipal(principal, "delete workflow state");
    const existing = await deps.workflowStateRepo.getWorkflowStateById(wsId, op.entityId);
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
    const fallback = await deps.workflowStateRepo.getWorkflowStateById(wsId, parsed.fallbackStateId);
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
    await deps.workflowStateRepo.deleteWithFallback(wsId, existing.id, fallback.id);
    return { status: "applied", canonicalEntityId: existing.id, mutated: true };
  }

  const existing = await deps.workflowStateRepo.getWorkflowStateById(wsId, op.entityId);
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
    const updated = await deps.workflowStateRepo.updateWorkflowState(
      wsId,
      existing.id,
      updateWorkflowStateInputSchema.parse(op.input),
    );
    return { status: "applied", canonicalEntityId: updated.id, entity: updated, mutated: true };
  }
  assertSyncDeterministicId(ID_PREFIXES.workflowState, op.entityId, "workflow_state.upsert");
  const parsed = createWorkflowStateInputSchema.parse(op.input);
  await authorizeWorkflowStateScope(deps, principal, parsed.scopeType, parsed.scopeId, spaces, "write");
  const created = await deps.workflowStateRepo.createWorkflowState(wsId, parsed, { id: op.entityId });
  return { status: "applied", canonicalEntityId: created.id, entity: created, mutated: true };
}

export async function handleWorkItemSyncOp(
  deps: SyncEntityHandlerDeps,
  principal: Principal,
  op: SyncWorkItemOp,
): Promise<SyncOpHandledResult> {
  switch (op.kind) {
    case "task.create":
    case "task.update":
    case "task.delete":
      return handleTaskSyncOp(deps, principal, op);
    case "project.create":
      return handleProjectCreate(deps, principal, op);
    case "project.update":
      return handleProjectUpdate(deps, principal, op);
    case "project.delete":
      return handleProjectDelete(deps, principal, op);
    case "project_milestone.upsert":
    case "project_milestone.delete":
      return handleMilestoneSyncOp(deps, principal, op);
    case "workflow_state.upsert":
    case "workflow_state.delete":
      return handleWorkflowStateSyncOp(deps, principal, op);
  }
}
