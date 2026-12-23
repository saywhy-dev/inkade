import {
  CORE_ENTITY_TYPES,
  ENTITY_TYPE_MANIFEST_HASH,
  resolveSyncOpMetadata,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
  type OpenEntityType,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type SyncPushResponse,
} from "@inkade/core";
import { recordWrittenEntityId } from "./checkpoint.ts";
import { createSnapshotCheckpoint } from "./state.ts";
import {
  LocalToRemoteMigrationError,
  type MigrationClientLike,
  type MutableMigrationState,
} from "./types.ts";

const SAFE_PUSH_BATCH_BYTES = Math.min(SYNC_MAX_BATCH_BYTES, 440 * 1024);
const TEXT_ENCODER = new TextEncoder();

/**
 * Returns the primary affected entity ID for a sync mutation op: for `daily.append`, `op.nodeId`
 * (the appended outline node) rather than the container daily document (`op.entityId`).
 */
function extractOpAffectedEntityId(op: SyncMutationOp): string {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ProsePatch:
      return op.documentId;
    case SYNC_OP_NAMES.byKey.DailyAppend:
      return op.nodeId;
    default:
      return op.entityId;
  }
}

function resolveWrittenEntityType(envelope: SyncMutationEnvelope): OpenEntityType {
  if (envelope.op.op === SYNC_OP_NAMES.byKey.OutlineBatch || envelope.op.op === SYNC_OP_NAMES.byKey.DailyAppend) {
    return CORE_ENTITY_TYPES.byKey.OutlineNode;
  }
  return resolveSyncOpMetadata(envelope.op).entityType;
}

function describeSyncOp(op: SyncMutationOp): string {
  const meta = resolveSyncOpMetadata(op);
  return `${op.op}:${meta.entityType}`;
}

function estimateEnvelopeBytes(envelope: SyncMutationEnvelope): number {
  return TEXT_ENCODER.encode(JSON.stringify(envelope)).byteLength;
}

function captureAssignedTaskFields(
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
  if (pending.length === 0) {
    return 0;
  }

  let appliedCount = 0;
  let index = 0;
  while (index < pending.length) {
    const batch: SyncMutationEnvelope[] = [];
    let batchBytes = 128;

    while (index < pending.length && batch.length < SYNC_MAX_PUSH_BATCH_SIZE) {
      const nextEnv = pending[index];
      if (!nextEnv) break;
      const envBytes = estimateEnvelopeBytes(nextEnv);
      if (batch.length > 0 && batchBytes + envBytes > SAFE_PUSH_BATCH_BYTES) {
        break;
      }
      batch.push(nextEnv);
      batchBytes += envBytes + 2;
      index += 1;
    }

    let response: SyncPushResponse;
    try {
      response = await remoteClient.sync.push({
        clientId: state.clientId,
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        mutations: batch,
      });
    } catch (error) {
      throw new LocalToRemoteMigrationError(
        "MIGRATION_STEP_FAILED",
        `Failed pushing tier "${tierName}": ${error instanceof Error ? error.message : String(error)}`,
        createSnapshotCheckpoint(state),
        error,
      );
    }

    if (response.protocolVersion !== SYNC_MAX_PROTOCOL_VERSION) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PROTOCOL_MISMATCH",
        `Sync push protocolVersion ${String(response.protocolVersion)} !== required V${SYNC_MAX_PROTOCOL_VERSION}.`,
        createSnapshotCheckpoint(state),
      );
    }
    if (response.entityTypeManifestHash !== ENTITY_TYPE_MANIFEST_HASH) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PROTOCOL_MISMATCH",
        `Sync push entityTypeManifestHash mismatch: expected ${ENTITY_TYPE_MANIFEST_HASH}, got ${String(response.entityTypeManifestHash)}.`,
        createSnapshotCheckpoint(state),
      );
    }
    if (response.workspaceSchemaVersion !== undefined) {
      if (
        !Number.isInteger(response.workspaceSchemaVersion) ||
        response.workspaceSchemaVersion < 0
      ) {
        throw new LocalToRemoteMigrationError(
          "SYNC_PROTOCOL_MISMATCH",
          `Sync push returned invalid workspaceSchemaVersion: ${String(response.workspaceSchemaVersion)}.`,
          createSnapshotCheckpoint(state),
        );
      }
      state.workspaceSchemaVersion = response.workspaceSchemaVersion;
    }

    const resultById = new Map<string, SyncPushMutationResult>();
    for (const res of response.results) {
      resultById.set(res.mutationId, res);
    }

    for (const sentEnv of batch) {
      const res = resultById.get(sentEnv.mutationId);
      if (!res) {
        throw new LocalToRemoteMigrationError(
          "SYNC_MUTATION_REJECTED",
          `Migration mutation ${sentEnv.mutationId} (${describeSyncOp(sentEnv.op)}) is missing from the sync push response, so it cannot be confirmed`,
          createSnapshotCheckpoint(state),
        );
      }
      if (res.status === SYNC_MUTATION_STATUSES.byKey.Rejected || res.status === SYNC_MUTATION_STATUSES.byKey.Conflict) {
        throw new LocalToRemoteMigrationError(
          "SYNC_MUTATION_REJECTED",
          `Migration mutation ${sentEnv.mutationId} (${describeSyncOp(sentEnv.op)}) failed with status "${res.status}": ${
            res.errorMessage ?? res.errorCode ?? "unknown sync error"
          }`,
          createSnapshotCheckpoint(state),
        );
      }
      captureAssignedTaskFields(sentEnv, res, state);
      const writtenEntityType = resolveWrittenEntityType(sentEnv);
      recordWrittenEntityId(
        state.writtenEntityIdsByType,
        writtenEntityType,
        res.canonicalEntityId ?? extractOpAffectedEntityId(sentEnv.op),
      );
      onAfterEnvelopeApplied?.(sentEnv, res);
      state.completedMutationIds.add(sentEnv.mutationId);
      appliedCount += 1;
    }
  }

  return appliedCount;
}
