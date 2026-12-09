import {
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core";
import type { SyncMutationEnvelope, SyncPushMutationResult, SyncPushResponse } from "@inkade/core";
import type { MigrationClientLike, MutableMigrationState } from "./types.ts";
import { LocalToRemoteMigrationError } from "./types.ts";
import { createSnapshotCheckpoint } from "./state.ts";

const SAFE_PUSH_BATCH_BYTES = Math.min(SYNC_MAX_BATCH_BYTES, 440 * 1024);
const TEXT_ENCODER = new TextEncoder();

function estimateEnvelopeBytes(envelope: SyncMutationEnvelope): number {
  return TEXT_ENCODER.encode(JSON.stringify(envelope)).byteLength;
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

    const resultById = new Map<string, SyncPushMutationResult>();
    for (const res of response.results) {
      resultById.set(res.mutationId, res);
    }

    for (const sentEnv of batch) {
      const res = resultById.get(sentEnv.mutationId);
      // A missing result means the server never confirmed this mutation (partial batch
      // processing, truncated response, protocol drift). Marking it completed would skip it on
      // resume and report a silent partial migration, so it fails exactly like a rejection.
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
      onAfterEnvelopeApplied?.(sentEnv, res);
      state.completedMutationIds.add(sentEnv.mutationId);
      appliedCount += 1;
    }
  }

  return appliedCount;
}
