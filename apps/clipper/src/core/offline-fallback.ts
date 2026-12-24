import { type EnqueueOfflineActionInput } from "./offline-queue.ts";
import { enqueueOfflineActionWithSnapshot as persistOfflineActionWithSnapshot } from "./offline-queue/storage.ts";
import {
  isOfflineAuthFailureError,
  isRetryableNetworkError,
} from "./offline-queue-policy.ts";
import { type ClipperQueueSnapshot } from "./offline-queue/snapshot.ts";

/**
 * Writer used to persist a queued action; UI realms pass the background-backed single writer.
 * Resolves with the authoritative queue snapshot the caller projects, or `null` when the writer
 * cannot provide one (the surface then waits for the next storage notification).
 */
export type OfflineEnqueueWriter = (
  input: EnqueueOfflineActionInput,
) => Promise<ClipperQueueSnapshot | null>;

/** Default writer: the background realm is itself the single writer, so reuse its commit snapshot. */
async function enqueueOfflineActionWithSnapshot(
  input: EnqueueOfflineActionInput,
): Promise<ClipperQueueSnapshot> {
  return (await persistOfflineActionWithSnapshot(input)).snapshot;
}

/**
 * Runs a network-bound clipper action and parks it in the offline queue with stable
 * deterministic sync metadata (`mutationId`, `entityId`, `partitionKey`, `clientId`)
 * when it fails with a retryable network error, reusing any IDs generated during the failed attempt.
 *
 * `onQueued` receives the authoritative queue snapshot taken right after the enqueue, so the caller
 * projects the real queue length instead of optimistically adding one (P2-23).
 *
 * `queuedMessage` is translated by the caller's own i18n surface: the injected content script and
 * the service worker render the scoped `@inkade/i18n/clipper` catalog while the popup/side panel
 * render the full catalog, so this core helper must stay i18n-instance agnostic.
 *
 * Resolves with the action result, or `null` once the action is queued.
 * Non-retryable errors and offline-queue write failures rethrow to the caller.
 */
export async function withOfflineFallback<T>(
  action: () => Promise<T>,
  offline: EnqueueOfflineActionInput,
  onQueued: (
    message: string,
    snapshot: ClipperQueueSnapshot | null,
    authRequired: boolean,
  ) => void | Promise<void>,
  queuedMessage: string,
  enqueue: OfflineEnqueueWriter = enqueueOfflineActionWithSnapshot,
): Promise<T | null> {
  try {
    return await action();
  } catch (error) {
    if (!isRetryableNetworkError(error)) throw error;
    const snapshot = await enqueue({ ...offline, error });
    await onQueued(queuedMessage, snapshot ?? null, isOfflineAuthFailureError(error));
    return null;
  }
}
