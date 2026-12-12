/**
 * Facade for the Clipper offline queue. The implementation is split into
 * cohesive submodules under `./offline-queue/`; this module preserves the
 * original public import path and exports verbatim.
 */
/** Stable facade identifier used by diagnostics and tooling. */
export const CLIPPER_OFFLINE_QUEUE_FACADE = "offline-queue" as const;

export type { EnqueueOfflineActionInput, ClipperQueuedSyncItem } from "./offline-queue/types.ts";
export type {
  ClipperQueueSnapshot,
  ClipperQueueSnapshotCounts,
} from "./offline-queue/snapshot.ts";
export {
  parseClipperQueueSnapshot,
  readClipperQueueSnapshot,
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
export {
  enqueueOfflineActionViaBackground,
  flushOfflineQueueViaBackground,
  toOfflineEnqueueRequest,
  type BackgroundFlushResult,
} from "./offline-queue/background-writer.ts";
export { retryOfflineQueueItem, flushOfflineQueue } from "./offline-queue/flush-runner.ts";
