interface BoundedCacheEntry<V> {
  readonly value: V;
  readonly weight: number;
  readonly expiresAtMs: number | null;
}

export interface BoundedLruCacheOptions<K, V> {
  readonly maxEntries: number;
  readonly maxTotalWeight?: number | undefined;
  readonly measureWeight?: ((value: V, key: K) => number) | undefined;
  readonly ttlMs?: number | undefined;
  readonly pruneThrottleMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly onEvict?: ((key: K, value: V, reason: "expired" | "capacity") => void) | undefined;
}

/**
 * Reusable in-memory LRU cache with optional TTL expiration, total weight cap, and throttled sweep.
 *
 * When `maxTotalWeight` is set and a single entry's weight exceeds it, `set()` removes any prior
 * entry for the same key and rejects the new write without evicting healthy entries, keeping
 * `totalWeight <= maxTotalWeight` strictly bounded and avoiding eviction loops.
 */
export class BoundedLruCache<K, V> {
  private readonly entriesMap = new Map<K, BoundedCacheEntry<V>>();
  private readonly maxEntries: number;
  private readonly maxTotalWeight: number | null;
  private readonly measureWeight?: ((value: V, key: K) => number) | undefined;
  private readonly ttlMs: number | null;
  private readonly pruneThrottleMs: number;
  private readonly nowFn: () => number;
  private readonly onEvict?:
    | ((key: K, value: V, reason: "expired" | "capacity") => void)
    | undefined;
  private currentTotalWeight = 0;
  private lastPrunedAtMs = 0;

  constructor(options: BoundedLruCacheOptions<K, V>) {
    this.maxEntries = Math.max(1, options.maxEntries);
    this.maxTotalWeight =
      options.maxTotalWeight !== undefined && Number.isFinite(options.maxTotalWeight)
        ? Math.max(0, options.maxTotalWeight)
        : null;
    this.measureWeight = options.measureWeight;
    this.ttlMs = options.ttlMs !== undefined ? Math.max(1, options.ttlMs) : null;
    this.pruneThrottleMs = Math.max(0, options.pruneThrottleMs ?? 60_000);
    this.nowFn = options.now ?? (() => Date.now());
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.entriesMap.size;
  }

  get totalWeight(): number {
    return this.currentTotalWeight;
  }

  private computeWeight(value: V, key: K): number {
    if (!this.measureWeight) return 1;
    const raw = this.measureWeight(value, key);
    if (raw === Number.POSITIVE_INFINITY && this.maxTotalWeight !== null) {
      return Number.POSITIVE_INFINITY;
    }
    if (!Number.isFinite(raw) || raw <= 0) return 0;
    return raw;
  }

  private removeEntry(entryKey: K, entry: BoundedCacheEntry<V>): void {
    this.entriesMap.delete(entryKey);
    this.currentTotalWeight -= entry.weight;
    if (this.entriesMap.size === 0) {
      this.currentTotalWeight = 0;
    }
  }

  prune(force = false, nowMs = this.nowFn()): void {
    if (this.ttlMs === null) return;
    if (!force && nowMs - this.lastPrunedAtMs < this.pruneThrottleMs) {
      return;
    }
    this.lastPrunedAtMs = nowMs;
    for (const [key, entry] of this.entriesMap) {
      if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) {
        this.removeEntry(key, entry);
        this.onEvict?.(key, entry.value, "expired");
      }
    }
  }

  set(key: K, value: V, ttlMsOverride?: number): { readonly expiresAtMs: number } {
    const nowMs = this.nowFn();
    this.prune(true, nowMs);
    const existing = this.entriesMap.get(key);
    if (existing) {
      this.removeEntry(key, existing);
    }
    const weight = this.computeWeight(value, key);
    if (this.maxTotalWeight !== null && weight > this.maxTotalWeight) {
      return { expiresAtMs: nowMs };
    }
    while (
      this.entriesMap.size >= this.maxEntries ||
      (this.maxTotalWeight !== null && this.currentTotalWeight + weight > this.maxTotalWeight)
    ) {
      const oldestKey = this.entriesMap.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.entriesMap.get(oldestKey);
      if (evicted) {
        this.removeEntry(oldestKey, evicted);
        this.onEvict?.(oldestKey, evicted.value, "capacity");
      } else {
        this.entriesMap.delete(oldestKey);
      }
    }
    const effectiveTtl =
      ttlMsOverride !== undefined
        ? Math.max(1, ttlMsOverride)
        : this.ttlMs;
    const expiresAtMs = effectiveTtl !== null ? nowMs + effectiveTtl : null;
    this.entriesMap.set(key, { value, weight, expiresAtMs });
    this.currentTotalWeight += weight;
    return { expiresAtMs: expiresAtMs ?? Number.MAX_SAFE_INTEGER };
  }

  get(key: K, options?: { readonly touchLru?: boolean | undefined }): V | undefined {
    const nowMs = this.nowFn();
    this.prune(false, nowMs);
    const entry = this.entriesMap.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) {
      this.removeEntry(key, entry);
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
    if (!entry) return undefined;
    this.removeEntry(key, entry);
    if (entry.expiresAtMs !== null && entry.expiresAtMs <= nowMs) {
      this.onEvict?.(key, entry.value, "expired");
      return undefined;
    }
    return entry.value;
  }

  delete(key: K): boolean {
    const entry = this.entriesMap.get(key);
    if (!entry) return false;
    this.removeEntry(key, entry);
    return true;
  }

  clear(): void {
    this.entriesMap.clear();
    this.currentTotalWeight = 0;
  }

  deleteWhere(predicate: (key: K, value: V) => boolean): number {
    let removed = 0;
    for (const [key, entry] of this.entriesMap) {
      if (predicate(key, entry.value)) {
        this.removeEntry(key, entry);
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
