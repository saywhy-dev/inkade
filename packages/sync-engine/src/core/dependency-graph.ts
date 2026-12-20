import {
  resolveSyncOpMetadata,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import {
  isCustomObjectLifecycleOp,
  isCustomObjectPatchOp,
  isCustomObjectUpsertOp,
} from "./engine-helpers.ts";
import {
  addCollabAndSchemaDeps,
  addDocumentCreateDeps,
  addObjectUpsertDeps,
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

function addSavedViewFilterDeps(
  deps: Set<string>,
  op: Extract<SyncMutationOp, { op: "object.upsert" }> & { readonly entityType: "saved_view" },
  candidates: readonly OutboxMutationRecord[],
): void {
  const f = op.payload.filter;
  if (f?.spaceId) addSpaceDeps(deps, f.spaceId, candidates, false);
  if (f?.projectId) addObjectUpsertDeps(deps, candidates, "project", f.projectId);
  if (f?.taskFilter?.spaceId) addSpaceDeps(deps, f.taskFilter.spaceId, candidates, false);
  if (f?.taskFilter?.projectId) addObjectUpsertDeps(deps, candidates, "project", f.taskFilter.projectId);
  if (f?.taskFilter?.statusId) {
    addObjectUpsertDeps(deps, candidates, "workflow_state", f.taskFilter.statusId);
  }
}

function deriveObjectUpsertOtherDeps(
  op: Extract<SyncMutationOp, { op: "object.upsert" }>,
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (isCustomObjectUpsertOp(op)) {
    addObjectUpsertDeps(deps, candidates, "object_type", op.entityType);
    if (op.payload.spaceId) addSpaceDeps(deps, op.payload.spaceId, candidates, true);
    if (op.payload.parentId) {
      addObjectUpsertDeps(deps, candidates, op.entityType, op.payload.parentId);
    }
    return;
  }
  switch (op.entityType) {
    case "document":
      addSpaceDeps(deps, op.payload.spaceId, candidates, true);
      return;
    case "space":
      if ("parentId" in op.payload && op.payload.parentId && op.payload.parentId !== op.entityId) {
        addSpaceDeps(deps, op.payload.parentId, candidates, false);
      }
      if ("guidanceDocId" in op.payload && op.payload.guidanceDocId) {
        addDocumentCreateDeps(deps, op.payload.guidanceDocId, candidates);
      }
      return;
    case "saved_view":
      if (op.entityType === "saved_view") {
        addSavedViewFilterDeps(deps, op, candidates);
      }
      return;
    case "document_asset":
      addDocumentCreateDeps(deps, op.payload.documentId, candidates);
      if (op.payload.noteNodeId) addOutlineNodeCreateDeps(deps, op.payload.noteNodeId, candidates);
      return;
    case "document_template":
    case "workspace_tag":
    default:
      return;
  }
}

function deriveObjectPatchOtherDeps(
  op: Extract<SyncMutationOp, { op: "object.patch" }>,
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (isCustomObjectPatchOp(op)) {
    addObjectUpsertDeps(deps, candidates, "object_type", op.entityType);
    addObjectUpsertDeps(deps, candidates, op.entityType, op.entityId);
    if (op.patch.spaceId) addSpaceDeps(deps, op.patch.spaceId, candidates, true);
    if (op.patch.parentId) {
      addObjectUpsertDeps(deps, candidates, op.entityType, op.patch.parentId);
    }
    return;
  }
  if (op.entityType === "document") {
    addDocumentCreateDeps(deps, op.entityId, candidates);
    if (op.patch.spaceId !== undefined) addSpaceDeps(deps, op.patch.spaceId, candidates, true);
  }
}

function deriveObjectLifecycleOtherDeps(
  op: Extract<SyncMutationOp, { op: "object.lifecycle" }>,
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (isCustomObjectLifecycleOp(op)) {
    addObjectUpsertDeps(deps, candidates, op.entityType, op.entityId);
    return;
  }
  switch (op.entityType) {
    case "document":
    case "space":
    case "saved_view":
    case "document_template":
      addObjectUpsertDeps(deps, candidates, op.entityType, op.entityId);
      return;
    case "document_asset":
      if (op.transitionParams?.documentId) {
        addDocumentCreateDeps(deps, op.transitionParams.documentId, candidates);
      }
      addObjectUpsertDeps(deps, candidates, "document_asset", op.entityId);
      return;
    default:
      return;
  }
}

function deriveRemainingOpDeps(
  op: Exclude<SyncMutationOp, WorkItemDepOp | CollabAndSchemaDepOp>,
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
): void {
  switch (op.op) {
    case "prose.patch":
      addDocumentCreateDeps(deps, op.documentId, candidates);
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
    case "object.upsert":
      deriveObjectUpsertOtherDeps(op, deps, candidates);
      return;
    case "object.patch":
      deriveObjectPatchOtherDeps(op, deps, candidates);
      return;
    case "object.lifecycle":
      deriveObjectLifecycleOtherDeps(op, deps, candidates);
      return;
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

  const dependencyGroup = resolveSyncOpMetadata(op).dependencyGroup;
  if (dependencyGroup === "work_item") {
    addWorkItemDeps(deps, op as WorkItemDepOp, candidates);
  } else if (dependencyGroup === "collab_schema") {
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
