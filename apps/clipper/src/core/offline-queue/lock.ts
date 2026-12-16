let offlineQueueWriteChain: Promise<void> = Promise.resolve();

/**
 * Single-flight mutex serializing every read-modify-write sequence on the offline queue
 * (`CLIPPER_OFFLINE_QUEUE_KEY`) and on its monotonically increasing revision counter.
 *
 * Every queue write funnels through it, so the persisted items, the revision and the
 * authoritative scope snapshot can never be observed half-applied. Lives in its own module so the
 * snapshot writer can take the lock without importing the queue writers (no import cycle).
 */
export function withOfflineQueueLock<T>(operation: () => Promise<T>): Promise<T> {
  const run = offlineQueueWriteChain.then(operation, operation);
  offlineQueueWriteChain = run.then(
    () => undefined,
    () => undefined,
  );
  return run;
}
