import { countClipperQueueBuckets } from "../../core/offline-queue-policy.ts";
import type { ClipperQueueSnapshot } from "../../core/offline-queue/snapshot.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";

/** The projection slice every clipper surface renders (badge count + dead-letter list). */
export interface ClipperQueueProjectionState {
  readonly queueSnapshot: ClipperQueueSnapshot | null;
  readonly offlineCount: number;
  readonly deadLetterItems: readonly ClipperOfflineQueueItem[];
}

export type ClipperQueueProjectionPatch = Pick<
  ClipperQueueProjectionState,
  "queueSnapshot" | "offlineCount" | "deadLetterItems"
>;

/**
 * Pure projection of an authoritative background snapshot onto the badge state.
 *
 * Ordering rule: the background revision strictly increases on every queue/scope write, so an
 * incoming snapshot whose revision is older than the one already projected was produced before the
 * current state and must be dropped. Without it, a `chrome.storage.onChanged` re-read or an
 * acknowledgement that raced a newer write could roll the badge back (or double count it).
 *
 * Returns `null` when the snapshot is stale and must not be applied.
 */
export function projectClipperQueueSnapshot(
  state: ClipperQueueProjectionState,
  incoming: ClipperQueueSnapshot,
): ClipperQueueProjectionPatch | null {
  const current = state.queueSnapshot;
  if (current && incoming.revision < current.revision) return null;
  const counts = countClipperQueueBuckets(incoming.items);
  return {
    queueSnapshot: incoming,
    offlineCount: counts.activeCount,
    deadLetterItems: counts.deadLetterItems,
  };
}
