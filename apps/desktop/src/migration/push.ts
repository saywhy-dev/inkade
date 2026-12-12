import {
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_ENTITY_TYPES,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  type SyncEntityType,
  type SyncMutationEnvelope,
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
const SYNC_ENTITY_TYPE_SET: ReadonlySet<string> = new Set<string>(SYNC_ENTITY_TYPES);

const OP_KIND_ENTITY_TYPE: Readonly<Record<string, SyncEntityType>> = {
  document: "document",
  task: "task",
  project: "project",
  project_milestone: "project_milestone",
  workflow_state: "workflow_state",
  space: "space",
  entity_tag: "entity_tag",
  tag: "workspace_tag",
  entity_comment: "entity_comment",
  entity_link: "entity_link",
  entity_attachment: "entity_attachment",
  entity_property_schema: "entity_property_schema",
  document_template: "document_template",
  saved_view: "saved_view",
  user_preferences: "user_preferences",
  attachment: "attachment_meta",
  document_asset: "document_asset",
  document_artifact: "document_artifact",
  task_reminder: "task_reminder",
  focus_session: "focus_session",
  outline: "outline_node",
  daily: "outline_node",
};

function resolveWrittenEntityType(
  tierName: string,
  envelope: SyncMutationEnvelope,
): SyncEntityType | null {
  const fromOp = OP_KIND_ENTITY_TYPE[envelope.op.kind.split(".")[0] ?? ""];
  if (fromOp) return fromOp;
  return SYNC_ENTITY_TYPE_SET.has(tierName) ? (tierName as SyncEntityType) : null;
}

function estimateEnvelopeBytes(envelope: SyncMutationEnvelope): number {
  return TEXT_ENCODER.encode(JSON.stringify(envelope)).byteLength;
}

function captureAssignedTaskFields(
  envelope: SyncMutationEnvelope,
  result: SyncPushMutationResult,
  state: MutableMigrationState,
): void {
  if (envelope.op.kind !== "task.create" || !result.assignedFields) return;
  const seqRaw = result.assignedFields["sequenceNumber"];
  const keyRaw = result.assignedFields["taskKey"];
  const sequenceNumber = typeof seqRaw === "number" ? seqRaw : null;
  const taskKey = typeof keyRaw === "string" ? keyRaw : null;
  if (sequenceNumber !== null || taskKey !== null) {
    state.assignedTaskFields.set(result.canonicalEntityId ?? envelope.op.entityId, {
      sequenceNumber,
      taskKey,
    });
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

    const resultById = new Map<string, SyncPushMutationResult>();
    for (const res of response.results) {
      resultById.set(res.mutationId, res);
    }

    for (const sentEnv of batch) {
      const res = resultById.get(sentEnv.mutationId);
      if (!res) {
        throw new LocalToRemoteMigrationError(
          "SYNC_MUTATION_REJECTED",
          `Migration mutation ${sentEnv.mutationId} (${sentEnv.op.kind}) is missing from the sync push response, so it cannot be confirmed`,
          createSnapshotCheckpoint(state),
        );
      }
      if (res.status === "rejected" || res.status === "conflict") {
        throw new LocalToRemoteMigrationError(
          "SYNC_MUTATION_REJECTED",
          `Migration mutation ${sentEnv.mutationId} (${sentEnv.op.kind}) failed with status "${res.status}": ${
            res.errorMessage ?? res.errorCode ?? "unknown sync error"
          }`,
          createSnapshotCheckpoint(state),
        );
      }
      captureAssignedTaskFields(sentEnv, res, state);
      const writtenEntityType = resolveWrittenEntityType(tierName, sentEnv);
      if (writtenEntityType) {
        recordWrittenEntityId(
          state.writtenEntityIdsByType,
          writtenEntityType,
          res.canonicalEntityId ?? sentEnv.op.entityId,
        );
      }
      onAfterEnvelopeApplied?.(sentEnv, res);
      state.completedMutationIds.add(sentEnv.mutationId);
      appliedCount += 1;
    }
  }

  return appliedCount;
}
