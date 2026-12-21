import { describe, expect, test } from "bun:test";
import { asUserId, type WorkspaceId } from "@inkade/core";
import { createInkadeDbKernel, createSqliteDatabase, type InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  computeRequestHash,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  IdempotencyService,
  readIdempotencyKey,
  resolvePrincipalId,
} from "./idempotency-service.ts";

/** The exact `syncAudit` methods the dedupe ledger needs, taken from the kernel store surface. */
type IdempotencyStore = Pick<
  InkadeDbKernel["syncAudit"],
  "find" | "claim" | "complete" | "release" | "purgeExpired"
>;
type IdempotencyScope = Parameters<IdempotencyStore["find"]>[0];
type IdempotencyKeyRecord = NonNullable<Awaited<ReturnType<IdempotencyStore["find"]>>>;
type ClaimIdempotencyKeyInput = Parameters<IdempotencyStore["claim"]>[0];
type ClaimIdempotencyKeyResult = Awaited<ReturnType<IdempotencyStore["claim"]>>;
type CompleteIdempotencyKeyInput = Parameters<IdempotencyStore["complete"]>[0];

/**
 * Builds the narrow kernel slice `IdempotencyService` depends on around an in-memory ledger, so the
 * service under test never needs a real database but still receives the production contract.
 */
function kernelWithIdempotency(store: IdempotencyStore): Pick<InkadeDbKernel, "syncAudit"> {
  return { syncAudit: store as unknown as InkadeDbKernel["syncAudit"] };
}

const workspaceId = "ws_default" as WorkspaceId;
const principal: Principal = {
  kind: "user",
  userId: asUserId("usr_test"),
  workspaceId,
  workspaceRole: "owner",
  scope: { spaceIds: [], includeDescendants: false, tagAllowlist: [], allowedEntityTypes: [], permission: "write", denyHardDelete: false },
  actorType: "human",
  actorId: asUserId("usr_test"),
};

function scopeKey(scope: IdempotencyScope): string {
  return `${scope.workspaceId}|${scope.principalId}|${scope.scope}|${scope.key}`;
}

class MemoryIdempotencyRepo implements IdempotencyStore {
  readonly rows = new Map<string, IdempotencyKeyRecord>();
  claimCount = 0;

  find(scope: IdempotencyScope): Promise<IdempotencyKeyRecord | null> {
    return Promise.resolve(this.rows.get(scopeKey(scope)) ?? null);
  }

  claim(input: ClaimIdempotencyKeyInput): Promise<ClaimIdempotencyKeyResult> {
    this.claimCount += 1;
    const key = scopeKey(input);
    const existing = this.rows.get(key);
    if (existing) {
      if (existing.status === "completed") {
        return Promise.resolve({ claimed: false, record: existing });
      }
      const nowIso = new Date().toISOString();
      const stale =
        (existing.pendingExpiresAt !== null && existing.pendingExpiresAt < nowIso) ||
        (existing.pendingExpiresAt === null && existing.createdAt < input.staleBeforeIso);
      if (!stale) return Promise.resolve({ claimed: false, record: existing });
      const reclaimed: IdempotencyKeyRecord = {
        ...input,
        workspaceId: input.workspaceId,
        principalId: input.principalId,
        resourceId: null,
        responseJson: null,
        requestHash: input.requestHash,
        status: "pending",
      };
      this.rows.set(key, reclaimed);
      return Promise.resolve({ claimed: true, record: reclaimed });
    }
    const record: IdempotencyKeyRecord = {
      ...input,
      workspaceId: input.workspaceId,
      principalId: input.principalId,
      resourceId: null,
      responseJson: null,
      requestHash: input.requestHash,
      status: "pending",
    };
    this.rows.set(key, record);
    return Promise.resolve({ claimed: true, record });
  }

  complete(input: CompleteIdempotencyKeyInput): Promise<void> {
    const key = scopeKey(input);
    const existing = this.rows.get(key);
    if (!existing) return Promise.resolve();
    if (existing.status !== "pending" || existing.claimToken !== input.claimToken) {
      return Promise.resolve();
    }
    this.rows.set(key, {
      ...existing,
      status: "completed",
      resourceId: input.resourceId,
      responseJson: input.responseJson,
      requestHash: input.requestHash,
    });
    return Promise.resolve();
  }

  release(scope: IdempotencyScope, claimToken?: string): Promise<void> {
    const key = scopeKey(scope);
    const existing = this.rows.get(key);
    if (claimToken !== undefined && existing?.claimToken !== claimToken) {
      return Promise.resolve();
    }
    this.rows.delete(key);
    return Promise.resolve();
  }

  purgeExpired(): Promise<number> {
    return Promise.resolve(0);
  }
}

function makeRequest(repo: MemoryIdempotencyRepo, key: string, createCalls: { count: number }) {
  return {
    principal,
    scope: "create_document",
    key,
    ttlMs: DEFAULT_IDEMPOTENCY_TTL_MS,
    requestHash: computeRequestHash({ title: "same", tags: ["a", "b"] }),
    serializeResponse: (value: { document: { id: string } }) => value,
    replay: () => Promise.resolve(null),
    create: async () => {
      createCalls.count += 1;
      await new Promise((resolve) => setTimeout(resolve, 15));
      const value = { document: { id: `doc_${createCalls.count}` } };
      return { value, resourceId: value.document.id };
    },
  };
}

describe("IdempotencyService", () => {
  test("concurrent calls with the same key create exactly one resource and replay its body", async () => {
    const repo = new MemoryIdempotencyRepo();
    const service = new IdempotencyService(kernelWithIdempotency(repo));
    const createCalls = { count: 0 };
    const request = makeRequest(repo, "draft_same_key_123", createCalls);

    const [first, second, third] = await Promise.all([
      service.run(request),
      service.run(request),
      service.run(request),
    ]);

    expect(createCalls.count).toBe(1);
    expect(first.replayed).toBe(false);
    expect(second.replayed).toBe(true);
    expect(third.replayed).toBe(true);
    expect(second.replayResponse).toEqual({ document: { id: "doc_1" } });
    expect(third.replayResponse).toEqual(second.replayResponse);
  });

  test("different keys create different resources", async () => {
    const repo = new MemoryIdempotencyRepo();
    const service = new IdempotencyService(kernelWithIdempotency(repo));
    const createCalls = { count: 0 };

    await service.run(makeRequest(repo, "draft_key_alpha_1", createCalls));
    await service.run(makeRequest(repo, "draft_key_bravo_2", createCalls));

    expect(createCalls.count).toBe(2);
    expect(repo.rows.size).toBe(2);
  });

  test("a failed create releases the claim so the next retry can succeed", async () => {
    const repo = new MemoryIdempotencyRepo();
    const service = new IdempotencyService(kernelWithIdempotency(repo));
    let attempts = 0;
    const request = {
      principal,
      scope: "create_document",
      key: "draft_retry_key_9",
      replay: () => Promise.resolve(null),
      create: () => {
        attempts += 1;
        if (attempts === 1) return Promise.reject(new Error("network dropped"));
        const value = { document: { id: "doc_recovered" } };
        return Promise.resolve({ value, resourceId: value.document.id });
      },
    };

    let caught: unknown = null;
    try {
      await service.run(request);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(Error);
    expect(repo.rows.size).toBe(0);
    const outcome = await service.run(request);
    expect(outcome.value?.document.id).toBe("doc_recovered");
    expect(attempts).toBe(2);
  });

  test("readIdempotencyKey accepts canonical keys and rejects malformed ones", () => {
    expect(readIdempotencyKey(new Headers())).toBeNull();
    expect(readIdempotencyKey(new Headers({ "Idempotency-Key": "draft_abc_123" }))).toBe(
      "draft_abc_123",
    );
    expect(
      readIdempotencyKey(new Headers({ "X-Inkade-Idempotency-Key": "offline_abc_123" })),
    ).toBe("offline_abc_123");
    expect(() => readIdempotencyKey(new Headers({ "Idempotency-Key": "short" }))).toThrow();
    expect(() =>
      readIdempotencyKey(new Headers({ "Idempotency-Key": "has spaces here" })),
    ).toThrow();
    expect(resolvePrincipalId(principal)).toBe("usr_test");
  });

  test("request hash is deterministic across object key order and sensitive to payload", () => {
    const first = computeRequestHash({ title: "A", tags: ["x", "y"], nested: { a: 1, b: 2 } });
    const reordered = computeRequestHash({ nested: { b: 2, a: 1 }, tags: ["x", "y"], title: "A" });
    const changed = computeRequestHash({ title: "B", tags: ["x", "y"], nested: { a: 1, b: 2 } });
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(reordered).toBe(first);
    expect(changed).not.toBe(first);
  });

  test("reusing a completed key with a different payload fails closed with CONFLICT", async () => {
    const repo = new MemoryIdempotencyRepo();
    const service = new IdempotencyService(kernelWithIdempotency(repo));
    const createCalls = { count: 0 };
    const first = makeRequest(repo, "draft_conflict_key_1", createCalls);
    await service.run(first);

    let caught: unknown = null;
    try {
      await service.run({
        ...makeRequest(repo, "draft_conflict_key_1", createCalls),
        requestHash: computeRequestHash({ title: "different payload" }),
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "CONFLICT",
      message: "Idempotency-Key reused with different request payload",
      details: { reason: "idempotency_payload_mismatch" },
    });
    expect(createCalls.count).toBe(1);
  });

  test("two independent services sharing one SQLite never double-create a pending key", async () => {
    const bundle = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
      const firstService = new IdempotencyService({ syncAudit: kernel.syncAudit });
      const secondService = new IdempotencyService({
        syncAudit: createInkadeDbKernel(bundle.sqlite, bundle.db).syncAudit,
      });
      const requestHash = computeRequestHash({ title: "cross instance", tags: ["a"] });
      const createCalls = { count: 0 };
      const makeSqliteRequest = (delayMs: number) => ({
        principal,
        scope: "create_document",
        key: "cross_instance_key_123",
        requestHash,
        serializeResponse: (value: { document: { id: string } }) => value,
        replay: () => Promise.resolve(null),
        create: async () => {
          createCalls.count += 1;
          await new Promise((resolve) => setTimeout(resolve, delayMs));
          const value = { document: { id: `doc_${createCalls.count}` } };
          return { value, resourceId: value.document.id };
        },
      });

      const [first, second] = await Promise.all([
        firstService.run(makeSqliteRequest(220)),
        secondService.run(makeSqliteRequest(0)),
      ]);

      expect(createCalls.count).toBe(1);
      expect(first.value?.document.id).toBe("doc_1");
      expect(second.replayed).toBe(true);
      expect(second.replayResponse).toEqual(first.value);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("a pending row that never completes fails closed with CONFLICT instead of creating", async () => {
    const repo = new MemoryIdempotencyRepo();
    const service = new IdempotencyService(kernelWithIdempotency(repo));
    const stuckNow = new Date();
    await repo.claim({
      workspaceId: principal.workspaceId,
      principalId: resolvePrincipalId(principal),
      scope: "create_document",
      key: "draft_stuck_key_123",
      id: "idem_stuck",
      createdAt: stuckNow.toISOString(),
      expiresAt: new Date(stuckNow.getTime() + 60_000).toISOString(),
      pendingExpiresAt: new Date(stuckNow.getTime() + 45_000).toISOString(),
      claimToken: "claim_stuck_token",
      staleBeforeIso: new Date(stuckNow.getTime() - 45_000).toISOString(),
      requestHash: computeRequestHash({ title: "stuck" }),
    });
    let attempts = 0;
    let caught: unknown = null;
    try {
      await service.run({
        principal,
        scope: "create_document",
        key: "draft_stuck_key_123",
        requestHash: computeRequestHash({ title: "stuck" }),
        create: () => {
          attempts += 1;
          return Promise.resolve({ value: 1, resourceId: "doc_should_not_exist" });
        },
      });
    } catch (error) {
      caught = error;
    }
    expect(caught).toMatchObject({
      code: "CONFLICT",
      message: "Idempotency request is already in progress",
      details: { reason: "idempotency_in_progress" },
    });
    expect(attempts).toBe(0);
  });

  test("reclaims a stale pending claim left by a crashed process", async () => {
    const bundle = createSqliteDatabase(":memory:");
    try {
      const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
      const service = new IdempotencyService({ syncAudit: kernel.syncAudit });
      const key = "stale_pending_key_123";
      const now = Date.now();
      // A crashed owner never wrote a lease column (legacy row): created_at is the only signal.
      bundle.sqlite
        .query(
          `INSERT INTO idempotency_keys
             (id, workspace_id, principal_id, scope, key, request_hash, resource_id, response_json,
              status, created_at, expires_at)
           VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, 'pending', ?, ?)`,
        )
        .run(
          "idem_stale_crashed",
          principal.workspaceId,
          resolvePrincipalId(principal),
          "create_document",
          key,
          computeRequestHash({ title: "stale" }),
          new Date(now - 2 * 60 * 60 * 1_000).toISOString(),
          new Date(now + DEFAULT_IDEMPOTENCY_TTL_MS).toISOString(),
        );

      let createCalls = 0;
      const outcome = await service.run({
        principal,
        scope: "create_document",
        key,
        requestHash: computeRequestHash({ title: "stale" }),
        replay: () => Promise.resolve(null),
        create: () => {
          createCalls += 1;
          return Promise.resolve({ value: { id: "doc_recovered" }, resourceId: "doc_recovered" });
        },
      });

      expect(outcome.replayed).toBe(false);
      expect(createCalls).toBe(1);
      expect(outcome.value).toEqual({ id: "doc_recovered" });
    } finally {
      bundle.sqlite.close();
    }
  });

  test("a stale claim owner cannot complete after the lease is reclaimed", async () => {
    const bundle = createSqliteDatabase(":memory:");
    try {
      const repo = createInkadeDbKernel(bundle.sqlite, bundle.db).syncAudit;
      const base = {
        workspaceId: principal.workspaceId,
        principalId: resolvePrincipalId(principal),
        scope: "create_document",
        key: "fenced_claim_key_123",
        requestHash: computeRequestHash({ title: "fenced" }),
      };
      const now = Date.now();
      const first = await repo.claim({
        ...base,
        id: "idem_fenced_first",
        createdAt: new Date(now - 60 * 60 * 1_000).toISOString(),
        expiresAt: new Date(now + DEFAULT_IDEMPOTENCY_TTL_MS).toISOString(),
        pendingExpiresAt: new Date(now - 30 * 60 * 1_000).toISOString(),
        claimToken: "claim_token_first",
        staleBeforeIso: new Date(now - 45_000).toISOString(),
      });
      expect(first.claimed).toBe(true);

      const second = await repo.claim({
        ...base,
        id: "idem_fenced_second",
        createdAt: new Date(now).toISOString(),
        expiresAt: new Date(now + DEFAULT_IDEMPOTENCY_TTL_MS).toISOString(),
        pendingExpiresAt: new Date(now + 45_000).toISOString(),
        claimToken: "claim_token_second",
        staleBeforeIso: new Date(now - 45_000).toISOString(),
      });
      expect(second.claimed).toBe(true);

      let staleCompletionError: unknown = null;
      try {
        await repo.complete({
          ...base,
          claimToken: "claim_token_first",
          resourceId: "doc_zombie",
          responseJson: "{}",
        });
      } catch (error) {
        staleCompletionError = error;
      }
      expect(staleCompletionError).toBeInstanceOf(Error);

      await repo.complete({
        ...base,
        claimToken: "claim_token_second",
        resourceId: "doc_live",
        responseJson: "{}",
      });
      expect((await repo.find(base))?.resourceId).toBe("doc_live");
    } finally {
      bundle.sqlite.close();
    }
  });

  test("logs warn on release failure (preserving original error) and debug on purgeExpired failure", async () => {
    const repo = new MemoryIdempotencyRepo();
    const warnings: Array<{ obj: unknown; msg?: string | undefined }> = [];
    const debugs: Array<{ obj: unknown; msg?: string | undefined }> = [];
    const logger = {
      warn: (obj: unknown, msg?: string) => {
        warnings.push({ obj, msg });
      },
      debug: (obj: unknown, msg?: string) => {
        debugs.push({ obj, msg });
      },
    };
    const originalError = new Error("create exploded");
    const releaseError = new Error("release lock timeout");
    const purgeError = new Error("sqlite busy during gc");
    const faultyStore: IdempotencyStore = {
      find: (scope) => repo.find(scope),
      claim: (input) => repo.claim(input),
      complete: (input) => repo.complete(input),
      release: () => Promise.reject(releaseError),
      purgeExpired: () => Promise.reject(purgeError),
    };
    const service = new IdempotencyService(kernelWithIdempotency(faultyStore), { logger });

    let caught: unknown = null;
    try {
      await service.run({
        principal,
        scope: "create_document",
        key: "draft_release_warn_1",
        create: () => Promise.reject(originalError),
      });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBe(originalError);
    expect(debugs).toHaveLength(1);
    expect(debugs[0]?.msg).toContain("Opportunistic idempotency expired-row purge failed");
    expect(warnings).toHaveLength(1);
    expect(warnings[0]?.msg).toContain("Failed to release idempotency claim lease");
    expect((warnings[0]?.obj as { err?: unknown }).err).toBe(releaseError);
  });
});
