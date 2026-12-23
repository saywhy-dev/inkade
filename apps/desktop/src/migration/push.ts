import {
  CORE_ENTITY_TYPES,
  resolveSyncOpMetadata,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
  type OpenEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type SyncPushResponse,
} from "@inkade/core";
import {
  buildSyncPushIdempotencyKey,
  packSyncPushBatches,
  validateSyncPushResponseCompatibility,
} from "@inkade/core/pure";
import { recordWrittenEntityId } from "./checkpoint.ts";
import { createSnapshotCheckpoint } from "./state.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
  type MutableMigrationState,
} from "./types.ts";

const SAFE_PUSH_BATCH_BYTES = Math.min(SYNC_MAX_BATCH_BYTES, 440 * 1024);

/**
 * Returns the primary affected entity ID for a sync mutation op: for `daily.append`, `op.nodeId`
 * (the appended outline node) rather than the container daily document (`op.entityId`).
 */
export function extractOpAffectedEntityId(op: SyncMutationOp): string {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return op.documentId;
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return op.nodeId;
    default:
      return op.entityId;
  }
}

export function resolveWrittenEntityType(envelope: SyncMutationEnvelope): OpenEntityType {
  if (
    envelope.op.op === SYNC_OP_NAMES.byKey.OutlineBatch ||
    envelope.op.op === SYNC_OP_NAMES.byKey.DailyAppend
  ) {
    return CORE_ENTITY_TYPES.byKey.OutlineNode;
  }
  return resolveSyncOpMetadata(envelope.op).entityType;
}

function describeSyncOp(op: SyncMutationOp): string {
  return `${op.op}:${resolveSyncOpMetadata(op).entityType}`;
}

export function captureAssignedTaskFields(
  envelope: SyncMutationEnvelope,
  result: SyncPushMutationResult,
  state: MutableMigrationState,
): void {
  if (
    envelope.op.op !== SYNC_OP_NAMES.byKey.ObjectUpsert ||
    envelope.op.entityType !== CORE_ENTITY_TYPES.byKey.Task ||
    !result.assignedFields
  ) {
    return;
  }
  const seqRaw = result.assignedFields["sequenceNumber"];
  const keyRaw = result.assignedFields["taskKey"];
  const sequenceNumber = typeof seqRaw === "number" ? seqRaw : null;
  const taskKey = typeof keyRaw === "string" ? keyRaw : null;
  if (sequenceNumber !== null || taskKey !== null) {
    state.assignedTaskFields.set(
      result.canonicalEntityId ?? extractOpAffectedEntityId(envelope.op),
      { sequenceNumber, taskKey },
    );
  }
}

export async function pushTierEnvelopes(
  tierName: string,
  envelopes: readonly SyncMutationEnvelope[],
  remoteClient: MigrationClientLike,
  state: MutableMigrationState,
  onAfterEnvelopeApplied?: (envelope: SyncMutationEnvelope, result: SyncPushMutationResult) => void,
): Promise<number> {
  const pending = envelopes.filter((env) => !state.completedMutationIds.has(env.mutationId));
  if (pending.length === 0) return 0;

  const packedBatches = packSyncPushBatches({
    clientId: state.clientId,
    envelopes: pending,
    maxBatchSize: SYNC_MAX_PUSH_BATCH_SIZE,
    maxBatchBytes: SAFE_PUSH_BATCH_BYTES,
    validateEnvelopes: false,
  });

  let appliedCount = 0;
  for (const packed of packedBatches) {
    buildSyncPushIdempotencyKey({
      runId: state.clientId,
      entityType: tierName,
      localId: packed.request.mutations[0]?.mutationId ?? String(packed.batchIndex),
      action: "batch",
    });

    let response: SyncPushResponse;
    try {
      response = await remoteClient.sync.push(packed.request);
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed pushing tier "${tierName}": ${error instanceof Error ? error.message : String(error)}`,
        createSnapshotCheckpoint(state),
        error,
      );
    }

    const compat = validateSyncPushResponseCompatibility(response);
    if (!compat.ok) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PROTOCOL_MISMATCH",
        compat.message,
        createSnapshotCheckpoint(state),
      );
    }
    if (compat.workspaceSchemaVersion !== null) {
      state.workspaceSchemaVersion = compat.workspaceSchemaVersion;
    }

    const resultById = new Map<string, SyncPushMutationResult>(
      response.results.map((res) => [res.mutationId, res]),
    );

    for (const sentEnv of packed.request.mutations) {
      const res = resultById.get(sentEnv.mutationId);
      if (!res) {
        throw new LocalToRemoteMigrationError(
          "SYNC_MUTATION_REJECTED",
          `Migration mutation ${sentEnv.mutationId} (${describeSyncOp(sentEnv.op)}) is missing from the sync push response, so it cannot be confirmed`,
          createSnapshotCheckpoint(state),
        );
      }
      if (
        res.status === SYNC_MUTATION_STATUSES.byKey.Rejected ||
        res.status === SYNC_MUTATION_STATUSES.byKey.Conflict
      ) {
        throw new LocalToRemoteMigrationError(
          "SYNC_MUTATION_REJECTED",
          `Migration mutation ${sentEnv.mutationId} (${describeSyncOp(sentEnv.op)}) failed with status "${res.status}": ${
            res.errorMessage ?? res.errorCode ?? "unknown sync error"
          }`,
          createSnapshotCheckpoint(state),
        );
      }
      captureAssignedTaskFields(sentEnv, res, state);
      recordWrittenEntityId(
        state.writtenEntityIdsByType,
        resolveWrittenEntityType(sentEnv),
        res.canonicalEntityId ?? extractOpAffectedEntityId(sentEnv.op),
      );
      onAfterEnvelopeApplied?.(sentEnv, res);
      state.completedMutationIds.add(sentEnv.mutationId);
      appliedCount += 1;
    }
  }

  return appliedCount;
}
