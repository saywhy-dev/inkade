interface StoredTicketEntry<T> {
  readonly value: T;
  readonly expiresAtMs: number;
}

export interface EphemeralTicketStoreOptions<T> {
  readonly ttlMs: number;
  readonly maxEntries: number;
  readonly pruneThrottleMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly onEvict?: ((key: string, value: T, reason: "expired" | "capacity") => void) | undefined;
}

/**
 * Unified bounded TTL + LRU in-memory store for short-lived opaque tokens, sandbox tickets,
 * MCP card entries, and streamable HTTP session descriptors.
 */
export class EphemeralTicketStore<T> {
  private readonly entries = new Map<string, StoredTicketEntry<T>>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;
  private readonly pruneThrottleMs: number;
  private readonly now: () => number;
  private readonly onEvict?:
    | ((key: string, value: T, reason: "expired" | "capacity") => void)
    | undefined;
  private lastPrunedAtMs = 0;

  constructor(options: EphemeralTicketStoreOptions<T>) {
    this.ttlMs = Math.max(1, options.ttlMs);
    this.maxEntries = Math.max(1, options.maxEntries);
    this.pruneThrottleMs = Math.max(0, options.pruneThrottleMs ?? 60_000);
    this.now = options.now ?? (() => Date.now());
    this.onEvict = options.onEvict;
  }

  get size(): number {
    return this.entries.size;
  }

  prune(force = false, nowMs = this.now()): void {
    if (!force && nowMs - this.lastPrunedAtMs < this.pruneThrottleMs) {
      return;
    }
    this.lastPrunedAtMs = nowMs;
    for (const [key, entry] of this.entries) {
      if (entry.expiresAtMs <= nowMs) {
        this.entries.delete(key);
        this.onEvict?.(key, entry.value, "expired");
      }
    }
  }

  set(key: string, value: T, ttlMsOverride?: number): { readonly expiresAtMs: number } {
    const nowMs = this.now();
    this.prune(true, nowMs);
    this.entries.delete(key);
    while (this.entries.size >= this.maxEntries) {
      const oldestKey = this.entries.keys().next().value;
      if (oldestKey === undefined) break;
      const evicted = this.entries.get(oldestKey);
      this.entries.delete(oldestKey);
      if (evicted) {
        this.onEvict?.(oldestKey, evicted.value, "capacity");
      }
    }
    const effectiveTtl = ttlMsOverride !== undefined ? Math.max(1, ttlMsOverride) : this.ttlMs;
    const expiresAtMs = nowMs + effectiveTtl;
    this.entries.set(key, { value, expiresAtMs });
    return { expiresAtMs };
  }

  get(key: string, options?: { readonly touchLru?: boolean | undefined }): T | undefined {
    const nowMs = this.now();
    this.prune(false, nowMs);
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= nowMs) {
      this.entries.delete(key);
      this.onEvict?.(key, entry.value, "expired");
      return undefined;
    }
    if (options?.touchLru) {
      this.entries.delete(key);
      this.entries.set(key, entry);
    }
    return entry.value;
  }

  take(key: string): T | undefined {
    const nowMs = this.now();
    this.prune(true, nowMs);
    const entry = this.entries.get(key);
    this.entries.delete(key);
    if (!entry) return undefined;
    if (entry.expiresAtMs <= nowMs) {
      this.onEvict?.(key, entry.value, "expired");
      return undefined;
    }
    return entry.value;
  }

  delete(key: string): boolean {
    return this.entries.delete(key);
  }
}
