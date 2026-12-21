import { createHash } from "node:crypto";
import { ignoreExpectedError, InkadeError } from "@inkade/core";
import { IDEMPOTENCY_KEY_STATUSES, type InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";

/**
 * Dedupe-ledger scope key, derived from the kernel store so the service owns no mirrored port type.
 */
type IdempotencyScope = Parameters<InkadeDbKernel["syncAudit"]["find"]>[0];
/** One claimed ledger row as the store returns it. */
type IdempotencyKeyRecord = Awaited<ReturnType<InkadeDbKernel["syncAudit"]["find"]>>;

/** Canonical request header carrying a client-generated idempotency key. */
const IDEMPOTENCY_KEY_HEADER = "idempotency-key";
/** Tolerated alias used by clients that prefix their own headers. */
const IDEMPOTENCY_KEY_ALIAS_HEADER = "x-inkade-idempotency-key";
/** Dedupe window for a replayed create. Long enough to cover refresh/retry storms and offline replay. */
export const DEFAULT_IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1_000;
/**
 * Short lease owned by an in-flight claim. A crashed process that leaves a `pending` row behind is
 * reclaimed after this window instead of blocking the key for the full 24h dedupe TTL.
 */
const DEFAULT_IDEMPOTENCY_PENDING_LEASE_MS = 45 * 1_000;
const MAX_IDEMPOTENCY_KEY_LENGTH = 200;
const MIN_IDEMPOTENCY_KEY_LENGTH = 8;
const SAFE_IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9_:.~-]+$/;
/** Total wait budget for a pending key claimed by another server instance. */
const PENDING_POLL_DELAYS_MS = [25, 50, 100, 200, 400, 600, 600] as const;

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      sorted[key] = canonicalize(record[key]);
    }
    return sorted;
  }
  return value;
}

/**
 * Deterministic SHA-256 of a request payload with recursively sorted object keys. A key reused
 * with a different payload must never replay a response created for the original request.
 */
export function computeRequestHash(payload: unknown): string {
  return createHash("sha256")
    .update(JSON.stringify(canonicalize(payload) ?? null))
    .digest("hex");
}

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
  /** Canonical SHA-256 of the request payload; recorded on the claim and checked on replay. */
  readonly requestHash?: string | undefined;
  readonly ttlMs?: number | undefined;
  /** Overrides the crash-recovery lease for this claim (default 45s). */
  readonly pendingLeaseMs?: number | undefined;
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
 * A pending claim owned by another process is polled until completion or fail-closed rejection; it
 * is never treated as a cache miss.
 */
export class IdempotencyService {
  private readonly queues = new Map<string, Promise<void>>();
  private readonly pendingLeaseMs: number;
  private readonly logger: Pick<ServerLogger, "warn" | "debug"> | undefined;

  constructor(
    private readonly kernel: Pick<InkadeDbKernel, "syncAudit">,
    options?: {
      readonly pendingLeaseMs?: number | undefined;
      readonly logger?: Pick<ServerLogger, "warn" | "debug"> | undefined;
    },
  ) {
    this.pendingLeaseMs = options?.pendingLeaseMs ?? DEFAULT_IDEMPOTENCY_PENDING_LEASE_MS;
    this.logger = options?.logger;
  }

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

  private baseScope<T>(request: IdempotentCreateRequest<T>): IdempotencyScope {
    const { principal, scope, key } = request;
    return {
      workspaceId: principal.workspaceId,
      principalId: resolvePrincipalId(principal),
      scope,
      key,
    };
  }

  private async replayCompleted<T>(
    record: IdempotencyKeyRecord,
    request: IdempotentCreateRequest<T>,
  ): Promise<IdempotentCreateOutcome<T> | null> {
    if (record === null) return null;
    if (
      request.requestHash !== undefined &&
      record.requestHash !== null &&
      record.requestHash !== request.requestHash
    ) {
      throw new InkadeError(
        "CONFLICT",
        "Idempotency-Key reused with different request payload",
        { reason: "idempotency_payload_mismatch" },
      );
    }
    const storedResponse = parseStoredResponse(record.responseJson);
    if (storedResponse !== undefined) {
      return { value: null, replayed: true, replayResponse: storedResponse };
    }
    if (request.replay && record.resourceId) {
      const replayed = await request.replay(record.resourceId);
      if (replayed !== null) {
        return { value: replayed, replayed: true, replayResponse: undefined };
      }
    }
    return null;
  }

  private async waitForPending<T>(
    scope: IdempotencyScope,
    request: IdempotentCreateRequest<T>,
  ): Promise<IdempotentCreateOutcome<T> | null> {
    for (const delay of PENDING_POLL_DELAYS_MS) {
      await new Promise((resolve) => setTimeout(resolve, delay));
      const current = await this.kernel.syncAudit.find(scope);
      if (current === null) return null;
      if (current.status === IDEMPOTENCY_KEY_STATUSES.byKey.Completed) {
        const replayed = await this.replayCompleted(current, request);
        if (replayed) return replayed;
        throw new InkadeError(
          "CONFLICT",
          "Idempotency request completed but its resource is no longer available",
          { reason: "idempotency_resource_unavailable" },
        );
      }
    }
    throw new InkadeError(
      "CONFLICT",
      "Idempotency request is already in progress",
      { reason: "idempotency_in_progress" },
    );
  }

  private async runExclusive<T>(
    request: IdempotentCreateRequest<T>,
  ): Promise<IdempotentCreateOutcome<T>> {
    const base = this.baseScope(request);
    const ttlMs = request.ttlMs ?? DEFAULT_IDEMPOTENCY_TTL_MS;
    const leaseMs = request.pendingLeaseMs ?? this.pendingLeaseMs;
    const now = new Date();
    const nowIso = now.toISOString();

    const makeClaimInput = () => {
      const claimNow = new Date();
      return {
        ...base,
        requestHash: request.requestHash ?? "",
        id: `idem_${crypto.randomUUID()}`,
        createdAt: claimNow.toISOString(),
        expiresAt: new Date(claimNow.getTime() + ttlMs).toISOString(),
        pendingExpiresAt: new Date(claimNow.getTime() + leaseMs).toISOString(),
        claimToken: crypto.randomUUID(),
        staleBeforeIso: new Date(claimNow.getTime() - leaseMs).toISOString(),
      };
    };

    // Opportunistic GC keeps the ledger bounded without a dedicated scheduler.
    await this.kernel.syncAudit.purgeExpired(nowIso).catch((err: unknown) => {
      this.logger?.debug({ err, nowIso }, "Opportunistic idempotency expired-row purge failed");
      ignoreExpectedError(err, "cleanup_best_effort");
      return 0;
    });

    const existing = await this.kernel.syncAudit.find(base);
    if (existing?.status === IDEMPOTENCY_KEY_STATUSES.byKey.Completed) {
      const replayed = await this.replayCompleted(existing, request);
      if (replayed) return replayed;
      throw new InkadeError(
        "CONFLICT",
        "Idempotency request completed but its resource is no longer available",
        { reason: "idempotency_resource_unavailable" },
      );
    }

    let claimInput = makeClaimInput();
    let claim = await this.kernel.syncAudit.claim(claimInput);
    if (!claim.claimed) {
      if (claim.record.status === IDEMPOTENCY_KEY_STATUSES.byKey.Completed) {
        const replayed = await this.replayCompleted(claim.record, request);
        if (replayed) return replayed;
        throw new InkadeError(
          "CONFLICT",
          "Idempotency request completed but its resource is no longer available",
          { reason: "idempotency_resource_unavailable" },
        );
      }
      // A pending row belongs to another server instance: wait for it instead of creating.
      const settled = await this.waitForPending(base, request);
      if (settled) return settled;
      // The other attempt failed and released its claim: retry exactly once with a fresh owner.
      claimInput = makeClaimInput();
      claim = await this.kernel.syncAudit.claim(claimInput);
      if (!claim.claimed) {
        if (claim.record.status === IDEMPOTENCY_KEY_STATUSES.byKey.Completed) {
          const replayed = await this.replayCompleted(claim.record, request);
          if (replayed) return replayed;
        }
        throw new InkadeError(
      "CONFLICT",
      "Idempotency request is already in progress",
      { reason: "idempotency_in_progress" },
    );
      }
    }

    try {
      const created = await request.create();
      await this.kernel.syncAudit.complete({
        ...base,
        requestHash: claimInput.requestHash,
        claimToken: claimInput.claimToken,
        resourceId: created.resourceId,
        responseJson: JSON.stringify(
          request.serializeResponse ? request.serializeResponse(created.value) : { resourceId: created.resourceId },
        ),
      });
      return { value: created.value, replayed: false, replayResponse: undefined };
    } catch (error) {
      // Conditional release: never delete a row that a newer owner already reclaimed.
      try {
        await this.kernel.syncAudit.release(base, claimInput.claimToken);
      } catch (releaseError) {
        this.logger?.warn(
          {
            err: releaseError,
            workspaceId: base.workspaceId,
            principalId: base.principalId,
            scope: base.scope,
            key: base.key,
          },
          "Failed to release idempotency claim lease after error",
        );
      }
      throw error;
    }
  }
}
