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

/** Credential-verifying `/api/auth/*` requests allowed per client key and window. */
export const DEFAULT_AUTH_BRUTE_FORCE_MAX_REQUESTS = 20;
export const DEFAULT_AUTH_BRUTE_FORCE_WINDOW_MS = 60_000;

/** API-token mint/rotate/revoke requests allowed per principal and window. */
export const DEFAULT_TOKEN_MUTATION_MAX_REQUESTS = 120;
export const DEFAULT_TOKEN_MUTATION_WINDOW_MS = 60_000;

/** Credential-verifying Better Auth sub-paths that must be brute-force limited. */
const CREDENTIAL_AUTH_PATH_SEGMENTS: ReadonlySet<string> = new Set([
  "sign-in",
  "sign-up",
  "reset-password",
  "forget-password",
  "request-password-reset",
  "send-verification-email",
  "verify-email",
  "two-factor",
]);

/**
 * True when `path` is a Better Auth endpoint that verifies a secret (password / OTP / reset token)
 * and therefore needs online brute-force protection.
 */
export function isCredentialAuthPath(path: string): boolean {
  const segments = path.split("/").filter((segment) => segment.length > 0);
  const authIndex = segments.indexOf("auth");
  if (authIndex < 0 || segments[authIndex - 1] !== "api") return false;
  const endpoint = segments[authIndex + 1];
  return endpoint !== undefined && CREDENTIAL_AUTH_PATH_SEGMENTS.has(endpoint);
}

/**
 * Reads a positive integer limit override from the environment, falling back to `fallback`.
 */
export function resolveRateLimitEnvOverride(
  envName: string,
  fallback: number,
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const raw = env[envName];
  if (raw === undefined) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

const requestPeerIps = new WeakMap<Request, string>();

/** Number of reverse proxies in front of the server that append to `X-Forwarded-For`. */
export const DEFAULT_TRUSTED_PROXY_HOPS = 1;
const MAX_TRUSTED_PROXY_HOPS = 16;

/** Records the authenticated socket/peer address supplied by the HTTP runtime for a request. */
export function recordRequestPeerIp(req: Request, ip: string): void {
  const trimmed = ip.trim();
  if (trimmed.length > 0) requestPeerIps.set(req, trimmed);
}

/**
 * Reads the trusted-proxy hop count (`INKADE_TRUSTED_PROXY_HOPS`, default `1`).
 * The value is clamped so a misconfiguration can never select an attacker-controlled segment.
 */
export function resolveTrustedProxyHops(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const raw = env.INKADE_TRUSTED_PROXY_HOPS;
  if (raw === undefined) return DEFAULT_TRUSTED_PROXY_HOPS;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed < 1) return DEFAULT_TRUSTED_PROXY_HOPS;
  return Math.min(parsed, MAX_TRUSTED_PROXY_HOPS);
}

/**
 * Picks the real client address out of an `X-Forwarded-For` chain by counting trusted proxy hops
 * **from the right**. Append-mode proxies keep the client-supplied prefix untouched, so the
 * left-most segment is attacker-controlled and must never be used as a rate-limit key.
 */
export function selectForwardedClientIp(
  forwardedFor: string | null | undefined,
  trustedHops: number = DEFAULT_TRUSTED_PROXY_HOPS,
): string | undefined {
  const parts = (forwardedFor ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length === 0) return undefined;
  const hops = Number.isFinite(trustedHops) && trustedHops >= 1 ? Math.floor(trustedHops) : 1;
  const index = Math.max(0, parts.length - hops);
  const candidate = parts[index];
  if (!candidate || candidate.length > 64) return undefined;
  // Only plausible address literals may key a bucket; anything else fails closed to the peer key.
  if (!/^[0-9a-fA-F:.\[\]]+$/.test(candidate)) return undefined;
  return candidate;
}

/**
 * Derives a stable per-client rate-limit key. Forwarded headers are consulted only when the
 * deployment explicitly trusts a proxy; the address is then selected by trusted hop count from
 * the right, so rotating the client-supplied `X-Forwarded-For` prefix cannot mint fresh buckets.
 */
export function resolveRateLimitClientKey(
  req: Request,
  fallback = "anonymous",
  trustProxy = false,
  trustedProxyHops: number = DEFAULT_TRUSTED_PROXY_HOPS,
): string {
  if (trustProxy) {
    const forwardedClientIp = selectForwardedClientIp(
      req.headers.get("x-forwarded-for"),
      trustedProxyHops,
    );
    if (forwardedClientIp) return forwardedClientIp;
    const realIp = req.headers.get("x-real-ip")?.trim();
    if (realIp && /^[0-9a-fA-F:.\[\]]+$/.test(realIp) && realIp.length <= 64) return realIp;
  }
  const peer = requestPeerIps.get(req);
  if (peer) return `peer:${peer}`;
  return fallback;
}

/**
 * True when rate limiting has been explicitly disabled (test/E2E escape hatch).
 */
export function isRateLimitDisabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env.INKADE_RATE_LIMIT_DISABLED === "true";
}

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
