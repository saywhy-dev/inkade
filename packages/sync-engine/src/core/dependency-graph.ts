import type { SyncMutationOp } from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import {
  addCollabAndSchemaDeps,
  addDocumentCreateDeps,
  addMatchingKindEntityDeps,
  addOutlineDeps,
  addOutlineNodeCreateDeps,
  addSpaceDeps,
  addTargetRefDeps,
  addWorkItemDeps,
  type CollabAndSchemaDepOp,
  type WorkItemDepOp,
} from "./dependency-graph-helpers.ts";

export interface DeriveDependenciesOptions {
  readonly excludeMutationId?: string | undefined;
  readonly maxClientSeq?: number | undefined;
}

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

const COLLAB_SCHEMA_KINDS = new Set<SyncMutationOp["kind"]>([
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
  "entity_property_schema.upsert",
  "entity_property_schema.delete",
]);

function deriveRemainingOpDeps(
  op: Exclude<SyncMutationOp, WorkItemDepOp | CollabAndSchemaDepOp>,
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
): void {
  switch (op.kind) {
    case "document.create":
      addSpaceDeps(deps, op.input.spaceId, candidates, true);
      return;
    case "document.patch_meta":
      addDocumentCreateDeps(deps, op.entityId, candidates);
      if (op.patch.spaceId !== undefined) addSpaceDeps(deps, op.patch.spaceId, candidates, true);
      return;
    case "document.update_content":
    case "document.trash":
    case "document.restore":
      addDocumentCreateDeps(deps, op.entityId, candidates);
      return;
    case "outline.batch":
      addOutlineDeps(deps, op, candidates);
      return;
    case "daily.append":
      if (op.input.parentNodeId) addOutlineNodeCreateDeps(deps, op.input.parentNodeId, candidates);
      if (op.input.embeddedEntity) {
        addTargetRefDeps(deps, op.input.embeddedEntity.entityType, op.input.embeddedEntity.entityId, candidates);
      }
      return;
    case "space.upsert":
      if ("parentId" in op.input && op.input.parentId && op.input.parentId !== op.entityId) {
        addSpaceDeps(deps, op.input.parentId, candidates, false);
      }
      if ("guidanceDocId" in op.input && op.input.guidanceDocId) {
        addDocumentCreateDeps(deps, op.input.guidanceDocId, candidates);
      }
      return;
    case "space.archive":
    case "space.delete":
      addMatchingKindEntityDeps(deps, candidates, "space.upsert", op.entityId);
      return;
    case "saved_view.upsert": {
      const f = op.input.filter;
      if (f?.spaceId) addSpaceDeps(deps, f.spaceId, candidates, false);
      if (f?.projectId) addMatchingKindEntityDeps(deps, candidates, "project.create", f.projectId);
      if (f?.taskFilter?.spaceId) addSpaceDeps(deps, f.taskFilter.spaceId, candidates, false);
      if (f?.taskFilter?.projectId) addMatchingKindEntityDeps(deps, candidates, "project.create", f.taskFilter.projectId);
      if (f?.taskFilter?.statusId) addMatchingKindEntityDeps(deps, candidates, "workflow_state.upsert", f.taskFilter.statusId);
      return;
    }
    case "saved_view.delete":
      addMatchingKindEntityDeps(deps, candidates, "saved_view.upsert", op.entityId);
      return;
    case "document_template.delete":
      addMatchingKindEntityDeps(deps, candidates, "document_template.upsert", op.entityId);
      return;
    case "pdf_annotation.upsert":
      addDocumentCreateDeps(deps, op.documentId, candidates);
      if (op.noteNodeId) addOutlineNodeCreateDeps(deps, op.noteNodeId, candidates);
      return;
    case "pdf_annotation.delete":
      addDocumentCreateDeps(deps, op.documentId, candidates);
      addMatchingKindEntityDeps(deps, candidates, "pdf_annotation.upsert", op.entityId);
      return;
    case "document_template.upsert":
    case "preferences.patch":
    case "tag.upsert_meta":
      return;
    default: {
      const _exhaustive: never = op;
      return _exhaustive;
    }
  }
}

/**
 * Automatically computes causal `dependsOn` mutation IDs against unsettled outbox records.
 */
export function deriveMutationDependencies(
  op: SyncMutationOp,
  existingMutations: readonly OutboxMutationRecord[],
  excludeOrOptions?: string | DeriveDependenciesOptions,
): readonly string[] {
  const opts: DeriveDependenciesOptions =
    typeof excludeOrOptions === "string"
      ? { excludeMutationId: excludeOrOptions }
      : (excludeOrOptions ?? {});
  const candidates = existingMutations.filter((m) => {
    if (opts.excludeMutationId !== undefined && m.mutationId === opts.excludeMutationId) return false;
    if (opts.maxClientSeq !== undefined && m.clientSeq >= opts.maxClientSeq) return false;
    return true;
  });
  const deps = new Set<string>();

  if (WORK_ITEM_KINDS.has(op.kind)) {
    addWorkItemDeps(deps, op as WorkItemDepOp, candidates);
  } else if (COLLAB_SCHEMA_KINDS.has(op.kind)) {
    addCollabAndSchemaDeps(deps, op as CollabAndSchemaDepOp, candidates);
  } else {
    deriveRemainingOpDeps(
      op as Exclude<SyncMutationOp, WorkItemDepOp | CollabAndSchemaDepOp>,
      deps,
      candidates,
    );
  }

  return [...deps];
}
