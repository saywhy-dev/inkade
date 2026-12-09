import { type SpaceId } from "@inkade/core";
import { isInkadeApiError, type InkadeClient } from "@inkade/sdk";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { resolveTargetSpaceId } from "../connection.ts";
import type { ReplayPrepState } from "./types.ts";

export function isSyncPushBatchEligible(item: ClipperOfflineQueueItem): boolean {
  if (item.kind === "append-daily" || item.kind === "save-highlight") return true;
  if (item.kind === "clip-page") {
    if (item.payload.mode === "server-ingest") return false;
    if (item.payload.existingDocumentId && item.payload.updateMetadataOnly) return false;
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
