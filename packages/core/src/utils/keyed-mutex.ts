export type KeyedMutexRunner = <T>(key: string, fn: () => Promise<T>) => Promise<T>;

/**
 * Creates an isolated async per-key FIFO mutex backed by a private `Map`.
 * Callers own distinct instances so unrelated subsystems never share lock tables.
 */
export function createKeyedMutex(): KeyedMutexRunner {
  const lockChainsByKey = new Map<string, Promise<void>>();
  return <T>(key: string, fn: () => Promise<T>): Promise<T> => {
    const prev = lockChainsByKey.get(key) ?? Promise.resolve();
    const next = prev.then(fn, fn);
    const settled = next.then(
      () => undefined,
      () => undefined,
    );
    lockChainsByKey.set(key, settled);
    return next.finally(() => {
      if (lockChainsByKey.get(key) === settled) {
        lockChainsByKey.delete(key);
      }
    });
  };
}
