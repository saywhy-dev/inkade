import { CORE_ENTITY_TYPES } from "../domain-constants-pure.ts";
import type { SyncMutationOp } from "../types/sync.ts";
import { resolveSyncOpMetadata, SYNC_OP_NAMES } from "./op-metadata.ts";

function getOpPrimaryEntityId(op: SyncMutationOp): string {
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
}

function deriveUpsertPartitionKey(op: Extract<SyncMutationOp, { op: "object.upsert" }>): string {
  switch (op.entityType) {
    case CORE_ENTITY_TYPES.byKey.Document:
      return op.payload.dailyDate ? `daily:${op.payload.dailyDate}` : `doc:${op.entityId}`;
    case CORE_ENTITY_TYPES.byKey.ProjectMilestone:
      return `prj:${op.payload.projectId}`;
    case CORE_ENTITY_TYPES.byKey.DocumentAsset:
      return `doc:${op.payload.documentId}`;
    default:
      return `${op.entityType}:${op.entityId}`;
  }
}

function deriveLifecyclePartitionKey(
  op: Extract<SyncMutationOp, { op: "object.lifecycle" }>,
): string {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone) {
    return op.transitionParams?.projectId ? `prj:${op.transitionParams.projectId}` : `mls:${op.entityId}`;
  }
  if (op.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset) {
    return op.transitionParams?.documentId ? `doc:${op.transitionParams.documentId}` : `ast:${op.entityId}`;
  }
  return `${op.entityType}:${op.entityId}`;
}

function deriveRelationPartitionKey(
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
): string {
  if (op.relation === CORE_ENTITY_TYPES.byKey.EntityTag) {
    return `${op.targetType}:${op.targetId}:tag:${op.tagKey}`;
  }
  if (op.relation === CORE_ENTITY_TYPES.byKey.ObjectBlob) {
    return `${op.targetType}:${op.targetId}:att:${op.blobId}`;
  }
  return `${op.relation}:${op.entityId}`;
}

/**
 * Derives the aggregate-root partition key for a sync mutation so related mutations
 * serialize per aggregate without blocking unrelated entities or partitions.
 */
export function derivePartitionKey(op: SyncMutationOp): string {
  const metadata = resolveSyncOpMetadata(op);
  if (metadata.staticPartitionKey !== undefined) return metadata.staticPartitionKey;

  const prefix = metadata.entityIdPartitionPrefix;
  if (prefix !== undefined) return `${prefix}:${getOpPrimaryEntityId(op)}`;

  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      return deriveUpsertPartitionKey(op);
    case SYNC_OP_NAMES.byKey.ObjectLifecycle:
      return deriveLifecyclePartitionKey(op);
    case SYNC_OP_NAMES.byKey.RelationMutate:
      return deriveRelationPartitionKey(op);
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return `daily:${op.date}`;
    default:
      return `${metadata.entityType}:${getOpPrimaryEntityId(op)}`;
  }
}
