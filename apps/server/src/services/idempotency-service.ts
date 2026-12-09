import { InkadeError } from "@inkade/core";
import type { IdempotencyRepo } from "@inkade/db";
import type { Principal } from "../types.ts";

/** Canonical request header carrying a client-generated idempotency key. */
export const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
/** Tolerated alias used by clients that prefix their own headers. */
export const IDEMPOTENCY_KEY_ALIAS_HEADER = "x-inkade-idempotency-key";
/** Dedupe window for a replayed create. Long enough to cover refresh/retry storms and offline replay. */
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
const MIN_IDEMPOTENCY_KEY_LENGTH = 8;
const SAFE_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_:.~-]+$/;

/**
 * Reads and validates a client idempotency key from request headers.
 * Returns `null` when absent (callers then behave exactly as before) and throws `VALIDATION_ERROR`
 * when present but malformed, so a broken key can never silently degrade into non-idempotent writes.
 */
function parseStoredResponse(raw: string | null): unknown {
  if (!raw) return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    // intentional-fallback: a truncated/tampered cached response is treated as a cache miss so
    // the request is recomputed under the normal idempotency ledger (never a non-idempotent write).
    return undefined;
  }
}

/** Stable per-principal identity used to scope the dedupe ledger (token id or user id). */
export function resolvePrincipalId(principal: Principal): string {
  return principal.actorId;
}

export function readIdempotencyKey(headers: Headers): string | null {
  const raw =
    headers.get(IDEMPOTENCY_KEY_HEADER) ??
    headers.get(IDEMPOTENCY_KEY_ALIAS_HEADER) ??
    null;
  if (raw === null) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  if (
    trimmed.length < MIN_IDEMPOTENCY_KEY_LENGTH ||
    trimmed.length > MAX_IDEMPOTENCY_KEY_LENGTH ||
    !SAFE_IDEMPOTENCY_KEY_RE.test(trimmed)
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid Idempotency-Key header: expected ${MIN_IDEMPOTENCY_KEY_LENGTH}-${MAX_IDEMPOTENCY_KEY_LENGTH} characters of [A-Za-z0-9_:.~-]`,
    );
  }
  return trimmed;
}

export interface IdempotentCreateOutcome<T> {
  readonly value: T | null;
  readonly replayed: boolean;
  /** Exact body of the first successful attempt, replayed verbatim when available. */
  readonly replayResponse: unknown;
}

export interface IdempotentCreateRequest<T> {
  readonly principal: Principal;
  readonly scope: string;
  readonly key: string;
  readonly ttlMs?: number | undefined;
  /** Optional fallback for legacy ledger rows that have no stored response body. */
  readonly replay?: ((resourceId: string) => Promise<T | null>) | undefined;
  /** Serializes the successful response body for byte-identical replays. Defaults to the resource id. */
  readonly serializeResponse?: ((value: T) => unknown) | undefined;
  /** Performs the actual create and reports the stable resource id for future replays. */
  readonly create: () => Promise<{ readonly value: T; readonly resourceId: string }>;
}

/**
 * Server-side idempotency layer for create-style write entries.
 *
 * Same `(workspace, principal, scope, key)` in the TTL window returns the resource created by the
 * first attempt instead of creating another one. Concurrent calls with the same key are serialized
 * in-process and additionally claimed atomically in SQLite, so a slow/lossy network that retries a
 * create (keepalive on unload, offline queue replay, user refresh) can only ever produce one row.
 */
export class IdempotencyService {
  private readonly queues = new Map<string, Promise<void>>();

  constructor(private readonly repo: IdempotencyRepo) {}

  private serialize<T>(queueKey: string, run: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(queueKey) ?? Promise.resolve();
    const next = previous.then(run, run);
    const tail = next.then(
      () => undefined,
      () => undefined,
    );
    this.queues.set(queueKey, tail);
    void tail
      .then(() => {
        if (this.queues.get(queueKey) === tail) this.queues.delete(queueKey);
      })
      .catch(() => undefined);
    return next;
  }

  async run<T>(request: IdempotentCreateRequest<T>): Promise<IdempotentCreateOutcome<T>> {
    const { principal, scope, key } = request;
    const queueKey = `${principal.workspaceId}\u0000${resolvePrincipalId(principal)}\u0000${scope}\u0000${key}`;
    return this.serialize(queueKey, () => this.runExclusive(request));
  }

  private async runExclusive<T>(
    request: IdempotentCreateRequest<T>,
  ): Promise<IdempotentCreateOutcome<T>> {
    const { principal, scope, key } = request;
    const ttlMs = request.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    const now = new Date();
    const nowIso = now.toISOString();
    const expiresAt = new Date(now.getTime() + ttlMs).toISOString();
    const base = {
      workspaceId: principal.workspaceId,
      principalId: resolvePrincipalId(principal),
      scope,
      key,
    };

    // Opportunistic GC keeps the ledger bounded without a dedicated scheduler.
    await this.repo.purgeExpired(nowIso).catch(() => 0);

    const existing = await this.repo.find(base);
    if (existing && existing.status === "completed" && existing.resourceId) {
      const storedResponse = parseStoredResponse(existing.responseJson);
      if (storedResponse !== undefined) {
        return { value: null, replayed: true, replayResponse: storedResponse };
      }
      if (request.replay) {
        const replayed = await request.replay(existing.resourceId);
        if (replayed !== null) {
          return { value: replayed, replayed: true, replayResponse: undefined };
        }
      }
      // Resource is gone (hard-deleted): fall through and rebuild it under the same key.
    }

    const claim = await this.repo.claim({
      ...base,
      id: `idem_${crypto.randomUUID()}`,
      createdAt: nowIso,
      expiresAt,
    });
    if (!claim.claimed && claim.record.status === "completed" && claim.record.resourceId) {
      const storedResponse = parseStoredResponse(claim.record.responseJson);
      if (storedResponse !== undefined) {
        return { value: null, replayed: true, replayResponse: storedResponse };
      }
      if (request.replay) {
        const replayed = await request.replay(claim.record.resourceId);
        if (replayed !== null) {
          return { value: replayed, replayed: true, replayResponse: undefined };
        }
      }
    }

    try {
      const created = await request.create();
      await this.repo.complete({
        ...base,
        resourceId: created.resourceId,
        responseJson: JSON.stringify(
          request.serializeResponse ? request.serializeResponse(created.value) : { resourceId: created.resourceId },
        ),
      });
      return { value: created.value, replayed: false, replayResponse: undefined };
    } catch (error) {
      await this.repo.release(base).catch(() => undefined);
      throw error;
    }
  }
}
