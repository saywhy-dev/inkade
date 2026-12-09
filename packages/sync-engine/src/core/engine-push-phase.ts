import {
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MIN_PROTOCOL_VERSION,
  type SyncPushResponse,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import {
  buildSearchDocInputFromRecord,
  createInitialMeta,
  extractErrorMessage,
  isPayloadTooLargeError,
  isSessionExpiredError,
  isTokenRevokedError,
  isValidationBadRequestError,
  measureJsonUtf8Bytes,
  SINGLE_MUTATION_413_DLQ_MIN_BYTES,
} from "./engine-helpers.ts";
import {
  markBatchInFlight,
  prepareWireEnvelopes,
  reassignRedirectedBlobs,
  revertInFlightBatch,
} from "./engine-push-wire.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { packPushBatch } from "./partitioner.ts";
import { settlePushResult } from "./rebase.ts";

async function deadLetterBatchAsRejected(
  ctx: EngineRuntimeContext,
  frozenBatch: readonly OutboxMutationRecord[],
  errorCode: string,
  errorMessage: string,
  diagnosticMessage: string,
): Promise<void> {
  const nowIso = ctx.nowIso();
  for (const mutation of frozenBatch) {
    await ctx.serializeOutboxOp(() =>
      settlePushResult({
        replicaStore: ctx.replicaStore,
        outboxStore: ctx.outboxStore,
        mutation,
        result: {
          mutationId: mutation.mutationId,
          status: "rejected",
          errorCode,
          errorMessage,
        },
        nowIso,
      }),
    );
  }
  ctx.state.lastError = errorMessage;
  await ctx.recordDiagnostic("error", "push", diagnosticMessage);
  await ctx.refreshState();
}

async function handlePushTransportError(
  ctx: EngineRuntimeContext,
  err: unknown,
  frozenBatch: readonly OutboxMutationRecord[],
  cycleOnlineSignal: AbortSignal,
  preparedPayloadBytes: number,
): Promise<"continue_loop" | "rethrow"> {
  if (isTokenRevokedError(err) || isSessionExpiredError(err)) {
    await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
    return "rethrow";
  }
  if (
    cycleOnlineSignal.aborted ||
    !ctx.state.online ||
    ctx.state.stopController.signal.aborted
  ) {
    await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
    return "rethrow";
  }
  if (isPayloadTooLargeError(err)) {
    const effectiveBatchSize = Math.min(ctx.state.currentPushBatchSize, frozenBatch.length);
    if (effectiveBatchSize > 1) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      ctx.state.currentPushBatchSize = Math.max(1, Math.floor(effectiveBatchSize / 2));
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `HTTP 413 Payload Too Large: reduced push batch size to ${ctx.state.currentPushBatchSize}`,
      );
      return "continue_loop";
    }
    if (preparedPayloadBytes < SINGLE_MUTATION_413_DLQ_MIN_BYTES) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: true, error: err });
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `HTTP 413 on tiny ${preparedPayloadBytes}B single-mutation request (likely edge/proxy limit); retained in outbox for retry`,
      );
      return "rethrow";
    }
    const errorMessage = extractErrorMessage(err);
    await deadLetterBatchAsRejected(
      ctx,
      frozenBatch,
      "PAYLOAD_TOO_LARGE",
      errorMessage,
      `HTTP 413 Payload Too Large at batch size 1; moved ${frozenBatch.length} mutation(s) to dead-letter queue: ${errorMessage}`,
    );
    return "continue_loop";
  }
  if (isValidationBadRequestError(err)) {
    const effectiveBatchSize = Math.min(ctx.state.currentPushBatchSize, frozenBatch.length);
    if (effectiveBatchSize > 1) {
      await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: false });
      ctx.state.currentPushBatchSize = Math.max(1, Math.floor(effectiveBatchSize / 2));
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `HTTP 400 Validation Error: reduced push batch size to ${ctx.state.currentPushBatchSize} to isolate offending mutation`,
      );
      return "continue_loop";
    }
    const errorMessage = extractErrorMessage(err);
    await deadLetterBatchAsRejected(
      ctx,
      frozenBatch,
      "VALIDATION_ERROR",
      errorMessage,
      `HTTP 400 Validation Error at batch size 1; moved ${frozenBatch.length} mutation(s) to dead-letter queue: ${errorMessage}`,
    );
    return "continue_loop";
  }

  await revertInFlightBatch(ctx, frozenBatch, { incrementRetry: true, error: err });
  await ctx.recordDiagnostic(
    "warn",
    "push",
    `Push failed (retry backoff applied): ${extractErrorMessage(err)}`,
  );
  return "rethrow";
}

async function settlePushBatchResults(
  ctx: EngineRuntimeContext,
  frozenBatch: readonly OutboxMutationRecord[],
  pushRes: SyncPushResponse,
): Promise<void> {
  const resultById = new Map(pushRes.results.map((r) => [r.mutationId, r]));
  const unsettled: OutboxMutationRecord[] = [];
  const cascadeBlockedInBatch = new Set<string>();
  const nowIso = ctx.nowIso();

  for (const mutation of frozenBatch) {
    const res = resultById.get(mutation.mutationId);
    if (!res) {
      unsettled.push(mutation);
      continue;
    }
    if (cascadeBlockedInBatch.has(mutation.mutationId) && res.status === "rejected") {
      await ctx.serializeOutboxOp(async () => {
        await ctx.outboxStore.updateMutation(mutation.mutationId, (prev) => ({
          ...prev,
          status: "blocked_by_dependency",
          lastErrorCode: "DEPENDENCY_DEAD_LETTERED",
          lastErrorMessage: "Blocked by dead-lettered upstream dependency",
          updatedAt: nowIso,
        }));
      });
      continue;
    }

    const outcome = await ctx.serializeOutboxOp(() =>
      settlePushResult({
        replicaStore: ctx.replicaStore,
        outboxStore: ctx.outboxStore,
        mutation,
        result: res,
        nowIso,
      }),
    );
    for (const blockedId of outcome.blockedMutationIds ?? []) {
      cascadeBlockedInBatch.add(blockedId);
    }

    if (outcome.redirectAlias && outcome.redirectAlias.entityType === "document") {
      await reassignRedirectedBlobs(
        ctx,
        outcome.redirectAlias.oldId,
        outcome.redirectAlias.canonicalId,
      );
    }

    if (ctx.searchIndex) {
      if (outcome.searchDeleteDocId) {
        await ctx.searchIndex.removeDocuments([outcome.searchDeleteDocId]);
      }
      if (outcome.searchUpsertDoc) {
        const searchInput = buildSearchDocInputFromRecord(outcome.searchUpsertDoc);
        if (searchInput) {
          await ctx.searchIndex.upsertDocuments([searchInput]);
        }
      }
    }

    if (outcome.status === "conflict") {
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `Conflict detected on ${mutation.op.kind} (${mutation.op.entityId})`,
      );
    } else if (outcome.status === "rejected") {
      await ctx.recordDiagnostic(
        "error",
        "push",
        `Mutation ${mutation.mutationId} rejected -> dead letter (${res.errorCode ?? "UNKNOWN"})`,
        {
          errorCode: res.errorCode,
          blockedMutationIds: outcome.blockedMutationIds ?? [],
        },
      );
    } else if (outcome.status === "merged") {
      await ctx.recordDiagnostic(
        "info",
        "rebase",
        `Auto-merged ${mutation.op.entityId} to v${res.newVersion ?? "?"}`,
      );
    }

    if (outcome.editorRebase && ctx.editorRebaseBridge) {
      try {
        await ctx.editorRebaseBridge.applyNonDestructiveRebase(outcome.editorRebase);
      } catch (bridgeErr) {
        await ctx.recordDiagnostic(
          "warn",
          "rebase",
          `Active editor rebase bridge rejected/failed: ${extractErrorMessage(bridgeErr)}`,
        );
      }
    }
  }

  if (unsettled.length > 0) {
    await revertInFlightBatch(ctx, unsettled, { incrementRetry: true });
  }
}

export async function runPushPhase(ctx: EngineRuntimeContext): Promise<void> {
  const uploadedBlobShas = new Set<string>();
  while (ctx.canHitNetwork() && !ctx.state.stopController.signal.aborted) {
    const allMutations = await ctx.outboxStore.listMutations();
    const batch = packPushBatch(allMutations, {
      now: ctx.now(),
      maxItems: ctx.state.currentPushBatchSize,
    });
    if (batch.length === 0) {
      break;
    }

    const frozenBatch = await markBatchInFlight(ctx, batch);
    const cycleOnlineSignal = ctx.state.onlineController.signal;
    let pushRes: SyncPushResponse;
    let preparedPayloadBytes = 0;
    try {
      const envelopes = await prepareWireEnvelopes(ctx, frozenBatch, uploadedBlobShas);
      const pushReq = {
        clientId: ctx.clientId,
        protocolVersion: SYNC_MIN_PROTOCOL_VERSION,
        mutations: envelopes,
      };
      preparedPayloadBytes = measureJsonUtf8Bytes(pushReq);
      pushRes = await ctx.callWithTimeout((signal) =>
        ctx.transport.push(pushReq, { signal }),
      );
    } catch (err) {
      const disposition = await handlePushTransportError(
        ctx,
        err,
        frozenBatch,
        cycleOnlineSignal,
        preparedPayloadBytes,
      );
      if (disposition === "continue_loop") {
        continue;
      }
      throw err;
    }

    await settlePushBatchResults(ctx, frozenBatch, pushRes);

    const meta = (await ctx.replicaStore.getMeta()) ?? createInitialMeta();
    const epochRotatedDuringPush =
      meta.syncEpoch !== null && pushRes.syncEpoch !== meta.syncEpoch;
    if (epochRotatedDuringPush) {
      await ctx.recordDiagnostic(
        "warn",
        "push",
        `Server syncEpoch changed during push (${meta.syncEpoch} -> ${pushRes.syncEpoch}); preserving local epoch so pull phase triggers rebootstrap`,
      );
    }
    await ctx.replicaStore.putMeta({
      ...meta,
      syncEpoch: epochRotatedDuringPush ? meta.syncEpoch : pushRes.syncEpoch,
      lastPushAt: ctx.now(),
    });
    await ctx.refreshState();
  }

  if (ctx.state.currentPushBatchSize < SYNC_MAX_PUSH_BATCH_SIZE) {
    ctx.state.currentPushBatchSize = Math.min(
      SYNC_MAX_PUSH_BATCH_SIZE,
      ctx.state.currentPushBatchSize * 2,
    );
  }
}
