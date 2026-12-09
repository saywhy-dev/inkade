import { enqueueOfflineAction, type EnqueueOfflineActionInput } from "./offline-queue.ts";
import { isRetryableNetworkError } from "./offline-queue-policy.ts";

/** Writer used to persist a queued action; UI realms pass the background-backed single writer. */
export type OfflineEnqueueWriter = (input: EnqueueOfflineActionInput) => Promise<unknown>;

/**
 * Runs a network-bound clipper action and parks it in the offline queue with stable
 * deterministic sync metadata (`mutationId`, `entityId`, `partitionKey`, `clientId`)
 * when it fails with a retryable network error, reusing any IDs generated during the failed attempt.
 *
 * `queuedMessage` is translated by the caller's own i18n surface: the injected content script and the
 * service worker render the scoped `@inkade/i18n/clipper` catalog while the popup/side panel render
 * the full catalog, so this core helper must stay i18n-instance agnostic.
 *
 * Resolves with the action result, or `null` once the action is queued.
 * Non-retryable errors and offline-queue write failures rethrow to the caller.
 */
export async function withOfflineFallback<T>(
  action: () => Promise<T>,
  offline: EnqueueOfflineActionInput,
  onQueued: (message: string) => void | Promise<void>,
  queuedMessage: string,
  enqueue: OfflineEnqueueWriter = enqueueOfflineAction,
): Promise<T | null> {
  try {
    return await action();
  } catch (error) {
    if (!isRetryableNetworkError(error)) throw error;
    await enqueue({ ...offline, error });
    await onQueued(queuedMessage);
    return null;
  }
}
