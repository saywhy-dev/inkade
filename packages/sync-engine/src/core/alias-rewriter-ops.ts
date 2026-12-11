import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asWorkflowStateId,
  type DocumentId,
  type ProjectId,
  type ProjectMilestoneId,
  type SpaceId,
  type SyncMutationOp,
  type TaskId,
  type WorkflowStateId,
} from "@inkade/core";
import {
  resolveAliasedString,
  resolveEntityRefAlias,
  resolveOptionalString,
  resolveOptionalTypedId,
  resolveTypedId,
  rewriteAnchorWithNodeId,
  type DocOrOutlineOp,
} from "./alias-rewriter-helpers.ts";

export type WorkItemOp = Extract<
  SyncMutationOp,
  {
    kind:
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

function rewriteTaskFields<
  T extends {
    readonly spaceId?: SpaceId | undefined;
    readonly projectId?: ProjectId | null | undefined;
    readonly milestoneId?: ProjectMilestoneId | null | undefined;
    readonly parentTaskId?: TaskId | null | undefined;
    readonly statusId?: WorkflowStateId | null | undefined;
  },
>(fields: T, aliases: ReadonlyMap<string, string>): T {
  return {
    ...fields,
    ...(fields.spaceId !== undefined ? { spaceId: resolveTypedId(aliases, fields.spaceId, asSpaceId) } : {}),
    ...(fields.projectId !== undefined ? { projectId: resolveOptionalTypedId(aliases, fields.projectId, asProjectId) } : {}),
    ...(fields.milestoneId !== undefined
      ? { milestoneId: resolveOptionalTypedId(aliases, fields.milestoneId, asProjectMilestoneId) }
      : {}),
    ...(fields.parentTaskId !== undefined ? { parentTaskId: resolveOptionalTypedId(aliases, fields.parentTaskId, asTaskId) } : {}),
    ...(fields.statusId !== undefined ? { statusId: resolveOptionalTypedId(aliases, fields.statusId, asWorkflowStateId) } : {}),
  };
}

function rewriteProjectFields<
  T extends {
    readonly spaceId?: SpaceId | undefined;
    readonly descriptionDocId?: DocumentId | null | undefined;
    readonly guidanceDocId?: DocumentId | null | undefined;
  },
>(fields: T, aliases: ReadonlyMap<string, string>): T {
  return {
    ...fields,
    ...(fields.spaceId !== undefined ? { spaceId: resolveTypedId(aliases, fields.spaceId, asSpaceId) } : {}),
    ...(fields.descriptionDocId !== undefined
      ? { descriptionDocId: resolveOptionalTypedId(aliases, fields.descriptionDocId, asDocumentId) }
      : {}),
    ...(fields.guidanceDocId !== undefined
      ? { guidanceDocId: resolveOptionalTypedId(aliases, fields.guidanceDocId, asDocumentId) }
      : {}),
  };
}

export function rewriteWorkItemOp(op: WorkItemOp, aliases: ReadonlyMap<string, string>): SyncMutationOp {
  switch (op.kind) {
    case "task.create":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTaskId), input: rewriteTaskFields(op.input, aliases) };
    case "task.update":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTaskId), patch: rewriteTaskFields(op.patch, aliases) };
    case "task.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTaskId) };
    case "project.create":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asProjectId), input: rewriteProjectFields(op.input, aliases) };
    case "project.update":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asProjectId), patch: rewriteProjectFields(op.patch, aliases) };
    case "project.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asProjectId) };
    case "project_milestone.upsert":
    case "project_milestone.delete":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asProjectMilestoneId),
        projectId: resolveTypedId(aliases, op.projectId, asProjectId),
      };
    case "workflow_state.upsert": {
      const nextScopeId =
        "scopeId" in op.input && op.input.scopeId !== undefined && op.input.scopeId !== null
          ? resolveAliasedString(aliases, op.input.scopeId)
          : undefined;
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asWorkflowStateId),
        input: { ...op.input, ...(nextScopeId !== undefined ? { scopeId: nextScopeId } : {}) },
      };
    }
    case "workflow_state.delete":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asWorkflowStateId),
        fallbackStateId: resolveTypedId(aliases, op.fallbackStateId, asWorkflowStateId),
      };
  }
}

export type CollabOrTagOp = Extract<
  SyncMutationOp,
  {
    kind:
      | "entity_comment.create"
      | "entity_comment.update"
      | "entity_comment.delete"
      | "entity_link.create"
      | "entity_link.update"
      | "entity_link.delete"
      | "tag.attach"
      | "tag.detach"
      | "attachment.bind_entity"
      | "attachment.unbind_entity";
  }
>;

export function rewriteCollabOrTagOp(op: CollabOrTagOp, aliases: ReadonlyMap<string, string>): SyncMutationOp {
  switch (op.kind) {
    case "entity_comment.create":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityCommentId),
        targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId),
        ...(op.spaceId !== undefined ? { spaceId: resolveTypedId(aliases, op.spaceId, asSpaceId) } : {}),
        input: {
          ...op.input,
          targetId: resolveEntityRefAlias(aliases, op.input.targetType, op.input.targetId),
          ...(op.input.parentId !== undefined
            ? { parentId: resolveOptionalTypedId(aliases, op.input.parentId, asEntityCommentId) ?? null }
            : {}),
          ...(op.input.anchor !== undefined ? { anchor: rewriteAnchorWithNodeId(aliases, op.input.anchor) } : {}),
        },
      };
    case "entity_comment.update":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityCommentId),
        patch: {
          ...op.patch,
          ...(op.patch.anchor !== undefined ? { anchor: rewriteAnchorWithNodeId(aliases, op.patch.anchor) } : {}),
        },
      };
    case "entity_comment.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asEntityCommentId) };
    case "entity_link.create": {
      const nextDstId =
        op.input.dstId !== undefined && op.input.dstId !== null
          ? resolveEntityRefAlias(aliases, op.input.dstType, op.input.dstId)
          : op.input.dstId;
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asLinkId),
        input: {
          ...op.input,
          srcId: resolveEntityRefAlias(aliases, op.input.srcType, op.input.srcId),
          ...(op.input.dstId !== undefined ? { dstId: nextDstId } : {}),
          ...(op.input.anchor !== undefined ? { anchor: rewriteAnchorWithNodeId(aliases, op.input.anchor) } : {}),
        },
      };
    }
    case "entity_link.update":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asLinkId),
        patch: {
          ...op.patch,
          ...(op.patch.dstId !== undefined ? { dstId: resolveOptionalString(aliases, op.patch.dstId) } : {}),
          ...(op.patch.anchor !== undefined ? { anchor: rewriteAnchorWithNodeId(aliases, op.patch.anchor) } : {}),
        },
      };
    case "entity_link.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asLinkId) };
    case "tag.attach":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityTagId),
        ...(op.spaceId !== undefined ? { spaceId: resolveTypedId(aliases, op.spaceId, asSpaceId) } : {}),
        targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId),
      };
    case "tag.detach":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityTagId),
        targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId),
      };
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityAttachmentId),
        attachmentId: resolveTypedId(aliases, op.attachmentId, asAttachmentId),
        targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId),
      };
  }
}

export function rewriteSavedViewUpsertOp(
  op: Extract<SyncMutationOp, { kind: "saved_view.upsert" }>,
  aliases: ReadonlyMap<string, string>,
): Extract<SyncMutationOp, { kind: "saved_view.upsert" }> {
  const filter = op.input.filter;
  const nextTaskFilter = filter?.taskFilter
    ? {
        ...filter.taskFilter,
        ...(filter.taskFilter.spaceId !== undefined
          ? { spaceId: resolveTypedId(aliases, filter.taskFilter.spaceId, asSpaceId) }
          : {}),
        ...(filter.taskFilter.projectId !== undefined
          ? { projectId: resolveTypedId(aliases, filter.taskFilter.projectId, asProjectId) }
          : {}),
        ...(filter.taskFilter.statusId !== undefined
          ? { statusId: resolveTypedId(aliases, filter.taskFilter.statusId, asWorkflowStateId) }
          : {}),
      }
    : undefined;
  const nextFilter = filter
    ? {
        ...filter,
        ...(filter.spaceId !== undefined
          ? { spaceId: resolveTypedId(aliases, filter.spaceId, asSpaceId) }
          : {}),
        ...(filter.projectId !== undefined
          ? { projectId: resolveTypedId(aliases, filter.projectId, asProjectId) }
          : {}),
        ...(nextTaskFilter !== undefined ? { taskFilter: nextTaskFilter } : {}),
      }
    : undefined;
  return {
    ...op,
    entityId: resolveTypedId(aliases, op.entityId, asSavedViewId),
    input: {
      ...op.input,
      ...(nextFilter !== undefined ? { filter: nextFilter } : {}),
    },
  };
}

export function rewriteOtherRootOp(
  op: Exclude<SyncMutationOp, DocOrOutlineOp | WorkItemOp | CollabOrTagOp>,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  switch (op.kind) {
    case "entity_property_schema.upsert":
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityPropertySchemaId),
        ...(op.scopeId !== undefined
          ? { scopeId: resolveOptionalString(aliases, op.scopeId) ?? null }
          : {}),
      };
    case "entity_property_schema.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asEntityPropertySchemaId) };
    case "space.upsert": {
      const nextParentId = "parentId" in op.input
        ? resolveOptionalTypedId(aliases, op.input.parentId, asSpaceId)
        : undefined;
      const nextGuidanceDocId = "guidanceDocId" in op.input
        ? resolveOptionalTypedId(aliases, op.input.guidanceDocId, asDocumentId)
        : undefined;
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asSpaceId),
        input: {
          ...op.input,
          ...(nextParentId !== undefined ? { parentId: nextParentId ?? null } : {}),
          ...(nextGuidanceDocId !== undefined ? { guidanceDocId: nextGuidanceDocId ?? null } : {}),
        },
      };
    }
    case "space.archive":
    case "space.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asSpaceId) };
    case "document_template.upsert":
    case "document_template.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTemplateId) };
    case "saved_view.upsert":
      return rewriteSavedViewUpsertOp(op, aliases);
    case "saved_view.delete":
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asSavedViewId) };
    case "preferences.patch":
    case "tag.upsert_meta":
      return op;
    default: {
      const _exhaustive: never = op;
      return _exhaustive;
    }
  }
}
