import type { SyncMutationOp } from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  resolveSyncOpMetadata,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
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
    case CORE_ENTITY_TYPES.byKey.Document:
      addSpaceDeps(deps, op.payload.spaceId, candidates, true);
      return;
    case CORE_ENTITY_TYPES.byKey.Space:
      if ("parentId" in op.payload && op.payload.parentId && op.payload.parentId !== op.entityId) {
        addSpaceDeps(deps, op.payload.parentId, candidates, false);
      }
      if ("guidanceDocId" in op.payload && op.payload.guidanceDocId) {
        addDocumentCreateDeps(deps, op.payload.guidanceDocId, candidates);
      }
      return;
    case CORE_ENTITY_TYPES.byKey.SavedView:
      if (op.entityType === CORE_ENTITY_TYPES.byKey.SavedView) {
        addSavedViewFilterDeps(deps, op, candidates);
      }
      return;
    case CORE_ENTITY_TYPES.byKey.DocumentAsset:
      addDocumentCreateDeps(deps, op.payload.documentId, candidates);
      if (op.payload.noteNodeId) addOutlineNodeCreateDeps(deps, op.payload.noteNodeId, candidates);
      return;
    case CORE_ENTITY_TYPES.byKey.DocumentTemplate:
    case CORE_ENTITY_TYPES.byKey.WorkspaceTag:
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
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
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
    case CORE_ENTITY_TYPES.byKey.Document:
    case CORE_ENTITY_TYPES.byKey.Space:
    case CORE_ENTITY_TYPES.byKey.SavedView:
    case CORE_ENTITY_TYPES.byKey.DocumentTemplate:
      addObjectUpsertDeps(deps, candidates, op.entityType, op.entityId);
      return;
    case CORE_ENTITY_TYPES.byKey.DocumentAsset:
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
    case SYNC_OP_NAMES.byKey.ProsePatch:
      addDocumentCreateDeps(deps, op.documentId, candidates);
      return;
    case SYNC_OP_NAMES.byKey.OutlineBatch:
      addOutlineDeps(deps, op, candidates);
      return;
    case SYNC_OP_NAMES.byKey.DailyAppend:
      if (op.input.parentNodeId) addOutlineNodeCreateDeps(deps, op.input.parentNodeId, candidates);
      if (op.input.embeddedEntity) {
        addTargetRefDeps(deps, op.input.embeddedEntity.entityType, op.input.embeddedEntity.entityId, candidates);
      }
      return;
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      deriveObjectUpsertOtherDeps(op, deps, candidates);
      return;
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      deriveObjectPatchOtherDeps(op, deps, candidates);
      return;
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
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
