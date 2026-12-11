import {
  asProjectId,
  asSpaceId,
  auditUndoPayloadSchema,
  InkadeError,
  type AuditLogRecord,
  type AuditUndoPayload,
  type EntityRef,
  type Space,
  type SpaceId,
  type WorkflowScopeType,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertAdminPrincipal,
  assertScope,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "../scope-guard.ts";
import type { AuditRollbackServiceDeps } from "./contracts.ts";

export interface InspectedEntityUndoTarget {
  readonly record: AuditLogRecord;
  readonly target: EntityRef;
  readonly spaceId: SpaceId | null;
  readonly title: string;
  readonly currentVersion: number | null;
  readonly tags: readonly string[];
  readonly undoPayload: AuditUndoPayload;
}

export function assertRepoPresent<T>(repo: T | undefined, entityName: string): T {
  if (!repo) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Repository for "${entityName}" rollback is not configured`,
    );
  }
  return repo;
}

function assertHardDeleteAllowed(principal: Principal): void {
  if (principal.scope.denyHardDelete) {
    throw new InkadeError("HARD_DELETE_BLOCKED", "hard_delete is blocked by token policy");
  }
}

async function authorizeWorkflowOrSchemaScope(
  deps: Pick<AuditRollbackServiceDeps, "projectRepo" | "spaceRepo" | "entityTagRepo">,
  principal: Principal,
  scopeType: WorkflowScopeType | "template",
  scopeId: string | null,
  entityType: "workflow_state" | "entity_property_schema",
  allSpaces: readonly Space[],
): Promise<SpaceId | null> {
  if (scopeType === "workspace" || scopeType === "template" || !scopeId) {
    assertAdminPrincipal(principal, allSpaces);
    return null;
  }
  if (scopeType === "space") {
    const spaceId = asSpaceId(scopeId);
    assertScope(principal.scope, "write", { entityType, spaceId }, allSpaces);
    return spaceId;
  }
  const projectRepo = assertRepoPresent(deps.projectRepo, "project");
  const { project } = await loadAuthorizedProject(
    { projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
    principal,
    asProjectId(scopeId),
    "write",
    { allSpaces },
  );
  return project.spaceId;
}

async function inspectTaskUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "task_restore" | "task_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const taskRepo = assertRepoPresent(deps.taskRepo, "task");
  const action = payload.kind === "task_delete" ? "hard_delete" : "write";
  if (payload.kind === "task_delete") assertHardDeleteAllowed(principal);
  const { task } = await loadAuthorizedTask(
    { taskRepo, spaceRepo: deps.spaceRepo },
    principal,
    payload.taskId,
    action,
    { allowTrashed: true, allSpaces },
  );
  return {
    record,
    target: { entityType: "task", entityId: task.id },
    spaceId: task.spaceId,
    title: task.title,
    currentVersion: task.version,
    tags: task.tags,
    undoPayload: payload,
  };
}

async function inspectProjectUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "project_restore" | "project_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const projectRepo = assertRepoPresent(deps.projectRepo, "project");
  const action = payload.kind === "project_delete" ? "hard_delete" : "write";
  if (payload.kind === "project_delete") assertHardDeleteAllowed(principal);
  const { project } = await loadAuthorizedProject(
    { projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
    principal,
    payload.projectId,
    action,
    { allSpaces },
  );
  const tags = deps.entityTagRepo
    ? await deps.entityTagRepo.listTagsForEntity(principal.workspaceId, "project", project.id)
    : [];
  return {
    record,
    target: { entityType: "project", entityId: project.id },
    spaceId: project.spaceId,
    title: project.name,
    currentVersion: project.version,
    tags,
    undoPayload: payload,
  };
}

async function inspectWorkflowStateUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "workflow_state_restore" | "workflow_state_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const workflowStateRepo = assertRepoPresent(deps.workflowStateRepo, "workflow_state");
  const existing = await workflowStateRepo.getWorkflowStateById(principal.workspaceId, payload.stateId);
  if (payload.kind === "workflow_state_delete" && !existing) {
    throw new InkadeError("NOT_FOUND", `Workflow state "${payload.stateId}" not found`);
  }
  const scopeType =
    payload.kind === "workflow_state_restore" ? payload.scopeType : existing?.scopeType ?? "workspace";
  const scopeId =
    payload.kind === "workflow_state_restore" ? payload.scopeId : existing?.scopeId ?? null;
  const spaceId = await authorizeWorkflowOrSchemaScope(
    deps,
    principal,
    scopeType,
    scopeId,
    "workflow_state",
    allSpaces,
  );
  return {
    record,
    target: { entityType: "workflow_state", entityId: payload.stateId },
    spaceId,
    title: existing?.name ?? (payload.kind === "workflow_state_restore" ? payload.name : payload.stateId),
    currentVersion: null,
    tags: [],
    undoPayload: payload,
  };
}

async function inspectCommentUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "entity_comment_restore" | "entity_comment_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const commentRepo = assertRepoPresent(deps.entityCommentRepo, "entity_comment");
  const existing = await commentRepo.getCommentById(principal.workspaceId, payload.commentId);
  if (payload.kind === "entity_comment_delete" && !existing) {
    throw new InkadeError("NOT_FOUND", `Comment "${payload.commentId}" not found`);
  }
  if (existing && existing.deletedAt !== null && payload.kind === "entity_comment_restore") {
    throw new InkadeError(
      "CONFLICT",
      `Comment "${payload.commentId}" was soft-deleted and cannot be updated in place`,
    );
  }
  const spaceId =
    existing?.spaceId ?? (payload.kind === "entity_comment_restore" ? payload.spaceId : record.spaceId);
  if (spaceId) assertScope(principal.scope, "write", { entityType: "entity_comment", spaceId }, allSpaces);
  else assertAdminPrincipal(principal, allSpaces);
  return {
    record,
    target: { entityType: "entity_comment", entityId: payload.commentId },
    spaceId,
    title:
      existing?.bodyMarkdown.slice(0, 80) ??
      (payload.kind === "entity_comment_restore" ? payload.bodyMarkdown.slice(0, 80) : payload.commentId),
    currentVersion: existing?.version ?? null,
    tags: [],
    undoPayload: payload,
  };
}

async function inspectLinkUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "entity_link_restore" | "entity_link_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const linkRepo = assertRepoPresent(deps.entityLinkRepo, "entity_link");
  const existing = await linkRepo.getLinkById(principal.workspaceId, payload.linkId);
  if (payload.kind === "entity_link_delete" && !existing) {
    throw new InkadeError("NOT_FOUND", `Entity link "${payload.linkId}" not found`);
  }
  const spaceId =
    existing?.srcSpaceId ?? (payload.kind === "entity_link_restore" ? payload.srcSpaceId : record.spaceId);
  if (spaceId) assertScope(principal.scope, "write", { entityType: "entity_link", spaceId }, allSpaces);
  else assertAdminPrincipal(principal, allSpaces);
  return {
    record,
    target: { entityType: "entity_link", entityId: payload.linkId },
    spaceId,
    title: payload.linkId,
    currentVersion: existing?.version ?? null,
    tags: [],
    undoPayload: payload,
  };
}

async function inspectSchemaUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "entity_property_schema_restore" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const spaceId = await authorizeWorkflowOrSchemaScope(
    deps,
    principal,
    payload.scopeType,
    payload.scopeId,
    "entity_property_schema",
    allSpaces,
  );
  const currentSchema = await deps.entityPropertyRepo.getPropertySchema(principal.workspaceId, {
    entityType: payload.entityType,
    scopeType: payload.scopeType,
    scopeId: payload.scopeId,
  });
  return {
    record,
    target: { entityType: "entity_property_schema", entityId: payload.schemaId },
    spaceId,
    title: `${payload.entityType}:${payload.scopeType}`,
    currentVersion: currentSchema?.schemaVersion ?? null,
    tags: [],
    undoPayload: payload,
  };
}

export async function inspectAndAuthorizeEntityUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const checked = auditUndoPayloadSchema.safeParse(record.undoPayload);
  if (!checked.success) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Audit log "${record.id}" does not carry a valid entity undoPayload`,
    );
  }
  const payload = checked.data;
  switch (payload.kind) {
    case "task_restore":
    case "task_delete":
      return inspectTaskUndo(deps, principal, record, payload, allSpaces);
    case "project_restore":
    case "project_delete":
      return inspectProjectUndo(deps, principal, record, payload, allSpaces);
    case "workflow_state_restore":
    case "workflow_state_delete":
      return inspectWorkflowStateUndo(deps, principal, record, payload, allSpaces);
    case "entity_comment_restore":
    case "entity_comment_delete":
      return inspectCommentUndo(deps, principal, record, payload, allSpaces);
    case "entity_link_restore":
    case "entity_link_delete":
      return inspectLinkUndo(deps, principal, record, payload, allSpaces);
    case "entity_property_schema_restore":
      return inspectSchemaUndo(deps, principal, record, payload, allSpaces);
  }
}
