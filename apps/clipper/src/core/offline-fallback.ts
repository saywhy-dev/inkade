import { t } from "@inkade/i18n";
import { enqueueOfflineAction, type EnqueueOfflineActionInput } from "./offline-queue.ts";
import { isRetryableNetworkError } from "./offline-queue-policy.ts";

/**
 * Runs a network-bound clipper action and parks it in the offline queue with stable
 * deterministic sync metadata (`mutationId`, `entityId`, `partitionKey`, `clientId`)
 * when it fails with a retryable network error, reusing any IDs generated during the failed attempt.
 *
 * Resolves with the action result, or `null` once the action is queued.
 * Non-retryable errors and offline-queue write failures rethrow to the caller.
 */
export async function withOfflineFallback<T>(
  action: () => Promise<T>,
  offline: EnqueueOfflineActionInput,
  onQueued: (message: string) => void | Promise<void>,
): Promise<T | null> {
  try {
    return await action();
  } catch (error) {
    if (!isRetryableNetworkError(error)) throw error;
    await enqueueOfflineAction({ ...offline, error });
    await onQueued(t("clipper.clipQueuedOffline", { title: offline.label }));
    return null;
  }
}
