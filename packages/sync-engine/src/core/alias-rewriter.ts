import type { SyncEntityType, SyncMutationOp } from "@inkade/core";
import { rewriteDocOrOutlineOp, type DocOrOutlineOp } from "./alias-rewriter-helpers.ts";
import {
  rewriteCollabOrTagOp,
  rewriteOtherRootOp,
  rewriteWorkItemOp,
  type CollabOrTagOp,
  type WorkItemOp,
} from "./alias-rewriter-ops.ts";

export { buildAliasMap, resolveEntityRefAlias } from "./alias-rewriter-helpers.ts";

const DOC_OR_OUTLINE_KINDS = new Set<SyncMutationOp["kind"]>([
  "document.create",
  "document.update_content",
  "document.patch_meta",
  "document.trash",
  "document.restore",
  "outline.batch",
  "daily.append",
  "pdf_annotation.upsert",
  "pdf_annotation.delete",
]);

const WORK_ITEM_KINDS = new Set<SyncMutationOp["kind"]>([
  "task.create",
  "task.update",
  "task.delete",
  "project.create",
  "project.update",
  "project.delete",
  "project_milestone.upsert",
  "project_milestone.delete",
  "workflow_state.upsert",
  "workflow_state.delete",
]);

const COLLAB_OR_TAG_KINDS = new Set<SyncMutationOp["kind"]>([
  "entity_comment.create",
  "entity_comment.update",
  "entity_comment.delete",
  "entity_link.create",
  "entity_link.update",
  "entity_link.delete",
  "tag.attach",
  "tag.detach",
  "attachment.bind_entity",
  "attachment.unbind_entity",
]);

/**
 * Rewrites entity IDs inside any `SyncMutationOp` using a `clientEntityId -> canonicalEntityId` map.
 */
export function rewriteOpWithAliases(
  op: SyncMutationOp,
  aliases: ReadonlyMap<string, string>,
): SyncMutationOp {
  if (aliases.size === 0) return op;
  if (DOC_OR_OUTLINE_KINDS.has(op.kind)) {
    return rewriteDocOrOutlineOp(op as DocOrOutlineOp, aliases);
  }
  if (WORK_ITEM_KINDS.has(op.kind)) {
    return rewriteWorkItemOp(op as WorkItemOp, aliases);
  }
  if (COLLAB_OR_TAG_KINDS.has(op.kind)) {
    return rewriteCollabOrTagOp(op as CollabOrTagOp, aliases);
  }
  return rewriteOtherRootOp(
    op as Exclude<SyncMutationOp, DocOrOutlineOp | WorkItemOp | CollabOrTagOp>,
    aliases,
  );
}

const OP_TO_ENTITY_TYPE: { readonly [K in SyncMutationOp["kind"]]: SyncEntityType } = {
  "document.create": "document",
  "document.update_content": "document",
  "document.patch_meta": "document",
  "document.trash": "document",
  "document.restore": "document",
  "outline.batch": "document",
  "daily.append": "document",
  "task.create": "task",
  "task.update": "task",
  "task.delete": "task",
  "project.create": "project",
  "project.update": "project",
  "project.delete": "project",
  "project_milestone.upsert": "project_milestone",
  "project_milestone.delete": "project_milestone",
  "workflow_state.upsert": "workflow_state",
  "workflow_state.delete": "workflow_state",
  "entity_comment.create": "entity_comment",
  "entity_comment.update": "entity_comment",
  "entity_comment.delete": "entity_comment",
  "entity_link.create": "entity_link",
  "entity_link.update": "entity_link",
  "entity_link.delete": "entity_link",
  "tag.attach": "entity_tag",
  "tag.detach": "entity_tag",
  "attachment.bind_entity": "entity_attachment",
  "attachment.unbind_entity": "entity_attachment",
  "entity_property_schema.upsert": "entity_property_schema",
  "entity_property_schema.delete": "entity_property_schema",
  "space.upsert": "space",
  "space.archive": "space",
  "space.delete": "space",
  "document_template.upsert": "document_template",
  "document_template.delete": "document_template",
  "saved_view.upsert": "saved_view",
  "saved_view.delete": "saved_view",
  "preferences.patch": "user_preferences",
  "pdf_annotation.upsert": "document_asset",
  "pdf_annotation.delete": "document_asset",
  "tag.upsert_meta": "workspace_tag",
};

/**
 * Maps a `SyncMutationOp` variant to its canonical `SyncEntityType`.
 */
export function inferSyncEntityTypeFromOp(op: SyncMutationOp): SyncEntityType {
  return OP_TO_ENTITY_TYPE[op.kind];
}
