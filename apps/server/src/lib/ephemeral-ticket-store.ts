import { BoundedLruCache } from "./bounded-cache.ts";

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
  private readonly cache: BoundedLruCache<string, T>;

  constructor(options: EphemeralTicketStoreOptions<T>) {
    this.cache = new BoundedLruCache<string, T>({
      ttlMs: options.ttlMs,
      maxEntries: options.maxEntries,
      pruneThrottleMs: options.pruneThrottleMs ?? 60_000,
      now: options.now,
      onEvict: options.onEvict,
    });
  }

  get size(): number {
    return this.cache.size;
  }

  prune(force = false, nowMs?: number): void {
    this.cache.prune(force, nowMs);
  }

  set(key: string, value: T, ttlMsOverride?: number): { readonly expiresAtMs: number } {
    return this.cache.set(key, value, ttlMsOverride);
  }

  get(key: string, options?: { readonly touchLru?: boolean | undefined }): T | undefined {
    return this.cache.get(key, { touchLru: options?.touchLru ?? false });
  }

  take(key: string): T | undefined {
    return this.cache.take(key);
  }

  delete(key: string): boolean {
    return this.cache.delete(key);
  }
}
