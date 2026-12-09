import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import type { EnqueueOfflineActionInput, OfflineEnqueueRequest } from "./types.ts";
import { getWebExt } from "../../shared/webext.ts";
import type { InkadeClient } from "@inkade/sdk";
import { buildInitialQueueError, type OfflineFlushResult } from "../offline-queue-policy.ts";
import { consumeAttemptedSyncMeta } from "../sync-protocol.ts";
import { enqueueOfflineAction } from "./storage.ts";
import { flushOfflineQueue } from "./flush-runner.ts";

interface BackgroundQueueAck {
  readonly ok: boolean;
  readonly error?: string | undefined;
}

interface BackgroundFlushAck extends BackgroundQueueAck {
  readonly synced?: number | undefined;
  readonly remaining?: number | undefined;
  readonly deadLetterCount?: number | undefined;
  readonly lastError?: string | undefined;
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
    // Background unreachable (worker asleep/destroyed): the caller falls back to a local write,
    // which is safe because no background writer is running in that case.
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
 */
export async function enqueueOfflineActionViaBackground(
  input: EnqueueOfflineActionInput,
): Promise<void> {
  const request = toOfflineEnqueueRequest(input);
  const ack = await sendBackgroundMessage<BackgroundQueueAck>({
    type: CLIPPER_MESSAGES.enqueueOfflineAction,
    ...request,
  });
  if (ack) {
    if (ack.ok !== true) throw new Error(ack.error || "Failed to enqueue offline action");
    return;
  }
  await enqueueOfflineAction({
    ...input,
    initialError: request.initialError,
    ...(request.syncMeta ? { syncMeta: request.syncMeta } : {}),
  });
}

/**
 * Flushes the offline queue through the background worker so the UI realm never writes the queue
 * snapshot; falls back to a direct flush when no background runtime is reachable.
 */
export async function flushOfflineQueueViaBackground(
  client: InkadeClient,
): Promise<OfflineFlushResult> {
  const ack = await sendBackgroundMessage<BackgroundFlushAck>({
    type: CLIPPER_MESSAGES.flushOfflineQueue,
  });
  if (ack?.ok) {
    return {
      synced: ack.synced ?? 0,
      remaining: ack.remaining ?? 0,
      ...(ack.deadLetterCount === undefined ? {} : { deadLetterCount: ack.deadLetterCount }),
      ...(ack.lastError === undefined ? {} : { lastError: ack.lastError }),
    };
  }
  return flushOfflineQueue(client);
}
