/**
 * Public entry for the Clipper offline queue: re-exports the cohesive `./offline-queue/` stages and
 * owns the background-writer messaging adapter (the single `chrome.storage.local` queue writer).
 */
export type { EnqueueOfflineActionInput, ClipperQueuedSyncItem } from "./offline-queue/types.ts";
export type {
  ClipperQueueSnapshot,
  ClipperQueueSnapshotCounts,
} from "./offline-queue/snapshot.ts";
export {
  enqueueOfflineAction,
  listClipperDeadLetterItems,
  listClipperEvictedItems,
  retryClipperDeadLetterItem,
  removeOfflineQueueItem,
  discardClipperDeadLetterItem,
  clearOfflineQueue,
} from "./offline-queue/storage.ts";
export { getOfflineQueueItemSyncMeta } from "./offline-queue/metadata.ts";
export { retryOfflineQueueItem, flushOfflineQueue } from "./offline-queue/flush-runner.ts";

import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import type { EnqueueOfflineActionInput, OfflineEnqueueRequest } from "./offline-queue/types.ts";
import { getWebExt } from "../shared/webext.ts";
import type { InkadeClient } from "@inkade/sdk";
import { buildInitialQueueError } from "./offline-queue-policy.ts";
import { consumeAttemptedSyncMeta } from "./sync-protocol.ts";
import {
  clearOfflineQueue,
  enqueueOfflineAction,
  removeOfflineQueueItem,
} from "./offline-queue/storage.ts";
import {
  flushOfflineQueue,
  retryOfflineQueueItem,
  type ExtendedOfflineFlushResult,
  type ExtendedOfflineRetryItemResult,
  type RetryOfflineQueueItemOptions,
} from "./offline-queue/flush-runner.ts";
import {
  type ClipperQueueSnapshot,
  parseClipperQueueSnapshot,
  readClipperQueueSnapshot,
} from "./offline-queue/snapshot.ts";

interface BackgroundQueueAck {
  readonly ok: boolean;
  readonly error?: string | undefined;
  readonly snapshot?: unknown;
}

interface BackgroundFlushAck extends BackgroundQueueAck {
  readonly synced?: number | undefined;
  readonly remaining?: number | undefined;
  readonly deadLetterCount?: number | undefined;
  readonly skippedUnconfirmedCount?: number | undefined;
  readonly lastError?: string | undefined;
}

interface BackgroundRetryAck extends BackgroundQueueAck {
  readonly synced?: boolean | undefined;
  readonly remaining?: number | undefined;
  readonly deadLetterCount?: number | undefined;
  readonly awaitingConfirmation?: boolean | undefined;
}

/** Flush result plus the authoritative post-flush queue snapshot the requesting surface projects. */
export interface BackgroundFlushResult extends ExtendedOfflineFlushResult {
  readonly snapshot: ClipperQueueSnapshot | null;
}

export interface BackgroundRetryResult extends ExtendedOfflineRetryItemResult {
  readonly snapshot: ClipperQueueSnapshot | null;
}

/**
 * Converts a failed action into the serializable message the background writer consumes.
 *
 * The attempted sync metadata (deterministic `mutationId` / `entityId` generated during the failed
 * request) and the classified error both live on the in-memory error instance, which cannot cross a
 * `runtime.sendMessage` boundary, so they are materialized here before the round trip.
 */
export function toOfflineEnqueueRequest(
  input: EnqueueOfflineActionInput,
  nowIso: string = new Date().toISOString(),
): OfflineEnqueueRequest {
  const attempted = consumeAttemptedSyncMeta(input.error);
  const syncMeta = { ...attempted, ...input.syncMeta };
  return {
    kind: input.kind,
    payload: input.payload,
    label: input.label,
    initialError:
      input.initialError !== undefined
        ? input.initialError
        : buildInitialQueueError(input.error, nowIso),
    ...(Object.keys(syncMeta).length > 0 ? { syncMeta } : {}),
  } as OfflineEnqueueRequest;
}

async function sendBackgroundMessage<Res>(message: unknown): Promise<Res | null> {
  const ext = getWebExt();
  if (!ext?.runtime?.sendMessage) return null;
  try {
    return (await ext.runtime.sendMessage<Res>(message)) ?? null;
  } catch {
    // intentional-fallback: background worker asleep/unreachable; caller falls back to local write
    return null;
  }
}

/**
 * Enqueues an offline action through the background service worker, the **single writer** of
 * `chrome.storage.local`'s queue key.
 *
 * Previously every realm (popup, side panel, worker) performed its own read-modify-write behind a
 * realm-local promise chain, so a background flush snapshot could overwrite an item a popup had
 * just enqueued and the captured clip vanished. Routing the enqueue through one worker removes
 * the interleaving. The local writer is only used when no background runtime is reachable.
 *
 * Resolves with the authoritative post-enqueue queue snapshot (P2-23): surfaces project it instead
 * of adding one to their own counter.
 */
export async function enqueueOfflineActionViaBackground(
  input: EnqueueOfflineActionInput,
): Promise<ClipperQueueSnapshot | null> {
  const request = toOfflineEnqueueRequest(input);
  const ack = await sendBackgroundMessage<BackgroundQueueAck>({
    type: CLIPPER_MESSAGES.enqueueOfflineAction,
    ...request,
  });
  if (ack) {
    if (ack.ok !== true) throw new Error(ack.error || "Failed to enqueue offline action");
    return parseClipperQueueSnapshot(ack.snapshot);
  }
  await enqueueOfflineAction({
    ...input,
    initialError: request.initialError,
    ...(request.syncMeta ? { syncMeta: request.syncMeta } : {}),
  });
  return readClipperQueueSnapshot();
}

/**
 * Flushes the offline queue through the background worker so the UI realm never writes the queue
 * snapshot; falls back to a direct flush when no background runtime is reachable.
 */
export async function flushOfflineQueueViaBackground(
  client: InkadeClient,
): Promise<BackgroundFlushResult> {
  const ack = await sendBackgroundMessage<BackgroundFlushAck>({
    type: CLIPPER_MESSAGES.flushOfflineQueue,
  });
  if (ack === null) {
    // Only when no background worker is reachable at all may the UI realm replay the queue.
    const result = await flushOfflineQueue(client);
    return { ...result, snapshot: await readClipperQueueSnapshot() };
  }
  if (ack.ok !== true) {
    // A concrete worker failure may have performed partial side effects; never replay in UI.
    throw new Error(ack.error || "Failed to flush offline queue");
  }
  return {
    synced: ack.synced ?? 0,
    remaining: ack.remaining ?? 0,
    ...(ack.deadLetterCount === undefined ? {} : { deadLetterCount: ack.deadLetterCount }),
    ...(ack.skippedUnconfirmedCount === undefined
      ? {}
      : { skippedUnconfirmedCount: ack.skippedUnconfirmedCount }),
    ...(ack.lastError === undefined ? {} : { lastError: ack.lastError }),
    snapshot: parseClipperQueueSnapshot(ack.snapshot),
  };
}

/**
 * Clears the offline queue through the background single writer, falling back to the local
 * lock-guarded writer only when the worker runtime is unreachable (`ack === null`).
 */
export async function clearOfflineQueueViaBackground(): Promise<ClipperQueueSnapshot | null> {
  const ack = await sendBackgroundMessage<BackgroundQueueAck>({
    type: CLIPPER_MESSAGES.clearOfflineQueue,
  });
  if (ack !== null) {
    if (ack.ok !== true) throw new Error(ack.error || "Failed to clear offline queue");
    return parseClipperQueueSnapshot(ack.snapshot);
  }
  await clearOfflineQueue();
  return readClipperQueueSnapshot();
}

/**
 * Removes a single offline queue item through the background single writer, falling back to the
 * local lock-guarded writer only when the worker runtime is unreachable (`ack === null`).
 */
export async function removeOfflineQueueItemViaBackground(
  id: string,
): Promise<ClipperQueueSnapshot | null> {
  const ack = await sendBackgroundMessage<BackgroundQueueAck>({
    type: CLIPPER_MESSAGES.removeOfflineQueueItem,
    id,
  });
  if (ack !== null) {
    if (ack.ok !== true) throw new Error(ack.error || "Failed to remove offline queue item");
    return parseClipperQueueSnapshot(ack.snapshot);
  }
  await removeOfflineQueueItem(id);
  return readClipperQueueSnapshot();
}

/**
 * Retries a single offline queue entry (optionally with fresh outbound confirmation metadata)
 * through the background single-writer worker so UI surfaces never race background flushes.
 */
export async function retryOfflineQueueItemViaBackground(
  client: InkadeClient,
  id: string,
  options?: RetryOfflineQueueItemOptions,
): Promise<BackgroundRetryResult> {
  const ack = await sendBackgroundMessage<BackgroundRetryAck>({
    type: CLIPPER_MESSAGES.retryOfflineQueueItem,
    id,
    ...(options?.confirmOutbound ? { confirmOutbound: options.confirmOutbound } : {}),
  });
  if (ack) {
    return {
      synced: Boolean(ack.ok && ack.synced),
      remaining: ack.remaining ?? 0,
      deadLetterCount: ack.deadLetterCount ?? 0,
      ...(ack.awaitingConfirmation === undefined
        ? {}
        : { awaitingConfirmation: ack.awaitingConfirmation }),
      ...(ack.error === undefined ? {} : { error: ack.error }),
      snapshot: parseClipperQueueSnapshot(ack.snapshot),
    };
  }
  const result = await retryOfflineQueueItem(client, id, {
    resetDeadLetter: true,
    ...options,
  });
  return { ...result, snapshot: await readClipperQueueSnapshot() };
}
