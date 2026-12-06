import { InkadeError, type InkadeErrorCode } from "@inkade/core";

export interface SlidingWindowRateLimiterOptions {
  readonly maxRequests: number;
  readonly windowMs: number;
  readonly maxKeys?: number | undefined;
  readonly pruneIntervalMs?: number | undefined;
  readonly now?: (() => number) | undefined;
  readonly message?: string | undefined;
  readonly errorCode?: InkadeErrorCode | undefined;
}

const DEFAULT_MAX_KEYS = 2_000;

/**
 * Bounded per-key sliding-window rate limiter shared across server security gates.
 * Evicts expired buckets periodically and bounds total key count to prevent unbounded memory growth.
 */
export class SlidingWindowRateLimiter {
  private readonly hitsByKey = new Map<string, number[]>();
  private maxRequests: number;
  private windowMs: number;
  private readonly maxKeys: number;
  private readonly pruneIntervalMs: number;
  private now: () => number;
  private readonly message: string;
  private readonly errorCode: InkadeErrorCode;
  private lastPruneAtMs = 0;

  constructor(options: SlidingWindowRateLimiterOptions) {
    this.maxRequests = Math.max(1, options.maxRequests);
    this.windowMs = Math.max(100, options.windowMs);
    this.maxKeys = Math.max(1, options.maxKeys ?? DEFAULT_MAX_KEYS);
    this.pruneIntervalMs = Math.max(1_000, options.pruneIntervalMs ?? this.windowMs);
    this.now = options.now ?? (() => Date.now());
    this.message = options.message ?? "Rate limit exceeded. Please wait before retrying.";
    this.errorCode = options.errorCode ?? "RATE_LIMITED";
  }

  get size(): number {
    return this.hitsByKey.size;
  }

  configure(options: {
    readonly maxRequests?: number | undefined;
    readonly windowMs?: number | undefined;
    readonly now?: (() => number) | undefined;
  }): void {
    if (options.maxRequests !== undefined) {
      this.maxRequests = Math.max(1, options.maxRequests);
    }
    if (options.windowMs !== undefined) {
      this.windowMs = Math.max(100, options.windowMs);
    }
    if (options.now !== undefined) {
      this.now = options.now;
    }
    this.hitsByKey.clear();
    this.lastPruneAtMs = 0;
  }

  clear(): void {
    this.hitsByKey.clear();
    this.lastPruneAtMs = 0;
  }

  private pruneExpired(nowMs: number, force = false): void {
    if (!force && nowMs - this.lastPruneAtMs < this.pruneIntervalMs) {
      return;
    }
    this.lastPruneAtMs = nowMs;
    const cutoff = nowMs - this.windowMs;
    for (const [k, timestamps] of this.hitsByKey) {
      const active = timestamps.filter((ts) => ts >= cutoff);
      if (active.length === 0) {
        this.hitsByKey.delete(k);
      } else if (active.length !== timestamps.length) {
        this.hitsByKey.set(k, active);
      }
    }
  }

  private evictIfOverCapacity(nowMs: number): void {
    if (this.hitsByKey.size <= this.maxKeys) {
      return;
    }
    this.pruneExpired(nowMs, true);
    while (this.hitsByKey.size > this.maxKeys) {
      const oldestKey = this.hitsByKey.keys().next().value;
      if (oldestKey === undefined) break;
      this.hitsByKey.delete(oldestKey);
    }
  }

  private setBucket(key: string, timestamps: number[], nowMs: number): void {
    // Refresh insertion order so active keys survive capacity eviction.
    this.hitsByKey.delete(key);
    this.hitsByKey.set(key, timestamps);
    this.evictIfOverCapacity(nowMs);
  }

  /**
   * Returns the number of non-expired hits currently recorded for `key`.
   */
  count(key: string, nowMs: number = this.now()): number {
    this.pruneExpired(nowMs);
    const entries = this.hitsByKey.get(key);
    if (!entries || entries.length === 0) return 0;
    const cutoff = nowMs - this.windowMs;
    const recent = entries.filter((ts) => ts >= cutoff);
    if (recent.length === 0) {
      this.hitsByKey.delete(key);
      return 0;
    }
    if (recent.length !== entries.length) {
      this.hitsByKey.set(key, recent);
    }
    return recent.length;
  }

  /**
   * Records a hit for `key` without checking the limit (used when callers enforce hybrid memory+DB checks).
   */
  record(key: string, nowMs: number = this.now()): void {
    this.pruneExpired(nowMs);
    const cutoff = nowMs - this.windowMs;
    const recent = (this.hitsByKey.get(key) ?? []).filter((ts) => ts >= cutoff);
    recent.push(nowMs);
    this.setBucket(key, recent, nowMs);
  }

  /**
   * Checks whether `key` is within `maxRequests` for the sliding window and records the hit.
   * Throws `InkadeError` when the limit is exceeded.
   */
  consume(key: string, nowMs: number = this.now()): void {
    this.pruneExpired(nowMs);
    const cutoff = nowMs - this.windowMs;
    const recent = (this.hitsByKey.get(key) ?? []).filter((ts) => ts >= cutoff);

    if (recent.length >= this.maxRequests) {
      this.setBucket(key, recent, nowMs);
      throw new InkadeError(this.errorCode, this.message, {
        limit: this.maxRequests,
        windowMs: this.windowMs,
      });
    }

    recent.push(nowMs);
    this.setBucket(key, recent, nowMs);
  }
}
