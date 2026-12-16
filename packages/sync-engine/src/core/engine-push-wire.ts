import {
  asDocumentId,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OVERSIZE_ENTITY_BYTES,
  type SyncMutationEnvelope,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import {
  computePushBackoffMs,
  extractErrorCode,
  extractErrorMessage,
  isSessionExpiredError,
  isTokenRevokedError,
} from "./engine-helpers.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { toSyncMutationEnvelope, utf8ByteLength } from "./partitioner.ts";
import { utf8Encode } from "./utf8.ts";

async function uploadContentChunks(
  ctx: EngineRuntimeContext,
  sha256: string,
  rawBytes: Uint8Array,
): Promise<void> {
  const totalChunks = Math.max(1, Math.ceil(rawBytes.byteLength / SYNC_BLOB_CHUNK_MAX_BYTES));
  for (let index = 0; index < totalChunks; index += 1) {
    const start = index * SYNC_BLOB_CHUNK_MAX_BYTES;
    const end = Math.min(rawBytes.byteLength, start + SYNC_BLOB_CHUNK_MAX_BYTES);
    const chunk = rawBytes.subarray(start, end);
    await ctx.callWithTimeout((signal) =>
      ctx.transport.uploadBlobChunk(sha256, index, totalChunks, chunk, { signal }),
    );
  }
}

export async function prepareWireEnvelopes(
  ctx: EngineRuntimeContext,
  batch: readonly OutboxMutationRecord[],
  uploadedBlobShas?: Set<string>,
): Promise<SyncMutationEnvelope[]> {
  const envelopes: SyncMutationEnvelope[] = [];
  for (const record of batch) {
    const op = record.op;
    if (op.op === "prose.patch" && op.contentMarkdown !== undefined) {
      const rawBytes = utf8Encode(op.contentMarkdown);
      if (rawBytes.byteLength > SYNC_OVERSIZE_ENTITY_BYTES) {
        const sha256 = op.contentSha256 ?? sha256Hex(rawBytes);
        if (!uploadedBlobShas?.has(sha256)) {
          await uploadContentChunks(ctx, sha256, rawBytes);
          uploadedBlobShas?.add(sha256);
        }
        envelopes.push({
          ...toSyncMutationEnvelope(record),
          op: {
            op: "prose.patch",
            documentId: op.documentId,
            baseVersion: op.baseVersion,
            baseContentSha256: op.baseContentSha256,
            contentBlobSha256: sha256,
            contentSha256: sha256,
            referencedAttachmentIds: op.referencedAttachmentIds,
          },
        });
        continue;
      }
    } else if (
      op.op === "object.upsert" &&
      op.entityType === "document" &&
      op.payload.contentMarkdown !== undefined &&
      utf8ByteLength(op.payload.contentMarkdown) > SYNC_OVERSIZE_ENTITY_BYTES
    ) {
      const rawBytes = utf8Encode(op.payload.contentMarkdown);
      const sha256 = sha256Hex(rawBytes);
      if (!uploadedBlobShas?.has(sha256)) {
        await uploadContentChunks(ctx, sha256, rawBytes);
        uploadedBlobShas?.add(sha256);
      }
      const { contentMarkdown: _omitted, ...restPayload } = op.payload;
      envelopes.push({
        ...toSyncMutationEnvelope(record),
        op: {
          ...op,
          payload: {
            ...restPayload,
            contentBlobSha256: sha256,
          },
        },
      });
      continue;
    }
    envelopes.push(toSyncMutationEnvelope(record));
  }
  return envelopes;
}

export async function markBatchInFlight(
  ctx: EngineRuntimeContext,
  batch: readonly OutboxMutationRecord[],
): Promise<OutboxMutationRecord[]> {
  const frozen: OutboxMutationRecord[] = [];
  const nowIso = ctx.nowIso();
  const targetIds = new Set(batch.map((m) => m.mutationId));

  await ctx.serializeOutboxOp(async () => {
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const byId = new Map(all.map((m) => [m.mutationId, m]));
      for (const orig of batch) {
        if (!targetIds.has(orig.mutationId)) continue;
        const m = byId.get(orig.mutationId) ?? orig;
        let sentContentSnapshot = m.sentContentSnapshot ?? null;
        if (m.op.op === "prose.patch") {
          sentContentSnapshot = m.op.contentMarkdown ?? m.sentContentSnapshot ?? "";
        } else if (m.op.op === "object.upsert" && m.op.entityType === "document") {
          sentContentSnapshot = m.op.payload.contentMarkdown ?? m.sentContentSnapshot ?? "";
        }
        const updated: OutboxMutationRecord = {
          ...m,
          status: "in_flight",
          sentContentSnapshot,
          updatedAt: nowIso,
        };
        await tx.putMutation(updated);
        frozen.push(updated);
      }
    });
  });

  await ctx.refreshState();
  return frozen;
}

export async function revertInFlightBatch(
  ctx: EngineRuntimeContext,
  batch: readonly OutboxMutationRecord[],
  options: { readonly incrementRetry: boolean; readonly error?: unknown },
): Promise<void> {
  const nowMs = ctx.now();
  const nowIso = new Date(nowMs).toISOString();
  const errorCode = options.error ? extractErrorCode(options.error) : null;
  const errorMessage = options.error ? extractErrorMessage(options.error) : null;

  await ctx.serializeOutboxOp(async () => {
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const byId = new Map(all.map((m) => [m.mutationId, m]));
      for (const item of batch) {
        const current = byId.get(item.mutationId);
        if (!current || current.status !== "in_flight") continue;
        const nextRetryCount = options.incrementRetry
          ? current.retryCount + 1
          : current.retryCount;
        const nextRetryAt = options.incrementRetry
          ? nowMs + computePushBackoffMs(nextRetryCount)
          : current.nextRetryAt;
        await tx.putMutation({
          ...current,
          status: "pending",
          retryCount: nextRetryCount,
          nextRetryAt,
          ...(errorCode !== null ? { lastErrorCode: errorCode } : {}),
          ...(errorMessage !== null ? { lastErrorMessage: errorMessage } : {}),
          updatedAt: nowIso,
        });
      }
    });
  });
  await ctx.refreshState();
}

export async function reassignRedirectedBlobs(
  ctx: EngineRuntimeContext,
  oldDocId: string,
  canonicalDocId: string,
): Promise<void> {
  const blobs = await ctx.outboxStore.listPendingBlobSummaries();
  for (const blob of blobs) {
    if (blob.documentId === oldDocId) {
      await ctx.outboxStore.updatePendingBlob(blob.attachmentId, {
        documentId: asDocumentId(canonicalDocId),
      });
    }
  }
}

export async function runAttachmentUploadPhase(ctx: EngineRuntimeContext): Promise<void> {
  try {
    await ctx.callWithTimeout((signal) =>
      ctx.attachmentManager.flushPendingBlobs({
        nowMs: ctx.now(),
        signal,
        onUploaded: async (attachmentId, attachment) => {
          await ctx.replicaStore.applyEntriesMonotonic([
            {
              key: `attachment_meta:${attachment.id}`,
              entityType: "attachment_meta",
              entityId: attachment.id,
              spaceId: null,
              scopeRootType: "attachment_meta",
              scopeRootId: attachment.id,
              syncSeq: 0,
              version: null,
              updatedAt: attachment.createdAt,
              data: attachment,
            },
          ]);
          ctx.onAttachmentMetaReady?.(attachment.id);
          await ctx.onAttachmentEvicted?.(attachmentId);
        },
      }),
    );
  } catch (err) {
    if (isTokenRevokedError(err) || isSessionExpiredError(err)) {
      throw err;
    }
    await ctx.recordDiagnostic(
      "warn",
      "blob",
      `Attachment upload failed: ${extractErrorMessage(err)}`,
    );
  }
}
