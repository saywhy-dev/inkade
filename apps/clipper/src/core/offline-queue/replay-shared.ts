import type { SpaceId } from "@inkade/core";
import { CLIPPER_TEMPLATE_BEHAVIORS } from "@inkade/core/pure";
import { isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { resolveTargetSpaceId } from "../connection.ts";
import type { ReplayPrepState } from "./types.ts";

/**
 * Entity / target-document partition of one queued clipper item. Items sharing a partition are
 * strictly ordered FIFO against each other; unrelated partitions are independent so one poison
 * item can never head-of-line block the rest of the queue (see `flushOfflineQueue`).
 */
export function clipperQueueItemPartitionKey(item: ClipperOfflineQueueItem): string {
  if (item.kind === "append-daily") {
    return `daily:${item.payload.date ?? "default"}`;
  }
  if (item.kind === "clip-page") {
    return item.payload.existingDocumentId
      ? `document:${item.payload.existingDocumentId}`
      : `source:${item.payload.extracted.url}`;
  }
  if (item.kind === "ingest-url") {
    return `source:${item.payload.url}`;
  }
  return item.payload.existingDocumentId
    ? `document:${item.payload.existingDocumentId}`
    : `source:${item.payload.url}`;
}

export function isSyncPushBatchEligible(item: ClipperOfflineQueueItem): boolean {
  if (item.kind === "append-daily" || item.kind === "save-highlight") return true;
  if (item.kind === "clip-page") {
    if (item.payload.mode === "server-ingest") return false;
    if (item.payload.existingDocumentId && item.payload.updateMetadataOnly) return false;
    if (item.payload.templateBehavior === CLIPPER_TEMPLATE_BEHAVIORS.byKey.DailyOnly) {
      return false;
    }
    if (
      item.payload.templateBehavior === CLIPPER_TEMPLATE_BEHAVIORS.byKey.AppendExisting &&
      !item.payload.existingDocumentId
    ) {
      return false;
    }
    if (item.payload.dedupeByUrl && !item.payload.existingDocumentId) return false;
    return true;
  }
  return false;
}

export function createPlaceholderBaseDocMeta(
  extracted: Extract<ClipperOfflineQueueItem, { readonly kind: "clip-page" }>["payload"]["extracted"],
): Record<string, unknown> {
  return { ...extracted.meta, extractor: `extension-${extracted.extractor}` };
}

export function isPayloadTooLargeError(err: unknown): boolean {
  return isInkadeApiError(err) && (err.status === 413 || err.code === "PAYLOAD_TOO_LARGE");
}

export async function resolveReplaySpace(
  client: InkadeClient,
  state: ReplayPrepState,
  preferred?: SpaceId,
): Promise<SpaceId> {
  if (preferred) return preferred;
  if (state.defaultSpaceId) return state.defaultSpaceId;
  state.defaultSpaceId = await resolveTargetSpaceId(client, undefined);
  return state.defaultSpaceId;
}
