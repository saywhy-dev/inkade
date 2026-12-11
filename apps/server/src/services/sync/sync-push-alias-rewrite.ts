import type { EntityRef, ProjectId, SpaceId, SyncMutationOp, TemplateId } from "@inkade/core";
import type { ClientAliasLookup } from "./sync-push-alias-lookup.ts";

function rewriteEmbeddedEntity(
  ref: EntityRef | null | undefined,
  aliases: ClientAliasLookup,
): EntityRef | null | undefined {
  if (ref === undefined || ref === null) return ref;
  return {
    entityType: ref.entityType,
    entityId: aliases.resolveEntityRefId(ref.entityType, ref.entityId),
  };
}

function rewriteOutlineOperations(
  op: Extract<SyncMutationOp, { kind: "outline.batch" }>,
  aliases: ClientAliasLookup,
): Extract<SyncMutationOp, { kind: "outline.batch" }> {
  return {
    ...op,
    entityId: aliases.doc(op.entityId),
    operations: op.operations.map((subOp) => {
      if (subOp.op === "create") {
        return {
          ...subOp,
          parentNodeId: subOp.parentNodeId ? aliases.outlineNode(subOp.parentNodeId) : null,
          ...(subOp.afterNodeId ? { afterNodeId: aliases.outlineNode(subOp.afterNodeId) } : {}),
          ...(subOp.beforeNodeId ? { beforeNodeId: aliases.outlineNode(subOp.beforeNodeId) } : {}),
          ...(subOp.mirrorOfNodeId
            ? { mirrorOfNodeId: aliases.outlineNode(subOp.mirrorOfNodeId) }
            : {}),
          ...(subOp.embeddedEntity !== undefined
            ? { embeddedEntity: rewriteEmbeddedEntity(subOp.embeddedEntity, aliases) }
            : {}),
        };
      }
      if (subOp.op === "update") {
        return {
          ...subOp,
          nodeId: aliases.outlineNode(subOp.nodeId),
          ...(subOp.mirrorOfNodeId
            ? { mirrorOfNodeId: aliases.outlineNode(subOp.mirrorOfNodeId) }
            : {}),
          ...(subOp.rolledOverToDocId
            ? { rolledOverToDocId: aliases.doc(subOp.rolledOverToDocId) }
            : {}),
          ...(subOp.embeddedEntity !== undefined
            ? { embeddedEntity: rewriteEmbeddedEntity(subOp.embeddedEntity, aliases) }
            : {}),
        };
      }
      if (subOp.op === "move") {
        return {
          ...subOp,
          nodeId: aliases.outlineNode(subOp.nodeId),
          parentNodeId: subOp.parentNodeId ? aliases.outlineNode(subOp.parentNodeId) : null,
          ...(subOp.afterNodeId ? { afterNodeId: aliases.outlineNode(subOp.afterNodeId) } : {}),
          ...(subOp.beforeNodeId ? { beforeNodeId: aliases.outlineNode(subOp.beforeNodeId) } : {}),
        };
      }
      return {
        ...subOp,
        nodeId: aliases.outlineNode(subOp.nodeId),
      };
    }),
  };
}

function rewriteTaskOp(
  op: Extract<SyncMutationOp, { kind: "task.create" | "task.update" | "task.delete" }>,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  if (op.kind === "task.delete") {
    return { ...op, entityId: aliases.task(op.entityId) };
  }
  const fields = op.kind === "task.create" ? op.input : op.patch;
  const rewrittenFields = {
    ...fields,
    ...(fields.spaceId !== undefined ? { spaceId: aliases.space(fields.spaceId) } : {}),
    ...(fields.projectId ? { projectId: aliases.project(fields.projectId) } : {}),
    ...(fields.milestoneId ? { milestoneId: aliases.milestone(fields.milestoneId) } : {}),
    ...(fields.parentTaskId ? { parentTaskId: aliases.task(fields.parentTaskId) } : {}),
    ...(fields.statusId ? { statusId: aliases.workflowState(fields.statusId) } : {}),
  };
  return op.kind === "task.create"
    ? { ...op, entityId: aliases.task(op.entityId), input: rewrittenFields as typeof op.input }
    : { ...op, entityId: aliases.task(op.entityId), patch: rewrittenFields as typeof op.patch };
}

function rewriteProjectOp(
  op: Extract<
    SyncMutationOp,
    | { kind: "project.create" | "project.update" | "project.delete" }
    | { kind: "project_milestone.upsert" | "project_milestone.delete" }
  >,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  if (op.kind === "project.delete") {
    return { ...op, entityId: aliases.project(op.entityId) };
  }
  if (op.kind === "project_milestone.upsert" || op.kind === "project_milestone.delete") {
    return {
      ...op,
      entityId: aliases.milestone(op.entityId),
      projectId: aliases.project(op.projectId),
    };
  }
  const fields = op.kind === "project.create" ? op.input : op.patch;
  const rewrittenFields = {
    ...fields,
    ...(fields.spaceId !== undefined ? { spaceId: aliases.space(fields.spaceId) } : {}),
    ...(fields.descriptionDocId ? { descriptionDocId: aliases.doc(fields.descriptionDocId) } : {}),
    ...(fields.guidanceDocId ? { guidanceDocId: aliases.doc(fields.guidanceDocId) } : {}),
  };
  return op.kind === "project.create"
    ? { ...op, entityId: aliases.project(op.entityId), input: rewrittenFields as typeof op.input }
    : { ...op, entityId: aliases.project(op.entityId), patch: rewrittenFields as typeof op.patch };
}

function rewriteEntityKernelOp(
  op: Extract<
    SyncMutationOp,
    | { kind: "workflow_state.upsert" | "workflow_state.delete" }
    | { kind: "entity_comment.create" | "entity_comment.update" | "entity_comment.delete" }
    | { kind: "entity_link.create" | "entity_link.update" | "entity_link.delete" }
    | { kind: "tag.attach" | "tag.detach" | "attachment.bind_entity" | "attachment.unbind_entity" }
    | { kind: "entity_property_schema.upsert" | "entity_property_schema.delete" }
  >,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  switch (op.kind) {
    case "workflow_state.upsert": {
      const scopeType = "scopeType" in op.input ? op.input.scopeType : undefined;
      const scopeId = "scopeId" in op.input ? op.input.scopeId : undefined;
      const nextScopeId =
        scopeId && scopeType === "space"
          ? aliases.space(scopeId as SpaceId)
          : scopeId && scopeType === "project"
            ? aliases.project(scopeId as ProjectId)
            : scopeId;
      return {
        ...op,
        entityId: aliases.workflowState(op.entityId),
        input: {
          ...op.input,
          ...(nextScopeId !== undefined ? { scopeId: nextScopeId } : {}),
        } as typeof op.input,
      };
    }
    case "workflow_state.delete":
      return {
        ...op,
        entityId: aliases.workflowState(op.entityId),
        fallbackStateId: aliases.workflowState(op.fallbackStateId),
      };
    case "entity_comment.create":
      return {
        ...op,
        entityId: aliases.entityComment(op.entityId),
        targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
        ...(op.spaceId !== undefined ? { spaceId: aliases.space(op.spaceId) } : {}),
        input: {
          ...op.input,
          targetId: aliases.resolveEntityRefId(op.input.targetType, op.input.targetId),
          ...(op.input.parentId ? { parentId: aliases.entityComment(op.input.parentId) } : {}),
          ...(op.input.anchor?.nodeId
            ? { anchor: { ...op.input.anchor, nodeId: aliases.outlineNode(op.input.anchor.nodeId) } }
            : {}),
        },
      };
    case "entity_comment.update":
      return {
        ...op,
        entityId: aliases.entityComment(op.entityId),
        ...(op.patch.anchor?.nodeId
          ? {
              patch: {
                ...op.patch,
                anchor: { ...op.patch.anchor, nodeId: aliases.outlineNode(op.patch.anchor.nodeId) },
              },
            }
          : {}),
      };
    case "entity_comment.delete":
      return { ...op, entityId: aliases.entityComment(op.entityId) };
    case "entity_link.create":
      return {
        ...op,
        entityId: aliases.link(op.entityId),
        input: {
          ...op.input,
          srcId: aliases.resolveEntityRefId(op.input.srcType, op.input.srcId),
          ...(op.input.dstId
            ? { dstId: aliases.resolveEntityRefId(op.input.dstType, op.input.dstId) }
            : {}),
          ...(op.input.anchor?.nodeId
            ? { anchor: { ...op.input.anchor, nodeId: aliases.outlineNode(op.input.anchor.nodeId) } }
            : {}),
        },
      };
    case "entity_link.update":
      return {
        ...op,
        entityId: aliases.link(op.entityId),
        ...(op.patch.anchor?.nodeId
          ? {
              patch: {
                ...op.patch,
                anchor: { ...op.patch.anchor, nodeId: aliases.outlineNode(op.patch.anchor.nodeId) },
              },
            }
          : {}),
      };
    case "entity_link.delete":
      return { ...op, entityId: aliases.link(op.entityId) };
    case "tag.attach":
      return {
        ...op,
        entityId: aliases.entityTag(op.entityId),
        targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
        ...(op.spaceId !== undefined ? { spaceId: aliases.space(op.spaceId) } : {}),
      };
    case "tag.detach":
      return {
        ...op,
        entityId: aliases.entityTag(op.entityId),
        targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
      };
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
      return {
        ...op,
        entityId: aliases.entityAttachment(op.entityId),
        attachmentId: aliases.attachment(op.attachmentId),
        targetId: aliases.resolveEntityRefId(op.targetType, op.targetId),
      };
    case "entity_property_schema.upsert":
      return {
        ...op,
        entityId: aliases.entityPropertySchema(op.entityId),
        ...(op.scopeId
          ? {
              scopeId:
                op.scopeType === "space"
                  ? aliases.space(op.scopeId as SpaceId)
                  : op.scopeType === "project"
                    ? aliases.project(op.scopeId as ProjectId)
                    : op.scopeType === "template"
                      ? aliases.template(op.scopeId as TemplateId)
                      : op.scopeId,
            }
          : {}),
      };
    case "entity_property_schema.delete":
      return { ...op, entityId: aliases.entityPropertySchema(op.entityId) };
  }
}

export function rewriteOpWithAliases(
  op: SyncMutationOp,
  aliases: ClientAliasLookup,
): SyncMutationOp {
  switch (op.kind) {
    case "document.create":
      return { ...op, input: { ...op.input, spaceId: aliases.space(op.input.spaceId) } };
    case "document.update_content":
    case "document.trash":
    case "document.restore":
      return { ...op, entityId: aliases.doc(op.entityId) };
    case "document.patch_meta":
      return {
        ...op,
        entityId: aliases.doc(op.entityId),
        patch: {
          ...op.patch,
          ...(op.patch.spaceId !== undefined ? { spaceId: aliases.space(op.patch.spaceId) } : {}),
        },
      };
    case "outline.batch":
      return rewriteOutlineOperations(op, aliases);
    case "daily.append":
      return {
        ...op,
        nodeId: aliases.outlineNode(op.nodeId),
        input: {
          ...op.input,
          ...(op.input.parentNodeId ? { parentNodeId: aliases.outlineNode(op.input.parentNodeId) } : {}),
          ...(op.input.embeddedEntity !== undefined
            ? { embeddedEntity: rewriteEmbeddedEntity(op.input.embeddedEntity, aliases) }
            : {}),
        },
      };
    case "task.create":
    case "task.update":
    case "task.delete":
      return rewriteTaskOp(op, aliases);
    case "project.create":
    case "project.update":
    case "project.delete":
    case "project_milestone.upsert":
    case "project_milestone.delete":
      return rewriteProjectOp(op, aliases);
    case "workflow_state.upsert":
    case "workflow_state.delete":
    case "entity_comment.create":
    case "entity_comment.update":
    case "entity_comment.delete":
    case "entity_link.create":
    case "entity_link.update":
    case "entity_link.delete":
    case "tag.attach":
    case "tag.detach":
    case "attachment.bind_entity":
    case "attachment.unbind_entity":
    case "entity_property_schema.upsert":
    case "entity_property_schema.delete":
      return rewriteEntityKernelOp(op, aliases);
    case "space.upsert":
      return {
        ...op,
        entityId: aliases.space(op.entityId),
        input: {
          ...op.input,
          ...(op.input.parentId ? { parentId: aliases.space(op.input.parentId) } : {}),
        },
      };
    case "space.archive":
    case "space.delete":
      return { ...op, entityId: aliases.space(op.entityId) };
    case "document_template.upsert":
    case "document_template.delete":
      return { ...op, entityId: aliases.template(op.entityId) };
    case "saved_view.upsert":
    case "saved_view.delete":
      return { ...op, entityId: aliases.savedView(op.entityId) };
    case "preferences.patch":
    case "tag.upsert_meta":
      return op;
    case "pdf_annotation.upsert":
      return {
        ...op,
        entityId: aliases.pdfAnnotation(op.entityId),
        assetId: aliases.asset(op.assetId),
        documentId: aliases.doc(op.documentId),
        ...(op.noteNodeId !== undefined ? { noteNodeId: aliases.outlineNode(op.noteNodeId) } : {}),
      };
    case "pdf_annotation.delete":
      return {
        ...op,
        entityId: aliases.pdfAnnotation(op.entityId),
        assetId: aliases.asset(op.assetId),
        documentId: aliases.doc(op.documentId),
      };
  }
}
