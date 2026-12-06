interface BoundedCacheEntry<V> {
  readonly value: V;
  readonly expiresAtMs: number | null;
}

export interface BoundedLruCacheOptions<K, V> {
  readonly maxEntries: number;
  readonly ttlMs?: number | undefined;
  readonly pruneThrottleMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly onEvict?: ((key: K, value: V, reason: "expired" | "capacity") => void) | undefined;
}

/**
 * Reusable in-memory LRU cache with optional TTL expiration and throttled sweep.
 */
export class BoundedLruCache<K, V> {
  private readonly entriesMap = new Map<K, BoundedCacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly ttlMs: number | null;
  private readonly pruneThrottleMs: number;
  private readonly nowFn: () => number;
  private readonly onEvict?:
    | ((key: K, value: V, reason: "expired" | "capacity") => void)
    | undefined;
  private lastPrunedAtMs = 0;

  constructor(options: BoundedLruCacheOptions<K, V>) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.ttlMs = options.ttlMs !== undefined ? Math.max(1, options.ttlMs) : null;
    this.pruneThrottleMs = Math.max(0, options.pruneThrottleMs ?? 60_000);
    this.nowFn = options.now ?? (() => Date.now());
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.entriesMap.size;
  }

  prune(force = false, nowMs = this.nowFn()): void {
    if (this.ttlMs === null) return;
    if (!force && nowMs - this.lastPrunedAtMs < this.pruneThrottleMs) {
      return;
    }
    this.lastPrunedAtMs = nowMs;
    for (const [key, entry] of this.entriesMap) {
      if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) {
        this.entriesMap.delete(key);
        this.onEvict?.(key, entry.value, "expired");
      }
    }
  }

  set(key: K, value: V, ttlMsOverride?: number): { readonly expiresAtMs: number } {
    const nowMs = this.nowFn();
    this.prune(true, nowMs);
    this.entriesMap.delete(key);
    while (this.entriesMap.size >= this.maxEntries) {
      const oldestKey = this.entriesMap.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.entriesMap.get(oldestKey);
      this.entriesMap.delete(oldestKey);
      if (evicted) {
        this.onEvict?.(oldestKey, evicted.value, "capacity");
      }
    }
    const effectiveTtl =
      ttlMsOverride !== undefined
        ? Math.max(1, ttlMsOverride)
        : this.ttlMs;
    const expiresAtMs = effectiveTtl !== null ? nowMs + effectiveTtl : null;
    this.entriesMap.set(key, { value, expiresAtMs });
    return { expiresAtMs: expiresAtMs ?? Number.MAX_SAFE_INTEGER };
  }

  get(key: K, options?: { readonly touchLru?: boolean | undefined }): V | undefined {
    const nowMs = this.nowFn();
    this.prune(false, nowMs);
    const entry = this.entriesMap.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) {
      this.entriesMap.delete(key);
      this.onEvict?.(key, entry.value, "expired");
      return undefined;
    }
    if (options?.touchLru ?? true) {
      this.entriesMap.delete(key);
      this.entriesMap.set(key, entry);
    }
    return entry.value;
  }

  take(key: K): V | undefined {
    const nowMs = this.nowFn();
    this.prune(true, nowMs);
    const entry = this.entriesMap.get(key);
    this.entriesMap.delete(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) {
      this.onEvict?.(key, entry.value, "expired");
      return undefined;
    }
    return entry.value;
  }

  delete(key: K): boolean {
    return this.entriesMap.delete(key);
  }

  clear(): void {
    this.entriesMap.clear();
  }

  deleteWhere(predicate: (key: K, value: V) => boolean): number {
    let removed = 0;
    for (const [key, entry] of this.entriesMap) {
      if (predicate(key, entry.value)) {
        this.entriesMap.delete(key);
        removed += 1;
      }
    }
    return removed;
  }

  *entries(): IterableIterator<[K, V]> {
    const nowMs = this.nowFn();
    this.prune(false, nowMs);
    for (const [key, entry] of this.entriesMap) {
      if (entry.expiresAtMs === null || entry.expiresAtMs > nowMs) {
        yield [key, entry.value];
      }
    }
  }
}
