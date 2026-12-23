import type { SyncMutationEnvelope } from "@inkade/core";
import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  encodeUtf8,
  isPlainRecord,
  projectSyncOpForWire,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_OP_NAMES,
} from "@inkade/core/pure";
import type { OutboxMutationRecord } from "../types/index.ts";
import {
  computePushBackoffMs,
  extractErrorCode,
  extractErrorMessage,
  isSessionExpiredError,
  isTokenRevokedError,
} from "./engine-helpers.ts";
import type { EngineRuntimeContext } from "./engine-types.ts";
import { toSyncMutationEnvelope } from "./partitioner.ts";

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

/**
 * Projects a frozen push batch onto wire envelopes using core's single pure wire projection.
 * Staged-body deduplication is strictly scoped to this single POST so subsequent POSTs always
 * re-upload after a prior commit released or lost its staged generation.
 */
export async function prepareWireEnvelopes(
  ctx: EngineRuntimeContext,
  batch: readonly OutboxMutationRecord[],
): Promise<SyncMutationEnvelope[]> {
  const uploadedInThisPost = new Set<string>();
  const encodedByMarkdown = new Map<string, { readonly sha256: string; readonly bytes: Uint8Array }>();
  const envelopes: SyncMutationEnvelope[] = [];
  for (const record of batch) {
    const resolved: { entry: { readonly sha256: string; readonly bytes: Uint8Array } | null } = {
      entry: null,
    };
    const projected = projectSyncOpForWire(record.op, (markdown) => {
      let cached = encodedByMarkdown.get(markdown);
      if (!cached) {
        const bytes = encodeUtf8(markdown);
        cached = { sha256: sha256Hex(bytes), bytes };
        encodedByMarkdown.set(markdown, cached);
      }
      resolved.entry = cached;
      return cached.sha256;
    });
    if (projected.stagedMarkdown !== null && resolved.entry !== null) {
      const { sha256, bytes } = resolved.entry;
      if (!uploadedInThisPost.has(sha256)) {
        await uploadContentChunks(ctx, sha256, bytes);
        uploadedInThisPost.add(sha256);
      }
    }
    envelopes.push(toSyncMutationEnvelope({ ...record, op: projected.op }));
  }
  return envelopes;
}

function deepEqualValue(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== "object" || typeof b !== "object") {
    return false;
  }
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    for (let i = 0; i < a.length; i += 1) {
      if (!deepEqualValue(a[i], b[i])) return false;
    }
    return true;
  }
  if (!isPlainRecord(a) || !isPlainRecord(b)) return false;
  const protoA: unknown = Object.getPrototypeOf(a);
  const protoB: unknown = Object.getPrototypeOf(b);
  if (protoA !== protoB || (protoA !== Object.prototype && protoA !== null)) return false;
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);
  if (aKeys.length !== bKeys.length) return false;
  for (const key of aKeys) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (!deepEqualValue(a[key], b[key])) return false;
  }
  return true;
}

function sameDependsOn(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameOptionalId(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  if (a === b) return true;
  return (a === null || a === undefined) && (b === null || b === undefined);
}

/**
 * Verifies a live outbox row still matches a previously selected or frozen mutation across
 * status, full envelope metadata, `dependsOn`, and deep operation payload (immune to same-ms edits).
 */
export function matchesFrozenMutationRecord(
  current: OutboxMutationRecord,
  expected: OutboxMutationRecord,
): boolean {
  return (
    current.status === expected.status &&
    current.clientId === expected.clientId &&
    current.clientSeq === expected.clientSeq &&
    current.partitionKey === expected.partitionKey &&
    sameOptionalId(current.groupId, expected.groupId) &&
    sameOptionalId(current.derivedFromMutationId, expected.derivedFromMutationId) &&
    current.createdAt === expected.createdAt &&
    current.updatedAt === expected.updatedAt &&
    sameDependsOn(current.dependsOn, expected.dependsOn) &&
    deepEqualValue(current.op, expected.op)
  );
}

function isSelectionStillValid(
  batch: readonly OutboxMutationRecord[],
  all: readonly OutboxMutationRecord[],
  byId: ReadonlyMap<string, OutboxMutationRecord>,
  nowMs: number,
): boolean {
  const targetIds = new Set(batch.map((m) => m.mutationId));
  const batchGroups = new Set<string>();
  const batchPartitionsMinSeq = new Map<string, number>();

  for (const orig of batch) {
    const current = byId.get(orig.mutationId);
    if (!current) return false;
    if (
      current.status !== "pending" ||
      current.nextRetryAt > nowMs ||
      !matchesFrozenMutationRecord(current, orig)
    ) {
      return false;
    }
    if (current.groupId) {
      batchGroups.add(current.groupId);
    }
    const prevMin = batchPartitionsMinSeq.get(current.partitionKey);
    if (prevMin === undefined || current.clientSeq < prevMin) {
      batchPartitionsMinSeq.set(current.partitionKey, current.clientSeq);
    }
  }

  for (const row of all) {
    if (targetIds.has(row.mutationId)) continue;
    if (row.groupId && batchGroups.has(row.groupId)) return false;
    const minSeq = batchPartitionsMinSeq.get(row.partitionKey);
    if (minSeq !== undefined && row.clientSeq < minSeq) return false;
  }
  return true;
}

export async function markBatchInFlight(
  ctx: EngineRuntimeContext,
  batch: readonly OutboxMutationRecord[],
): Promise<OutboxMutationRecord[]> {
  if (batch.length === 0) return [];
  const frozen: OutboxMutationRecord[] = [];
  const nowMs = ctx.now();
  const nowIso = new Date(nowMs).toISOString();

  await ctx.serializeOutboxOp(async () => {
    await ctx.outboxStore.runAtomicOutboxTx(async (tx) => {
      const all = await tx.getAllMutations();
      const byId = new Map(all.map((m) => [m.mutationId, m]));
      if (!isSelectionStillValid(batch, all, byId, nowMs)) {
        return;
      }
      for (const orig of batch) {
        const m = byId.get(orig.mutationId);
        if (!m) return;
        let sentContentSnapshot = m.sentContentSnapshot ?? null;
        if (m.op.op === SYNC_OP_NAMES.byKey.ProsePatch) {
          sentContentSnapshot = m.op.contentMarkdown ?? m.sentContentSnapshot ?? "";
        } else if (m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document) {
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

  if (frozen.length > 0) {
    await ctx.refreshState();
  }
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
              entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta,
              entityId: attachment.id,
              spaceId: null,
              scopeRootType: CORE_ENTITY_TYPES.byKey.AttachmentMeta,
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
