import {
  asDocumentId,
  ID_PREFIXES,
  isPrefixedId,
  SYNC_MAX_BATCH_BYTES,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MAX_PUSH_BATCH_SIZE,
  SYNC_MUTATION_STATUSES,
  COMMENT_ANCHOR_KINDS,
  CORE_ENTITY_TYPES,
} from "@inkade/core/pure";
import type { DocumentId, SyncPushMutationResult } from "@inkade/core";
import { type InkadeClient } from "@inkade/sdk";
import { formatRedactedDiagnostic } from "../../shared/webext.ts";
import { clipperUtf8ByteLength } from "../sync-helpers.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { uploadPreparedClipImages } from "../image-mirror.ts";
import { buildFailedQueueItemPatch } from "../offline-queue-policy.ts";
import { toClipperApiErrorFromPushResult } from "../sync-protocol.ts";
import {
  findEntryFailureResult,
  prepareSyncReplayEntry,
} from "./replay.ts";
import { isPayloadTooLargeError } from "./replay-shared.ts";
import type { PreparedSyncReplayEntry, PushBatchOutcome, ReplayPrepState } from "./types.ts";

async function uploadEntryAttachments(
  client: InkadeClient,
  entry: PreparedSyncReplayEntry,
  primaryResult: SyncPushMutationResult | undefined,
  aliasMap: Map<string, string>,
): Promise<DocumentId | undefined> {
  if (!entry.docId) return undefined;
  const aliasedDocId = aliasMap.get(entry.docId);
  const resolvedDocId =
    (primaryResult?.canonicalEntityId &&
    isPrefixedId(ID_PREFIXES.document, primaryResult.canonicalEntityId)
      ? asDocumentId(primaryResult.canonicalEntityId)
      : undefined) ??
    (aliasedDocId !== undefined ? asDocumentId(aliasedDocId) : entry.docId);

  if (
    primaryResult?.status === SYNC_MUTATION_STATUSES.byKey.Redirected &&
    primaryResult.canonicalEntityId &&
    entry.docId !== resolvedDocId
  ) {
    aliasMap.set(entry.docId, resolvedDocId);
  }

  if (
    entry.snapshotAttachmentId &&
    entry.snapshotBytes &&
    entry.snapshotSha256 &&
    typeof client.attachments?.upload === "function"
  ) {
    try {
      await client.attachments.upload({
        id: entry.snapshotAttachmentId,
        sha256: entry.snapshotSha256,
        documentId: resolvedDocId,
        filename: "snapshot.html",
        mimeType: "text/html; charset=utf-8",
        data: entry.snapshotBytes,
      });
    } catch (err) {
      // snapshot.html is best-effort metadata; the clip content is already persisted.
      console.warn(
        "[Inkade Clipper] Offline replay HTML snapshot upload failed:",
        resolvedDocId,
        formatRedactedDiagnostic(err),
      );
    }
  }

  if (entry.preparedImages.length > 0 && typeof client.attachments?.upload === "function") {
    const uploadRes = await uploadPreparedClipImages(client, resolvedDocId, entry.preparedImages);
    if (uploadRes.failedCount > 0) {
      console.warn(
        "[Inkade Clipper] Offline replay image upload failed for clip:",
        resolvedDocId,
        uploadRes.failedIds,
      );
    }
  }
  return resolvedDocId;
}

async function persistEntryPersonalNote(
  client: InkadeClient,
  entry: PreparedSyncReplayEntry,
  docId: DocumentId | undefined,
): Promise<void> {
  const note = entry.personalNote?.trim();
  if (!note || entry.noteAlreadyPersisted || !docId) return;
  if (typeof client.comments?.create !== "function") return;
  await client.comments.create({
    targetType: CORE_ENTITY_TYPES.byKey.Document,
    targetId: docId,
    anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity,
    bodyMarkdown: note,
  });
}

async function handlePushBatchError(
  client: InkadeClient,
  batch: readonly PreparedSyncReplayEntry[],
  clientId: string,
  nowMs: number,
  aliasMap: Map<string, string>,
  err: unknown,
): Promise<PushBatchOutcome> {
  if (isPayloadTooLargeError(err) && batch.length > 1) {
    let totalSynced = 0;
    const combinedRemaining: ClipperOfflineQueueItem[] = [];
    let lastError: string | undefined;
    for (let i = 0; i < batch.length; i += 1) {
      const batchEntry = batch[i];
      if (!batchEntry) continue;
      const single = await executePreparedPushBatch(client, [batchEntry], clientId, nowMs, aliasMap);
      totalSynced += single.synced;
      combinedRemaining.push(...single.remaining);
      if (single.lastError) lastError = single.lastError;
      if (single.stoppedOnRetryWait) {
        combinedRemaining.push(...batch.slice(i + 1).map((e) => e.item));
        return {
          synced: totalSynced,
          remaining: combinedRemaining,
          lastError,
          stoppedOnRetryWait: true,
        };
      }
    }
    return { synced: totalSynced, remaining: combinedRemaining, lastError, stoppedOnRetryWait: false };
  }

  const head = batch[0];
  if (!head) {
    return { synced: 0, remaining: [], stoppedOnRetryWait: false };
  }
  const updatedHead = buildFailedQueueItemPatch(head.item, err, nowMs);
  const lastError = updatedHead.lastError?.message;
  if (updatedHead.status !== "dead_letter") {
    return {
      synced: 0,
      remaining: [updatedHead, ...batch.slice(1).map((e) => e.item)],
      lastError,
      stoppedOnRetryWait: true,
    };
  }
  if (batch.length === 1) {
    return { synced: 0, remaining: [updatedHead], lastError, stoppedOnRetryWait: false };
  }
  const tail = await executePreparedPushBatch(client, batch.slice(1), clientId, nowMs, aliasMap);
  return {
    synced: tail.synced,
    remaining: [updatedHead, ...tail.remaining],
    lastError: tail.lastError ?? lastError,
    stoppedOnRetryWait: tail.stoppedOnRetryWait,
  };
}

async function processPushBatchResults(
  client: InkadeClient,
  batch: readonly PreparedSyncReplayEntry[],
  response: { readonly results: readonly SyncPushMutationResult[] },
  nowMs: number,
  aliasMap: Map<string, string>,
): Promise<PushBatchOutcome> {
  const resultByMutationId = new Map<string, SyncPushMutationResult>();
  for (const res of response.results) {
    resultByMutationId.set(res.mutationId, res);
  }

  let synced = 0;
  let lastError: string | undefined;
  const remaining: ClipperOfflineQueueItem[] = [];
  let stoppedOnRetryWait = false;

  for (let i = 0; i < batch.length; i += 1) {
    const entry = batch[i];
    if (!entry) continue;
    const failure = findEntryFailureResult(entry, resultByMutationId);
    if (!failure) {
      const resolvedDocId = await uploadEntryAttachments(
        client,
        entry,
        resultByMutationId.get(entry.primaryMutationId),
        aliasMap,
      );
      try {
        await persistEntryPersonalNote(client, entry, resolvedDocId);
      } catch (noteErr) {
        const updatedNote = buildFailedQueueItemPatch(entry.item, noteErr, nowMs);
        lastError = updatedNote.lastError?.message;
        remaining.push(updatedNote);
        if (updatedNote.status !== "dead_letter") {
          stoppedOnRetryWait = true;
          for (let j = i + 1; j < batch.length; j += 1) {
            const later = batch[j];
            if (!later) continue;
            const laterFailure = findEntryFailureResult(later, resultByMutationId);
            if (!laterFailure) {
              await uploadEntryAttachments(
                client,
                later,
                resultByMutationId.get(later.primaryMutationId),
                aliasMap,
              );
              synced += 1;
            } else {
              remaining.push(later.item);
            }
          }
          break;
        }
        continue;
      }
      synced += 1;
      continue;
    }

    const apiErr = toClipperApiErrorFromPushResult(failure);
    const updated = buildFailedQueueItemPatch(entry.item, apiErr, nowMs);
    lastError = updated.lastError?.message;
    remaining.push(updated);
    if (updated.status !== "dead_letter") {
      stoppedOnRetryWait = true;
      for (let j = i + 1; j < batch.length; j += 1) {
        const later = batch[j];
        if (!later) continue;
        const laterFailure = findEntryFailureResult(later, resultByMutationId);
        if (!laterFailure) {
          await uploadEntryAttachments(
            client,
            later,
            resultByMutationId.get(later.primaryMutationId),
            aliasMap,
          );
          synced += 1;
        } else {
          remaining.push(later.item);
        }
      }
      break;
    }
  }

  return { synced, remaining, lastError, stoppedOnRetryWait };
}

async function executePreparedPushBatch(
  client: InkadeClient,
  batch: readonly PreparedSyncReplayEntry[],
  clientId: string,
  nowMs: number,
  aliasMap: Map<string, string>,
): Promise<PushBatchOutcome> {
  if (batch.length === 0) {
    return { synced: 0, remaining: [], stoppedOnRetryWait: false };
  }
  const allEnvelopes = batch.flatMap((entry) => entry.envelopes);
  try {
    const response = await client.sync.push({
      clientId,
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      mutations: allEnvelopes,
    });
    return processPushBatchResults(client, batch, response, nowMs, aliasMap);
  } catch (err) {
    return handlePushBatchError(client, batch, clientId, nowMs, aliasMap, err);
  }
}

export async function flushSyncEligibleRun(
  client: InkadeClient,
  runItems: readonly ClipperOfflineQueueItem[],
  allItems: readonly ClipperOfflineQueueItem[],
  nowMs: number,
  aliasMap: Map<string, string>,
): Promise<PushBatchOutcome> {
  const prepState: ReplayPrepState = {
    defaultSpaceId: undefined,
    createdByUrl: new Map<string, { readonly documentId: DocumentId; readonly mutationId: string }>(),
    uploadedBlobShas: new Set<string>(),
  };

  let totalSynced = 0;
  const remaining: ClipperOfflineQueueItem[] = [];
  let lastError: string | undefined;

  let currentBatch: PreparedSyncReplayEntry[] = [];
  let currentClientId: string | null = null;
  let currentMutationCount = 0;
  let currentBytes = 128;

  const flushCurrentBatch = async (): Promise<boolean> => {
    if (currentBatch.length === 0 || !currentClientId) return false;
    const outcome = await executePreparedPushBatch(
      client,
      currentBatch,
      currentClientId,
      nowMs,
      aliasMap,
    );
    totalSynced += outcome.synced;
    remaining.push(...outcome.remaining);
    if (outcome.lastError) lastError = outcome.lastError;
    currentBatch = [];
    currentClientId = null;
    currentMutationCount = 0;
    currentBytes = 128;
    return outcome.stoppedOnRetryWait;
  };

  for (let i = 0; i < runItems.length; i += 1) {
    const item = runItems[i];
    if (!item) continue;
    let entry: PreparedSyncReplayEntry;
    try {
      entry = await prepareSyncReplayEntry(client, item, allItems, prepState);
    } catch (err) {
      const stopped = await flushCurrentBatch();
      const updated = buildFailedQueueItemPatch(item, err, nowMs);
      lastError = updated.lastError?.message;
      remaining.push(updated);
      if (stopped || updated.status !== "dead_letter") {
        remaining.push(...runItems.slice(i + 1));
        return { synced: totalSynced, remaining, lastError, stoppedOnRetryWait: true };
      }
      continue;
    }

    const entryBytes = entry.envelopes.reduce(
      (sum, env) => sum + clipperUtf8ByteLength(JSON.stringify(env)) + 1,
      0,
    );
    const clientMismatch = currentClientId !== null && entry.syncMeta.clientId !== currentClientId;
    const exceedsCount =
      currentBatch.length > 0 &&
      currentMutationCount + entry.envelopes.length > SYNC_MAX_PUSH_BATCH_SIZE;
    const exceedsBytes = currentBatch.length > 0 && currentBytes + entryBytes > SYNC_MAX_BATCH_BYTES;

    if (clientMismatch || exceedsCount || exceedsBytes) {
      const stopped = await flushCurrentBatch();
      if (stopped) {
        remaining.push(entry.item, ...runItems.slice(i + 1));
        return { synced: totalSynced, remaining, lastError, stoppedOnRetryWait: true };
      }
    }

    currentClientId = entry.syncMeta.clientId;
    currentBatch.push(entry);
    currentMutationCount += entry.envelopes.length;
    currentBytes += entryBytes;
  }

  const stopped = await flushCurrentBatch();
  return { synced: totalSynced, remaining, lastError, stoppedOnRetryWait: stopped };
}

