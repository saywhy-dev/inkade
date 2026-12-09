import { describe, expect, test } from "bun:test";
import { asUserId, type WorkspaceId } from "@inkade/core";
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
      status: "pending",
    };
    this.rows.set(key, record);
    return Promise.resolve({ claimed: true, record });
  }

  complete(input: CompleteIdempotencyKeyInput): Promise<void> {
    const key = scopeKey(input);
    const existing = this.rows.get(key);
    if (!existing) return Promise.resolve();
    this.rows.set(key, { ...existing, status: "completed", resourceId: input.resourceId, responseJson: input.responseJson });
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
});
