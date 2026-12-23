import {
  asProjectId,
  asSpaceId,
  auditUndoPayloadSchema,
  InkadeError,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  type AuditLogRecord,
  type AuditUndoPayload,
  type EntityRef,
  type EntityType,
  type Space,
  type SpaceId,
  type WorkflowScopeType,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertAdminPrincipal,
  assertScope,
  hasScopeAccess,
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

/**
 * Historical audit entries may point at spaces the target entity moved out of during the batch.
 * Rollback must hold both read visibility (no existence oracle) and write permission on each such
 * space before mutating the entity or replaying the undo payload.
 */
export function hasHistoricalAuditEntrySpaceAccess(
  principal: Principal,
  entries: readonly AuditLogRecord[],
  currentSpaceId: SpaceId | null,
  allSpaces: readonly Space[],
): boolean {
  for (const entry of entries) {
    if (!entry.spaceId || entry.spaceId === currentSpaceId) continue;
    const target = { entityType: "space" as const, spaceId: entry.spaceId };
    if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) return false;
    if (!hasScopeAccess(principal.scope, "write", target, allSpaces)) return false;
  }
  return true;
}

export function assertHistoricalAuditEntrySpaceAccess(
  principal: Principal,
  entries: readonly AuditLogRecord[],
  currentSpaceId: SpaceId | null,
  allSpaces: readonly Space[],
  notFoundMessage: string,
): void {
  for (const entry of entries) {
    if (!entry.spaceId || entry.spaceId === currentSpaceId) continue;
    const target = { entityType: "space" as const, spaceId: entry.spaceId };
    if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    assertScope(principal.scope, "write", target, allSpaces);
  }
}

async function authorizeWorkflowOrSchemaScope(
  kernel: Pick<AuditRollbackServiceDeps, "kernel">["kernel"],
  principal: Principal,
  scopeType: WorkflowScopeType | "template",
  scopeId: string | null,
  entityType:
    | Extract<EntityType, "workflow_state">
    | Extract<EntityType, "entity_property_schema">,
  allSpaces: readonly Space[],
  notFoundMessage: string,
): Promise<SpaceId | null> {
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace || scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template || !scopeId) {
    assertAdminPrincipal(principal, allSpaces);
    return null;
  }
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space) {
    const spaceId = asSpaceId(scopeId);
    const scopeTarget = { entityType, spaceId };
    // Visibility-first authorization MUST run before write-permission or existence checks to avoid oracles.
    if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    assertScope(principal.scope, "write", scopeTarget, allSpaces);
    return spaceId;
  }
  const { project } = await loadAuthorizedProject(
    kernel,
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
  const action = payload.kind === "task_delete" ? "hard_delete" : "write";
  const { task } = await loadAuthorizedTask(
    deps.kernel,
    principal,
    payload.taskId,
    action,
    { allowTrashed: true, allSpaces },
  );
  assertHistoricalAuditEntrySpaceAccess(
    principal,
    [record],
    task.spaceId,
    allSpaces,
    `Task "${payload.taskId}" not found`,
  );
  return {
    record,
    target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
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
  const action = payload.kind === "project_delete" ? "hard_delete" : "write";
  const { project } = await loadAuthorizedProject(
    deps.kernel,
    principal,
    payload.projectId,
    action,
    { allSpaces },
  );
  assertHistoricalAuditEntrySpaceAccess(
    principal,
    [record],
    project.spaceId,
    allSpaces,
    `Project "${payload.projectId}" not found`,
  );
  const tags = await deps.kernel.object.listTagsForEntity(
    principal.workspaceId,
    "project",
    project.id,
  );
  return {
    record,
    target: { entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: project.id },
    spaceId: project.spaceId,
    title: project.name,
    currentVersion: project.version,
    tags,
    undoPayload: payload,
  };
}

// Non-document/task/project/space undo deletions intentionally stay gated on "write" (B1 Decision 3).
async function inspectWorkflowStateUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "workflow_state_restore" | "workflow_state_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const notFoundMessage = `Workflow state "${payload.stateId}" not found`;
  const existing = await deps.kernel.work.getWorkflowStateById(principal.workspaceId, payload.stateId);
  let scopeType: WorkflowScopeType | "template";
  let scopeId: string | null;
  if (payload.kind === "workflow_state_restore") {
    scopeType = payload.scopeType;
    scopeId = payload.scopeId;
  } else if (existing) {
    scopeType = existing.scopeType;
    scopeId = existing.scopeId;
  } else if (record.spaceId) {
    scopeType = PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space;
    scopeId = record.spaceId;
  } else {
    scopeType = PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace;
    scopeId = null;
  }
  const spaceId = await authorizeWorkflowOrSchemaScope(
    deps.kernel,
    principal,
    scopeType,
    scopeId,
    "workflow_state",
    allSpaces,
    notFoundMessage,
  );
  assertHistoricalAuditEntrySpaceAccess(
    principal,
    [record],
    spaceId,
    allSpaces,
    notFoundMessage,
  );
  if (payload.kind === "workflow_state_delete" && !existing) {
    throw new InkadeError("NOT_FOUND", notFoundMessage);
  }
  return {
    record,
    target: { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, entityId: payload.stateId },
    spaceId,
    title: existing?.name ?? (payload.kind === "workflow_state_restore" ? payload.name : payload.stateId),
    currentVersion: null,
    tags: [],
    undoPayload: payload,
  };
}

// Non-document/task/project/space undo deletions intentionally stay gated on "write" (B1 Decision 3).
async function inspectCommentUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "entity_comment_restore" | "entity_comment_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const existing = await deps.kernel.object.getCommentById(principal.workspaceId, payload.commentId);
  const spaceId =
    existing?.spaceId ?? (payload.kind === "entity_comment_restore" ? payload.spaceId : record.spaceId);
  // Visibility-first authorization MUST run before any existence/soft-delete 409 check to avoid oracles.
  if (spaceId) {
    const scopeTarget = {
      entityType: "entity_comment" as const,
      spaceId,
      ...(existing ? { trustTier: existing.trustTier } : {}),
    };
    if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
      throw new InkadeError("NOT_FOUND", `Comment "${payload.commentId}" not found`);
    }
    assertScope(principal.scope, "write", scopeTarget, allSpaces);
  } else {
    assertAdminPrincipal(principal, allSpaces);
  }
  assertHistoricalAuditEntrySpaceAccess(
    principal,
    [record],
    spaceId,
    allSpaces,
    `Comment "${payload.commentId}" not found`,
  );
  if (payload.kind === "entity_comment_delete" && !existing) {
    throw new InkadeError("NOT_FOUND", `Comment "${payload.commentId}" not found`);
  }
  if (existing && existing.deletedAt !== null && payload.kind === "entity_comment_restore") {
    throw new InkadeError(
      "CONFLICT",
      `Comment "${payload.commentId}" was soft-deleted and cannot be updated in place`,
    );
  }
  return {
    record,
    target: { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, entityId: payload.commentId },
    spaceId,
    title:
      existing?.bodyMarkdown.slice(0, 80) ??
      (payload.kind === "entity_comment_restore" ? payload.bodyMarkdown.slice(0, 80) : payload.commentId),
    currentVersion: existing?.version ?? null,
    tags: [],
    undoPayload: payload,
  };
}

// Non-document/task/project/space undo deletions intentionally stay gated on "write" (B1 Decision 3).
async function inspectLinkUndo(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  record: AuditLogRecord,
  payload: Extract<AuditUndoPayload, { kind: "entity_link_restore" | "entity_link_delete" }>,
  allSpaces: readonly Space[],
): Promise<InspectedEntityUndoTarget> {
  const notFoundMessage = `Entity link "${payload.linkId}" not found`;
  const existing = await deps.kernel.object.getLinkById(principal.workspaceId, payload.linkId);
  const spaceId =
    existing?.srcSpaceId ?? (payload.kind === "entity_link_restore" ? payload.srcSpaceId : record.spaceId);
  // Visibility-first authorization MUST run before existence or write-permission checks to avoid oracles.
  if (spaceId) {
    const scopeTarget = { entityType: "entity_link" as const, spaceId };
    if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
      throw new InkadeError("NOT_FOUND", notFoundMessage);
    }
    assertScope(principal.scope, "write", scopeTarget, allSpaces);
  } else {
    assertAdminPrincipal(principal, allSpaces);
  }
  assertHistoricalAuditEntrySpaceAccess(
    principal,
    [record],
    spaceId,
    allSpaces,
    notFoundMessage,
  );
  if (payload.kind === "entity_link_delete" && !existing) {
    throw new InkadeError("NOT_FOUND", notFoundMessage);
  }
  return {
    record,
    target: { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, entityId: payload.linkId },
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
  const notFoundMessage = `Entity property schema "${payload.schemaId}" not found`;
  const spaceId = await authorizeWorkflowOrSchemaScope(
    deps.kernel,
    principal,
    payload.scopeType,
    payload.scopeId,
    "entity_property_schema",
    allSpaces,
    notFoundMessage,
  );
  assertHistoricalAuditEntrySpaceAccess(
    principal,
    [record],
    spaceId,
    allSpaces,
    notFoundMessage,
  );
  const currentSchema = await deps.kernel.object.getPropertySchema(principal.workspaceId, {
    entityType: payload.entityType,
    scopeType: payload.scopeType,
    scopeId: payload.scopeId,
  });
  return {
    record,
    target: { entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, entityId: payload.schemaId },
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
