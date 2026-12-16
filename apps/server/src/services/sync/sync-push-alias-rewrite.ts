import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  type OpenEntityType,
  type SyncMutationOp,
} from "@inkade/core";
import type { ClientAliasLookup } from "./sync-push-alias-lookup.ts";

function mapOptional<T>(value: T | null | undefined, map: (item: T) => T): T | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  return map(value);
}

function rewriteEmbeddedRef(
  ref: { readonly entityType: OpenEntityType; readonly entityId: string } | null | undefined,
  aliases: ClientAliasLookup,
): { readonly entityType: OpenEntityType; readonly entityId: string } | null | undefined {
  if (!ref) return ref;
  return {
    entityType: ref.entityType,
    entityId: aliases.resolveEntityRefId(ref.entityType, ref.entityId),
  };
}

function rewriteUpsertOp(
  op: Extract<SyncMutationOp, { op: "object.upsert" }>,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  switch (op.entityType) {
    case "space":
      return {
        ...op,
        entityId: aliases.space(op.entityId),
        payload: {
          ...op.payload,
          ...(op.payload.parentId !== undefined
            ? { parentId: mapOptional(op.payload.parentId, (id) => aliases.space(id)) }
            : {}),
        },
      };
    case "workflow_state":
      return {
        ...op,
        entityId: aliases.workflowState(op.entityId),
        payload: {
          ...op.payload,
          ...("scopeType" in op.payload &&
          op.payload.scopeType === "space" &&
          typeof op.payload.scopeId === "string"
            ? { scopeId: aliases.space(asSpaceId(op.payload.scopeId)) }
            : "scopeType" in op.payload &&
                op.payload.scopeType === "project" &&
                typeof op.payload.scopeId === "string"
              ? { scopeId: aliases.project(asProjectId(op.payload.scopeId)) }
              : {}),
        },
      };
    case "project":
      return {
        ...op,
        entityId: aliases.project(op.entityId),
        payload: { ...op.payload, spaceId: aliases.space(op.payload.spaceId) },
      };
    case "project_milestone":
      return {
        ...op,
        entityId: aliases.milestone(op.entityId),
        payload: { ...op.payload, projectId: aliases.project(op.payload.projectId) },
      };
    case "document":
      return {
        ...op,
        entityId: aliases.doc(op.entityId),
        payload: {
          ...op.payload,
          spaceId: aliases.space(op.payload.spaceId),
          ...(op.payload.referencedAttachmentIds
            ? {
                referencedAttachmentIds: op.payload.referencedAttachmentIds.map((id) =>
                  aliases.attachment(id),
                ),
              }
            : {}),
        },
      };
    case "task":
      return {
        ...op,
        entityId: aliases.task(op.entityId),
        payload: {
          ...op.payload,
          spaceId: aliases.space(op.payload.spaceId),
          ...(op.payload.projectId !== undefined
            ? { projectId: mapOptional(op.payload.projectId, (id) => aliases.project(id)) }
            : {}),
          ...(op.payload.milestoneId !== undefined
            ? { milestoneId: mapOptional(op.payload.milestoneId, (id) => aliases.milestone(id)) }
            : {}),
          ...(op.payload.statusId !== undefined
            ? { statusId: aliases.workflowState(op.payload.statusId) }
            : {}),
          ...(op.payload.parentTaskId !== undefined
            ? { parentTaskId: mapOptional(op.payload.parentTaskId, (id) => aliases.task(id)) }
            : {}),
        },
      };
    case "document_template":
      return { ...op, entityId: aliases.template(op.entityId) };
    case "saved_view":
      return { ...op, entityId: aliases.savedView(op.entityId) };
    case "document_asset":
      return {
        ...op,
        entityId: aliases.documentAsset(op.entityId),
        payload: {
          ...op.payload,
          annotationId: aliases.pdfAnnotation(op.payload.annotationId),
          documentId: aliases.doc(op.payload.documentId),
          ...(op.payload.noteNodeId !== undefined
            ? {
                noteNodeId: mapOptional(op.payload.noteNodeId, (id) => aliases.outlineNode(id)),
              }
            : {}),
        },
      };
    case "object_type":
    case "workspace_tag":
      return op;
    default:
      return {
        ...op,
        entityId: aliases.parentObject(op.entityType, op.entityId),
        payload: {
          ...op.payload,
          ...(op.payload.spaceId !== undefined
            ? { spaceId: mapOptional(op.payload.spaceId, (id) => aliases.space(id)) }
            : {}),
          ...(op.payload.parentId !== undefined
            ? {
                parentId: mapOptional(op.payload.parentId, (id) =>
                  aliases.parentObject(op.entityType, id),
                ),
              }
            : {}),
          ...(op.payload.coverBlobId !== undefined
            ? { coverBlobId: mapOptional(op.payload.coverBlobId, (id) => aliases.attachment(id)) }
            : {}),
        },
      };
  }
}

function rewritePatchOp(
  op: Extract<SyncMutationOp, { op: "object.patch" }>,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  switch (op.entityType) {
    case "document":
      return {
        ...op,
        entityId: aliases.doc(op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined ? { spaceId: aliases.space(op.patch.spaceId) } : {}),
        },
      };
    case "project":
      return {
        ...op,
        entityId: aliases.project(op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined ? { spaceId: aliases.space(op.patch.spaceId) } : {}),
        },
      };
    case "task":
      return {
        ...op,
        entityId: aliases.task(op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined ? { spaceId: aliases.space(op.patch.spaceId) } : {}),
          ...(op.patch.projectId !== undefined
            ? { projectId: mapOptional(op.patch.projectId, (id) => aliases.project(id)) }
            : {}),
          ...(op.patch.milestoneId !== undefined
            ? { milestoneId: mapOptional(op.patch.milestoneId, (id) => aliases.milestone(id)) }
            : {}),
          ...(op.patch.statusId !== undefined
            ? { statusId: aliases.workflowState(op.patch.statusId) }
            : {}),
          ...(op.patch.parentTaskId !== undefined
            ? { parentTaskId: mapOptional(op.patch.parentTaskId, (id) => aliases.task(id)) }
            : {}),
        },
      };
    case "object_type":
    case "user_preferences":
      return op;
    default:
      return {
        ...op,
        entityId: aliases.parentObject(op.entityType, op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined
            ? { spaceId: mapOptional(op.patch.spaceId, (id) => aliases.space(id)) }
            : {}),
          ...(op.patch.parentId !== undefined
            ? {
                parentId: mapOptional(op.patch.parentId, (id) =>
                  aliases.parentObject(op.entityType, id),
                ),
              }
            : {}),
          ...(op.patch.coverBlobId !== undefined
            ? { coverBlobId: mapOptional(op.patch.coverBlobId, (id) => aliases.attachment(id)) }
            : {}),
        },
      };
  }
}

function rewriteLifecycleOp(
  op: Extract<SyncMutationOp, { op: "object.lifecycle" }>,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  const rewrittenEntityId = aliases.resolveEntityRefId(op.entityType, op.entityId);
  if (!op.transitionParams) {
    return { ...op, entityId: rewrittenEntityId } as SyncMutationOp;
  }
  return {
    ...op,
    entityId: rewrittenEntityId,
    transitionParams: {
      ...op.transitionParams,
      ...(op.transitionParams.fallbackStateId !== undefined
        ? { fallbackStateId: aliases.workflowState(op.transitionParams.fallbackStateId) }
        : {}),
      ...(op.transitionParams.projectId !== undefined
        ? { projectId: aliases.project(op.transitionParams.projectId) }
        : {}),
      ...(op.transitionParams.annotationId !== undefined
        ? { annotationId: aliases.pdfAnnotation(op.transitionParams.annotationId) }
        : {}),
      ...(op.transitionParams.documentId !== undefined
        ? { documentId: aliases.doc(op.transitionParams.documentId) }
        : {}),
    },
  } as SyncMutationOp;
}

function rewriteRelationOp(
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  switch (op.relation) {
    case "entity_tag":
      return {
        ...op,
        entityId: aliases.entityTag(op.entityId),
        targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
        ...(op.action === "attach" && op.spaceId !== undefined
          ? { spaceId: aliases.space(op.spaceId) }
          : {}),
      };
    case "entity_link":
      if (op.action === "create") {
        return {
          ...op,
          entityId: aliases.link(op.entityId),
          input: {
            ...op.input,
            srcId: aliases.resolveEntityRefId(op.input.srcType, op.input.srcId),
            ...(op.input.dstId !== undefined
              ? {
                  dstId: mapOptional(op.input.dstId, (id) =>
                    aliases.resolveEntityRefId(op.input.dstType, id),
                  ),
                }
              : {}),
          },
        };
      }
      return { ...op, entityId: aliases.link(op.entityId) };
    case "entity_comment":
      if (op.action === "create") {
        return {
          ...op,
          entityId: aliases.entityComment(op.entityId),
          targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
          ...(op.spaceId !== undefined ? { spaceId: aliases.space(op.spaceId) } : {}),
          input: {
            ...op.input,
            ...(op.input.parentId !== undefined
              ? { parentId: mapOptional(op.input.parentId, (id) => aliases.entityComment(id)) }
              : {}),
          },
        };
      }
      return { ...op, entityId: aliases.entityComment(op.entityId) };
    case "object_blob":
      return {
        ...op,
        entityId: aliases.objectBlob(op.entityId),
        blobId: aliases.attachment(op.blobId),
        targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
      };
    case "entity_property_schema":
      if (op.action === "upsert") {
        return {
          ...op,
          entityId: aliases.propertySchema(op.entityId),
          ...(op.scopeType === "space" && typeof op.scopeId === "string"
            ? { scopeId: aliases.space(asSpaceId(op.scopeId)) }
            : {}),
        };
      }
      return { ...op, entityId: aliases.propertySchema(op.entityId) };
    case "thread_binding":
      if (op.action === "upsert") {
        return {
          ...op,
          entityId: aliases.threadBinding(op.entityId),
          targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
          ...(op.spaceId !== undefined ? { spaceId: aliases.space(op.spaceId) } : {}),
          input: {
            ...op.input,
            ...("parentBindingId" in op.input && op.input.parentBindingId !== undefined
              ? {
                  parentBindingId: mapOptional(op.input.parentBindingId, (id) =>
                    aliases.threadBinding(id),
                  ),
                }
              : {}),
          },
        };
      }
      return {
        ...op,
        entityId: aliases.threadBinding(op.entityId),
        ...(op.targetType && op.targetId
          ? { targetId: aliases.resolveEntityRefId(op.targetType, op.targetId) }
          : {}),
      };
  }
}

export function rewriteOpWithAliases(
  op: SyncMutationOp,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  switch (op.op) {
    case "object.upsert":
      return rewriteUpsertOp(op, aliases);
    case "object.patch":
      return rewritePatchOp(op, aliases);
    case "object.lifecycle":
      return rewriteLifecycleOp(op, aliases);
    case "relation.mutate":
      return rewriteRelationOp(op, aliases);
    case "prose.patch":
      return {
        ...op,
        documentId: aliases.doc(op.documentId),
        referencedAttachmentIds: op.referencedAttachmentIds.map((id) => aliases.attachment(id)),
      };
    case "outline.batch":
      return {
        ...op,
        entityId: aliases.doc(op.entityId),
        operations: op.operations.map((item) => {
          const rewrittenDoc =
            item.documentId !== undefined ? { documentId: aliases.doc(item.documentId) } : {};
          if (item.op === "create") {
            return {
              ...item,
              ...rewrittenDoc,
              ...(item.id !== undefined ? { id: aliases.outlineNode(item.id) } : {}),
              ...(item.parentNodeId !== undefined
                ? {
                    parentNodeId: mapOptional(item.parentNodeId, (id) => aliases.outlineNode(id)),
                  }
                : {}),
              ...(item.afterNodeId !== undefined
                ? {
                    afterNodeId: mapOptional(item.afterNodeId, (id) => aliases.outlineNode(id)),
                  }
                : {}),
              ...(item.beforeNodeId !== undefined
                ? {
                    beforeNodeId: mapOptional(item.beforeNodeId, (id) => aliases.outlineNode(id)),
                  }
                : {}),
              ...(item.embeddedEntity !== undefined
                ? { embeddedEntity: rewriteEmbeddedRef(item.embeddedEntity, aliases) }
                : {}),
            };
          }
          if (item.op === "update") {
            return {
              ...item,
              ...rewrittenDoc,
              nodeId: aliases.outlineNode(item.nodeId),
              ...(item.rolledOverToDocId !== undefined
                ? {
                    rolledOverToDocId: mapOptional(item.rolledOverToDocId, (id) => aliases.doc(id)),
                  }
                : {}),
              ...(item.embeddedEntity !== undefined
                ? { embeddedEntity: rewriteEmbeddedRef(item.embeddedEntity, aliases) }
                : {}),
            };
          }
          if (item.op === "move") {
            return {
              ...item,
              ...rewrittenDoc,
              nodeId: aliases.outlineNode(item.nodeId),
              parentNodeId: mapOptional(item.parentNodeId, (id) => aliases.outlineNode(id)) ?? null,
              ...(item.afterNodeId !== undefined
                ? {
                    afterNodeId: mapOptional(item.afterNodeId, (id) => aliases.outlineNode(id)),
                  }
                : {}),
              ...(item.beforeNodeId !== undefined
                ? {
                    beforeNodeId: mapOptional(item.beforeNodeId, (id) => aliases.outlineNode(id)),
                  }
                : {}),
            };
          }
          return { ...item, ...rewrittenDoc, nodeId: aliases.outlineNode(item.nodeId) };
        }),
      };
    case "daily.append":
      return {
        ...op,
        entityId: aliases.doc(asDocumentId(op.entityId)),
        nodeId: aliases.outlineNode(op.nodeId),
        input: {
          ...op.input,
          ...(op.input.parentNodeId !== undefined
            ? {
                parentNodeId: mapOptional(op.input.parentNodeId, (id) => aliases.outlineNode(id)),
              }
            : {}),
          ...(op.input.embeddedEntity !== undefined
            ? { embeddedEntity: rewriteEmbeddedRef(op.input.embeddedEntity, aliases) }
            : {}),
        },
      };
  }
}
