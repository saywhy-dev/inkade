import {
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  COMMENT_STATUSES,
  InkadeError,
  WORKFLOW_SCOPE_TYPES,
  type AuditUndoPayload,
  type EntityRef,
  type InkadeEntityChangeAction,
  type SpaceId,
  COMMENT_AUTHOR_TYPES,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import type { AuditRollbackServiceDeps, PendingSseEvent } from "./contracts.ts";
import {
  type InspectedEntityUndoTarget,
} from "./entity-inspect.ts";
import { polymorphicEntityChangedEvent, spaceEntityEvent } from "./events.ts";

export { inspectAndAuthorizeEntityUndo, type InspectedEntityUndoTarget } from "./entity-inspect.ts";

export interface AppliedEntityUndoOutcome {
  readonly target: EntityRef;
  readonly spaceId: SpaceId | null;
  readonly restoredVersion: number | null;
  readonly summary: string;
  readonly events: readonly PendingSseEvent[];
}

async function applyTaskUndoInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  inspected: InspectedEntityUndoTarget,
  payload: Extract<AuditUndoPayload, { kind: "task_restore" | "task_delete" }>,
): Promise<AppliedEntityUndoOutcome> {
  const tasks = deps.kernel.work;
  const emit = (action: InkadeEntityChangeAction) => [
    polymorphicEntityChangedEvent(
      principal,
      { entityType: CORE_ENTITY_TYPES.byKey.Task, id: payload.taskId, spaceId: inspected.spaceId, tags: inspected.tags },
      action,
    ),
  ];
  if (payload.kind === "task_delete") {
    await tasks.hardDeleteTaskTree(principal.workspaceId, payload.taskId);
    return {
      target: inspected.target,
      spaceId: inspected.spaceId,
      restoredVersion: null,
      summary: `Deleted task "${inspected.title}" created by audited mutation`,
      events: emit("deleted"),
    };
  }
  let latest = await tasks.getTaskById(principal.workspaceId, payload.taskId);
  if (!latest) throw new InkadeError("NOT_FOUND", `Task "${payload.taskId}" not found`);
  if (payload.priorTrashedAt === null && latest.trashedAt !== null) {
    latest = await tasks.restoreTask(principal.workspaceId, payload.taskId);
  } else if (payload.priorTrashedAt != null && latest.trashedAt === null) {
    const trashed = await tasks.trashTaskTree(principal.workspaceId, payload.taskId, payload.priorTrashedAt);
    latest = trashed.find((t) => t.id === payload.taskId) ?? latest;
  }
  const f = payload.priorFields;
  const fieldPatch = {
    ...(f.title !== undefined ? { title: f.title } : {}),
    ...(f.descriptionMarkdown !== undefined ? { descriptionMarkdown: f.descriptionMarkdown } : {}),
    ...(f.priority !== undefined ? { priority: f.priority } : {}),
    ...(f.projectId !== undefined ? { projectId: f.projectId } : {}),
    ...(f.milestoneId !== undefined ? { milestoneId: f.milestoneId } : {}),
    ...(f.scheduledDate !== undefined ? { scheduledDate: f.scheduledDate } : {}),
    ...(f.scheduledEndDate !== undefined ? { scheduledEndDate: f.scheduledEndDate } : {}),
    ...(f.dueDate !== undefined ? { dueDate: f.dueDate } : {}),
    ...(f.assigneeId !== undefined ? { assigneeId: f.assigneeId } : {}),
  };
  if (Object.keys(fieldPatch).length > 0 || f.statusId !== undefined) {
    latest = await tasks.updateTask(
      principal.workspaceId,
      payload.taskId,
      fieldPatch,
      f.statusId !== undefined ? { statusId: f.statusId } : undefined,
    );
  }
  return {
    target: inspected.target,
    spaceId: latest.spaceId,
    restoredVersion: latest.version,
    summary: `Restored task "${latest.title}"`,
    events: emit("restored"),
  };
}

async function applyProjectUndoInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  inspected: InspectedEntityUndoTarget,
  payload: Extract<AuditUndoPayload, { kind: "project_restore" | "project_delete" }>,
): Promise<AppliedEntityUndoOutcome> {
  const projects = deps.kernel.work;
  const emit = (action: InkadeEntityChangeAction) => [
    polymorphicEntityChangedEvent(
      principal,
      { entityType: CORE_ENTITY_TYPES.byKey.Project, id: payload.projectId, spaceId: inspected.spaceId, tags: inspected.tags },
      action,
    ),
  ];
  if (payload.kind === "project_delete") {
    await projects.deleteProject(principal.workspaceId, payload.projectId);
    return {
      target: inspected.target,
      spaceId: inspected.spaceId,
      restoredVersion: null,
      summary: `Deleted project "${inspected.title}" created by audited mutation`,
      events: emit("deleted"),
    };
  }
  const f = payload.priorFields;
  const updated = await projects.updateProject(principal.workspaceId, payload.projectId, {
    ...(f.name !== undefined ? { name: f.name } : {}),
    ...(f.summary !== undefined ? { summary: f.summary } : {}),
    ...(f.status !== undefined ? { status: f.status } : {}),
    ...(payload.priorArchivedAt !== undefined ? { archived: payload.priorArchivedAt !== null } : {}),
  });
  return {
    target: inspected.target,
    spaceId: updated.spaceId,
    restoredVersion: updated.version,
    summary: `Restored project "${updated.name}"`,
    events: emit("restored"),
  };
}

async function applyWorkflowStateUndoInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  inspected: InspectedEntityUndoTarget,
  payload: Extract<AuditUndoPayload, { kind: "workflow_state_restore" | "workflow_state_delete" }>,
): Promise<AppliedEntityUndoOutcome> {
  const workflowStates = deps.kernel.work;
  if (payload.kind === "workflow_state_delete") {
    await workflowStates.deleteWithFallback(principal.workspaceId, payload.stateId, payload.fallbackStateId);
    return {
      target: inspected.target,
      spaceId: inspected.spaceId,
      restoredVersion: null,
      summary: `Removed workflow state "${inspected.title}" created by audited mutation`,
      events: [polymorphicEntityChangedEvent(principal, { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, id: payload.stateId, spaceId: inspected.spaceId }, "deleted")],
    };
  }
  const existing = await workflowStates.getWorkflowStateById(principal.workspaceId, payload.stateId);
  if (existing) {
    await workflowStates.updateWorkflowState(principal.workspaceId, payload.stateId, {
      name: payload.name,
      category: payload.category,
      color: payload.color,
      position: payload.position,
      isDefault: payload.isDefault,
    });
  } else {
    const scopeId =
      payload.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && payload.scopeId
        ? asSpaceId(payload.scopeId)
        : payload.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && payload.scopeId
          ? asProjectId(payload.scopeId)
          : null;
    await workflowStates.createWorkflowState(
      principal.workspaceId,
      {
        scopeType: payload.scopeType,
        scopeId,
        name: payload.name,
        category: payload.category,
        color: payload.color,
        position: payload.position,
        isDefault: payload.isDefault,
      },
      { id: payload.stateId },
    );
  }
  return {
    target: inspected.target,
    spaceId: inspected.spaceId,
    restoredVersion: null,
    summary: `Restored workflow state "${payload.name}"`,
    events: [polymorphicEntityChangedEvent(principal, { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, id: payload.stateId, spaceId: inspected.spaceId }, "restored")],
  };
}

async function applyCommentUndoInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  inspected: InspectedEntityUndoTarget,
  payload: Extract<AuditUndoPayload, { kind: "entity_comment_restore" | "entity_comment_delete" }>,
): Promise<AppliedEntityUndoOutcome> {
  const comments = deps.kernel.object;
  if (payload.kind === "entity_comment_delete") {
    await comments.deleteComment(principal.workspaceId, payload.commentId);
    return {
      target: inspected.target,
      spaceId: inspected.spaceId,
      restoredVersion: null,
      summary: `Deleted entity comment "${payload.commentId}" created by audited mutation`,
      events: [polymorphicEntityChangedEvent(principal, { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, id: payload.commentId, spaceId: inspected.spaceId }, "deleted")],
    };
  }
  const existing = await comments.getCommentById(principal.workspaceId, payload.commentId);
  let restoredVersion = payload.version;
  if (existing) {
    const updated = await comments.updateComment(principal.workspaceId, payload.commentId, {
      color: payload.color,
      bodyMarkdown: payload.bodyMarkdown,
      status: payload.status,
    });
    restoredVersion = updated.version;
  } else {
    let created = await comments.createComment(principal.workspaceId, {
      id: payload.commentId,
      spaceId: payload.spaceId,
      targetType: payload.targetType,
      targetId: payload.targetId,
      parentId: payload.parentId ? asEntityCommentId(payload.parentId) : null,
      anchorKind: payload.anchorKind,
      color: payload.color,
      bodyMarkdown: payload.bodyMarkdown,
      authorType: COMMENT_AUTHOR_TYPES.byKey.Human,
      authorName: "Audit Rollback",
    });
    if (payload.status === COMMENT_STATUSES.byKey.Resolved) {
      created = await comments.updateCommentStatus(principal.workspaceId, created.id, {
        status: COMMENT_STATUSES.byKey.Resolved,
        resolvedAt: new Date().toISOString(),
        resolvedByType: principal.actorType,
      });
    }
    restoredVersion = created.version;
  }
  return {
    target: inspected.target,
    spaceId: inspected.spaceId,
    restoredVersion,
    summary: `Restored comment "${payload.commentId}"`,
    events: [polymorphicEntityChangedEvent(principal, { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, id: payload.commentId, spaceId: inspected.spaceId }, "restored")],
  };
}

async function applyLinkUndoInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  inspected: InspectedEntityUndoTarget,
  payload: Extract<AuditUndoPayload, { kind: "entity_link_restore" | "entity_link_delete" }>,
): Promise<AppliedEntityUndoOutcome> {
  const links = deps.kernel.object;
  if (payload.kind === "entity_link_delete") {
    await links.deleteLink(principal.workspaceId, payload.linkId);
    return {
      target: inspected.target,
      spaceId: inspected.spaceId,
      restoredVersion: null,
      summary: `Deleted entity link "${payload.linkId}" created by audited mutation`,
      events: [polymorphicEntityChangedEvent(principal, { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, id: payload.linkId, spaceId: inspected.spaceId }, "deleted")],
    };
  }
  const existing = await links.getLinkById(principal.workspaceId, payload.linkId);
  const next = existing
    ? await links.updateLink(principal.workspaceId, payload.linkId, {
        dstId: payload.dstId,
        dstUnresolvedKey: payload.dstUnresolvedKey,
        dstSpaceId: payload.dstSpaceId,
        relationKind: payload.relationKind,
        reanchorStatus: payload.reanchorStatus,
      })
    : await links.createLink(principal.workspaceId, {
        id: payload.linkId,
        srcType: payload.srcType,
        srcId: payload.srcId,
        srcSpaceId: payload.srcSpaceId,
        dstType: payload.dstType,
        dstId: payload.dstId,
        dstSpaceId: payload.dstSpaceId,
        dstUnresolvedKey: payload.dstUnresolvedKey,
        relationKind: payload.relationKind,
      });
  return {
    target: inspected.target,
    spaceId: next.srcSpaceId,
    restoredVersion: next.version,
    summary: `Restored entity link "${payload.linkId}"`,
    events: [polymorphicEntityChangedEvent(principal, { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, id: payload.linkId, spaceId: next.srcSpaceId }, "restored")],
  };
}

export async function applyEntityUndoInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  inspected: InspectedEntityUndoTarget,
): Promise<AppliedEntityUndoOutcome> {
  const payload = inspected.undoPayload;
  switch (payload.kind) {
    case "task_restore":
    case "task_delete":
      return applyTaskUndoInTx(deps, principal, inspected, payload);
    case "project_restore":
    case "project_delete":
      return applyProjectUndoInTx(deps, principal, inspected, payload);
    case "workflow_state_restore":
    case "workflow_state_delete":
      return applyWorkflowStateUndoInTx(deps, principal, inspected, payload);
    case "entity_comment_restore":
    case "entity_comment_delete":
      return applyCommentUndoInTx(deps, principal, inspected, payload);
    case "entity_link_restore":
    case "entity_link_delete":
      return applyLinkUndoInTx(deps, principal, inspected, payload);
    case "entity_property_schema_restore": {
      const saved = await deps.kernel.object.upsertPropertySchema(principal.workspaceId, {
        id: payload.schemaId,
        spaceId: inspected.spaceId,
        entityType: payload.entityType,
        scopeType: payload.scopeType,
        scopeId: payload.scopeId,
        fields: payload.priorFields,
      });
      return {
        target: inspected.target,
        spaceId: inspected.spaceId,
        restoredVersion: saved.schemaVersion,
        summary: `Restored property schema "${saved.id}" (${saved.entityType})`,
        events: inspected.spaceId
          ? [spaceEntityEvent(principal, inspected.spaceId, "entity_property_schema", "updated", saved.id)]
          : [],
      };
    }
  }
}
