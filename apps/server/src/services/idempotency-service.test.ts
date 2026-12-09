import { describe, expect, test } from "bun:test";
import { asUserId, type WorkspaceId } from "@inkade/core";
import { createSqliteDatabase, createSqliteRepositories } from "@inkade/db";
import type {
  ClaimIdempotencyKeyInput,
  ClaimIdempotencyKeyResult,
  CompleteIdempotencyKeyInput,
  IdempotencyKeyRecord,
  IdempotencyRepo,
  IdempotencyScope,
} from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  computeRequestHash,
  DEFAULT_IDEMPOTENCY_TTL_MS,
  IdempotencyService,
  readIdempotencyKey,
  resolvePrincipalId,
} from "./idempotency-service.ts";

const workspaceId = "ws_default" as WorkspaceId;
const principal: Principal = {
  kind: "user",
  userId: asUserId("usr_test"),
  workspaceId,
  workspaceRole: "owner",
  scope: { spaceIds: [], includeDescendants: false, tagAllowlist: [], allowedKinds: [], permission: "write", denyHardDelete: false },
  actorType: "human",
  actorId: asUserId("usr_test"),
};

function scopeKey(scope: IdempotencyScope): string {
  return `${scope.workspaceId}|${scope.principalId}|${scope.scope}|${scope.key}`;
}

class MemoryIdempotencyRepo implements IdempotencyRepo {
  readonly rows = new Map<string, IdempotencyKeyRecord>();
  claimCount = 0;

  find(scope: IdempotencyScope): Promise<IdempotencyKeyRecord | null> {
    return Promise.resolve(this.rows.get(scopeKey(scope)) ?? null);
  }

  claim(input: ClaimIdempotencyKeyInput): Promise<ClaimIdempotencyKeyResult> {
    this.claimCount += 1;
    const key = scopeKey(input);
    const existing = this.rows.get(key);
    if (existing) return Promise.resolve({ claimed: false, record: existing });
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
    this.rows.set(key, {
      ...existing,
      status: "completed",
      resourceId: input.resourceId,
      responseJson: input.responseJson,
      requestHash: input.requestHash,
    });
    return Promise.resolve();
  }

  release(scope: IdempotencyScope): Promise<void> {
    this.rows.delete(scopeKey(scope));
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
    const service = new IdempotencyService(repo);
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
    const service = new IdempotencyService(repo);
    const createCalls = { count: 0 };

    await service.run(makeRequest(repo, "draft_key_alpha_1", createCalls));
    await service.run(makeRequest(repo, "draft_key_bravo_2", createCalls));

    expect(createCalls.count).toBe(2);
    expect(repo.rows.size).toBe(2);
  });

  test("a failed create releases the claim so the next retry can succeed", async () => {
    const repo = new MemoryIdempotencyRepo();
    const service = new IdempotencyService(repo);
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
    const service = new IdempotencyService(repo);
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
    });
    expect(createCalls.count).toBe(1);
  });

  test("two independent services sharing one SQLite never double-create a pending key", async () => {
    const bundle = createSqliteDatabase(":memory:");
    try {
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      const firstService = new IdempotencyService(repos.idempotency);
      const secondService = new IdempotencyService(
        createSqliteRepositories(bundle.sqlite, bundle.db).idempotency,
      );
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
    const service = new IdempotencyService(repo);
    await repo.claim({
      workspaceId: principal.workspaceId,
      principalId: resolvePrincipalId(principal),
      scope: "create_document",
      key: "draft_stuck_key_123",
      id: "idem_stuck",
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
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
    });
    expect(attempts).toBe(0);
  });
});
