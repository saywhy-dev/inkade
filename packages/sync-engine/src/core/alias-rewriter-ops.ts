import {
  asAttachmentId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asProjectId,
  asProjectMilestoneId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asTemplateId,
  asThreadBindingId,
  asWorkflowStateId,
  CORE_ENTITY_TYPES,
  SYNC_OP_NAMES,
  type CustomObjectLifecycleOp,
  type CustomObjectPatchOp,
  type CustomObjectUpsertOp,
  type DocumentId,
  type ObjectLifecycleOp,
  type ObjectPatchOp,
  type ObjectUpsertOp,
  type ProjectId,
  type ProjectMilestoneId,
  type RelationMutateOp,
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
import {
  isCustomObjectLifecycleOp,
  isCustomObjectPatchOp,
  isCustomObjectUpsertOp,
} from "./engine-helpers.ts";

type WorkItemObjectOp = ObjectUpsertOp | ObjectPatchOp | ObjectLifecycleOp;

export type WorkItemOp =
  | Extract<WorkItemObjectOp, { readonly entityType: "task" }>
  | Extract<WorkItemObjectOp, { readonly entityType: "project" }>
  | Extract<WorkItemObjectOp, { readonly entityType: "project_milestone" }>
  | Extract<WorkItemObjectOp, { readonly entityType: "workflow_state" }>;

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

function rewriteWorkItemUpsert(
  op: Extract<WorkItemOp, { op: "object.upsert" }>,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  switch (op.entityType) {
    case CORE_ENTITY_TYPES.byKey.Task:
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTaskId), payload: rewriteTaskFields(op.payload, aliases) };
    case CORE_ENTITY_TYPES.byKey.Project:
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asProjectId), payload: rewriteProjectFields(op.payload, aliases) };
    case CORE_ENTITY_TYPES.byKey.ProjectMilestone:
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asProjectMilestoneId),
        payload: { ...op.payload, projectId: resolveTypedId(aliases, op.payload.projectId, asProjectId) },
      };
    case CORE_ENTITY_TYPES.byKey.WorkflowState: {
      const nextScopeId =
        "scopeId" in op.payload && op.payload.scopeId !== undefined && op.payload.scopeId !== null
          ? resolveAliasedString(aliases, op.payload.scopeId)
          : undefined;
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asWorkflowStateId),
        payload: { ...op.payload, ...(nextScopeId !== undefined ? { scopeId: nextScopeId } : {}) },
      };
    }
  }
}

function rewriteWorkItemLifecycle(
  op: Extract<WorkItemOp, { op: "object.lifecycle" }>,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  const tp = op.transitionParams;
  switch (op.entityType) {
    case CORE_ENTITY_TYPES.byKey.Task:
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTaskId) };
    case CORE_ENTITY_TYPES.byKey.Project:
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asProjectId) };
    case CORE_ENTITY_TYPES.byKey.ProjectMilestone:
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asProjectMilestoneId),
        ...(tp
          ? {
              transitionParams: {
                ...tp,
                ...(tp.projectId !== undefined ? { projectId: resolveTypedId(aliases, tp.projectId, asProjectId) } : {}),
              },
            }
          : {}),
      };
    case CORE_ENTITY_TYPES.byKey.WorkflowState:
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asWorkflowStateId),
        ...(tp
          ? {
              transitionParams: {
                ...tp,
                ...(tp.fallbackStateId !== undefined
                  ? { fallbackStateId: resolveTypedId(aliases, tp.fallbackStateId, asWorkflowStateId) }
                  : {}),
              },
            }
          : {}),
      };
  }
}

export function rewriteWorkItemOp(op: WorkItemOp, aliases: ReadonlyMap<string, string>): SyncMutationOp {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    return rewriteWorkItemUpsert(op, aliases);
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
      return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTaskId), patch: rewriteTaskFields(op.patch, aliases) };
    }
    return { ...op, entityId: resolveTypedId(aliases, op.entityId, asProjectId), patch: rewriteProjectFields(op.patch, aliases) };
  }
  return rewriteWorkItemLifecycle(op, aliases);
}

export type CollabOrTagOp =
  | Extract<RelationMutateOp, { readonly relation: "entity_comment" }>
  | Extract<RelationMutateOp, { readonly relation: "entity_link" }>
  | Extract<RelationMutateOp, { readonly relation: "entity_tag" }>
  | Extract<RelationMutateOp, { readonly relation: "object_blob" }>
  | Extract<RelationMutateOp, { readonly relation: "thread_binding" }>;

function rewriteCommentRelation(
  op: Extract<CollabOrTagOp, { relation: "entity_comment" }>,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (op.action === "create") {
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
  }
  if (op.action === "update") {
    return {
      ...op,
      entityId: resolveTypedId(aliases, op.entityId, asEntityCommentId),
      patch: {
        ...op.patch,
        ...(op.patch.anchor !== undefined ? { anchor: rewriteAnchorWithNodeId(aliases, op.patch.anchor) } : {}),
      },
    };
  }
  return { ...op, entityId: resolveTypedId(aliases, op.entityId, asEntityCommentId) };
}

function rewriteLinkRelation(
  op: Extract<CollabOrTagOp, { relation: "entity_link" }>,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (op.action === "create") {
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
  if (op.action === "update") {
    return {
      ...op,
      entityId: resolveTypedId(aliases, op.entityId, asLinkId),
      patch: {
        ...op.patch,
        ...(op.patch.dstId !== undefined ? { dstId: resolveOptionalString(aliases, op.patch.dstId) } : {}),
        ...(op.patch.anchor !== undefined ? { anchor: rewriteAnchorWithNodeId(aliases, op.patch.anchor) } : {}),
      },
    };
  }
  return { ...op, entityId: resolveTypedId(aliases, op.entityId, asLinkId) };
}

export function rewriteCollabOrTagOp(op: CollabOrTagOp, aliases: ReadonlyMap<string, string>): SyncMutationOp {
  switch (op.relation) {
    case CORE_ENTITY_TYPES.byKey.EntityComment:
      return rewriteCommentRelation(op, aliases);
    case CORE_ENTITY_TYPES.byKey.EntityLink:
      return rewriteLinkRelation(op, aliases);
    case CORE_ENTITY_TYPES.byKey.EntityTag:
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityTagId),
        ...(op.action === "attach" && op.spaceId !== undefined
          ? { spaceId: resolveTypedId(aliases, op.spaceId, asSpaceId) }
          : {}),
        targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId),
      };
    case CORE_ENTITY_TYPES.byKey.ObjectBlob:
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asEntityAttachmentId),
        blobId: resolveTypedId(aliases, op.blobId, asAttachmentId),
        targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId),
      };
    case CORE_ENTITY_TYPES.byKey.ThreadBinding:
      if (op.action === "upsert") {
        return {
          ...op,
          entityId: resolveTypedId(aliases, op.entityId, asThreadBindingId),
          targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId),
          ...(op.spaceId !== undefined ? { spaceId: resolveTypedId(aliases, op.spaceId, asSpaceId) } : {}),
        };
      }
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asThreadBindingId),
        ...(op.targetType !== undefined && op.targetId !== undefined
          ? { targetId: resolveEntityRefAlias(aliases, op.targetType, op.targetId) }
          : {}),
      };
  }
}

function rewriteSavedViewUpsertOp(
  op: Extract<SyncMutationOp, { op: "object.upsert" }> & { readonly entityType: "saved_view" },
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  const filter = op.payload.filter;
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
    payload: {
      ...op.payload,
      ...(nextFilter !== undefined ? { filter: nextFilter } : {}),
    },
  };
}

function rewriteCustomObjectOp(
  op: CustomObjectUpsertOp | CustomObjectPatchOp | CustomObjectLifecycleOp,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
    return {
      ...op,
      entityId: resolveTypedId(aliases, op.entityId, asObjectId),
      payload: {
        ...op.payload,
        ...(op.payload.spaceId !== undefined
          ? { spaceId: resolveOptionalTypedId(aliases, op.payload.spaceId, asSpaceId) ?? null }
          : {}),
        ...(op.payload.parentId !== undefined
          ? { parentId: resolveOptionalTypedId(aliases, op.payload.parentId, asObjectId) ?? null }
          : {}),
        ...(op.payload.coverBlobId !== undefined
          ? { coverBlobId: resolveOptionalTypedId(aliases, op.payload.coverBlobId, asAttachmentId) ?? null }
          : {}),
      },
    };
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
    return {
      ...op,
      entityId: resolveTypedId(aliases, op.entityId, asObjectId),
      patch: {
        ...op.patch,
        ...(op.patch.spaceId !== undefined
          ? { spaceId: resolveOptionalTypedId(aliases, op.patch.spaceId, asSpaceId) ?? null }
          : {}),
        ...(op.patch.parentId !== undefined
          ? { parentId: resolveOptionalTypedId(aliases, op.patch.parentId, asObjectId) ?? null }
          : {}),
        ...(op.patch.coverBlobId !== undefined
          ? { coverBlobId: resolveOptionalTypedId(aliases, op.patch.coverBlobId, asAttachmentId) ?? null }
          : {}),
      },
    };
  }
  return { ...op, entityId: resolveTypedId(aliases, op.entityId, asObjectId) };
}

export function rewriteOtherRootOp(
  op: Exclude<SyncMutationOp, DocOrOutlineOp | WorkItemOp | CollabOrTagOp>,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
    return op.action === "upsert"
      ? {
          ...op,
          entityId: resolveTypedId(aliases, op.entityId, asEntityPropertySchemaId),
          ...(op.scopeId !== undefined ? { scopeId: resolveOptionalString(aliases, op.scopeId) ?? null } : {}),
        }
      : { ...op, entityId: resolveTypedId(aliases, op.entityId, asEntityPropertySchemaId) };
  }
  if (isCustomObjectUpsertOp(op) || isCustomObjectPatchOp(op) || isCustomObjectLifecycleOp(op)) {
    return rewriteCustomObjectOp(op, aliases);
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Space) {
    if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
      const nextParentId = "parentId" in op.payload
        ? resolveOptionalTypedId(aliases, op.payload.parentId, asSpaceId)
        : undefined;
      const nextGuidanceDocId = "guidanceDocId" in op.payload
        ? resolveOptionalTypedId(aliases, op.payload.guidanceDocId, asDocumentId)
        : undefined;
      return {
        ...op,
        entityId: resolveTypedId(aliases, op.entityId, asSpaceId),
        payload: {
          ...op.payload,
          ...(nextParentId !== undefined ? { parentId: nextParentId ?? null } : {}),
          ...(nextGuidanceDocId !== undefined ? { guidanceDocId: nextGuidanceDocId ?? null } : {}),
        },
      };
    }
    return { ...op, entityId: resolveTypedId(aliases, op.entityId, asSpaceId) };
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentTemplate) {
    return { ...op, entityId: resolveTypedId(aliases, op.entityId, asTemplateId) };
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.SavedView) {
    return op.op === SYNC_OP_NAMES.byKey.ObjectUpsert
      ? rewriteSavedViewUpsertOp(op, aliases)
      : { ...op, entityId: resolveTypedId(aliases, op.entityId, asSavedViewId) };
  }
  return op;
}
