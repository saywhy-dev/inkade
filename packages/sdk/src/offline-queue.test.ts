import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import { InkadeClient } from "./client.ts";
import type { FetchLike } from "./http-transport.ts";
import {
  DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS,
  DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS,
  discardDeadLetterMutation,
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  formatDeadLetterAsMarkdown,
  isDeadLetterOfflineMutation,
  isEvictedOfflineMutation,
  isPendingOfflineMutation,
  isRetryWaitOfflineMutation,
  listDeadLetterMutations,
  listEvictedMutations,
  MemoryOfflineCacheBackend,
  retryDeadLetterMutation,
  type OfflineQueuedMutation,
} from "./offline-queue.ts";

function makeDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    id: asDocumentId("doc_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    title: "Doc",
    slug: "doc",
    dailyDate: null,
    contentMarkdown: "Server copy",
    contentText: "Server copy",
    excerpt: "Server copy",
    tags: [],
    version: 3,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

describe("packages/sdk offline-queue SZ-07 tiered retry & dead-letter protection", () => {
  test("401 pauses FIFO via onAuthRequired without burning retries by default, and retries when retryOnUnauthorized: true", async () => {
    const backend = new MemoryOfflineCacheBackend();
    for (let i = 1; i <= 5; i++) {
      await enqueueOfflineMutationWithCache(
        backend,
        {
          kind: "create_document",
          workspaceId: asWorkspaceId("ws_default"),
          input: {
            spaceId: asSpaceId("spc_inbox"),
            kind: "clip",
            title: `Note ${i}`,
            contentMarkdown: `User body ${i}`,
          },
        },
        `mut_${i}`,
      );
    }

    const attempted: string[] = [];
    const authPaused: string[] = [];
    const fakeFetch: FetchLike = (_input, init) => {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { title?: string }) : {};
      attempted.push(body.title ?? "unknown");
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: "UNAUTHORIZED", message: "Token expired" } }), {
          status: 401,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: fakeFetch,
    });

    const paused = await flushOfflineMutationQueue(backend, client, {
      onAuthRequired: ({ mutation }) => {
        authPaused.push(mutation.id);
      },
    });
    expect(attempted).toEqual(["Note 1"]);
    expect(authPaused).toEqual(["mut_1"]);
    expect(paused.applied).toEqual([]);
    expect(paused.remaining).toBe(5);
    expect(paused.failed).toHaveLength(1);
    expect(paused.failed[0]?.retryable).toBe(true);

    const storedAfterPause = await backend.listMutations();
    expect(storedAfterPause).toHaveLength(5);
    expect(storedAfterPause[0]?.attempts).toBe(0);
    expect(storedAfterPause[0]?.status).toBe("pending");
    expect(storedAfterPause[1]?.attempts).toBe(0);

    const retried = await flushOfflineMutationQueue(backend, client, {
      retryOnUnauthorized: true,
    });
    expect(retried.applied).toEqual([]);
    expect(retried.remaining).toBe(5);
    const storedAfterRetry = await backend.listMutations();
    const first = storedAfterRetry[0]!;
    expect(first.attempts).toBe(1);
    expect(first.status).toBe("retry_wait");
    expect(typeof first.nextRetryAt).toBe("string");
    expect(first.lastError?.status).toBe(401);
  });

  test("429 on first of 5 FIFO mutations preserves all 5 items and halts FIFO immediately", async () => {
    const backend = new MemoryOfflineCacheBackend();
    for (let i = 1; i <= 5; i++) {
      await enqueueOfflineMutationWithCache(
        backend,
        {
          kind: "create_document",
          workspaceId: asWorkspaceId("ws_default"),
          input: {
            spaceId: asSpaceId("spc_inbox"),
            kind: "clip",
            title: `Rate Note ${i}`,
            contentMarkdown: `Body ${i}`,
          },
        },
        `mut_rl_${i}`,
      );
    }

    const attempted: string[] = [];
    const fakeFetch: FetchLike = (_input, init) => {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { title?: string }) : {};
      attempted.push(body.title ?? "unknown");
      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Slow down" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: fakeFetch,
    });

    const result = await flushOfflineMutationQueue(backend, client);
    expect(attempted).toEqual(["Rate Note 1"]);
    expect(result.remaining).toBe(5);
    expect(await backend.listMutations()).toHaveLength(5);
  });

  test("409 conflict moves mutation to dead_letter instead of silently deleting user content", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "update_document",
        workspaceId: asWorkspaceId("ws_default"),
        documentId: asDocumentId("doc_1"),
        input: {
          title: "My Offline Title",
          contentMarkdown: "Important user draft that must never be lost",
          expectedVersion: 1,
        },
      },
      "mut_conflict_1",
    );

    const serverLatest = makeDoc({ id: asDocumentId("doc_1"), version: 5, contentMarkdown: "Server edit" });
    const fakeFetch: FetchLike = (_input, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH") {
        return Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: "VERSION_CONFLICT", message: "Version mismatch" } }),
            { status: 409, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ document: serverLatest }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: fakeFetch,
    });

    const result = await flushOfflineMutationQueue(backend, client);
    expect(result.conflicts).toHaveLength(1);
    expect(result.remaining).toBe(0);

    const stored = await backend.listMutations();
    expect(stored).toHaveLength(1);
    const dead = stored[0] as OfflineQueuedMutation & {
      status?: string;
      lastError?: { status?: number; serverDocument?: DocumentRecord | null } | null;
    };
    expect(dead.status).toBe("dead_letter");
    if (dead.kind === "update_document") {
      expect(dead.input.contentMarkdown).toBe("Important user draft that must never be lost");
    }
    expect(dead.lastError?.status).toBe(409);
    expect(dead.lastError?.serverDocument?.version).toBe(5);
  });

  test("400/403/404 and attempts >= 10 transition to dead_letter with onDeadLetter callback and never delete", async () => {
    const backend = new MemoryOfflineCacheBackend();
    for (const [id, status] of [
      ["m_400", 400],
      ["m_403", 403],
      ["m_404", 404],
    ] as const) {
      await enqueueOfflineMutationWithCache(
        backend,
        {
          kind: "daily_append",
          workspaceId: asWorkspaceId("ws_default"),
          date: "2026-12-01",
          input: { contentMarkdown: `Keep ${status} body` },
        },
        id,
      );
    }
    // Pre-existing legacy record without status/nextRetryAt/lastError already at attempts = 9
    await backend.putMutation({
      id: "m_max_attempts",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_default"),
      date: "2026-12-01",
      queuedAt: new Date(Date.now() + 60_000).toISOString(),
      attempts: DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS - 1,
      input: { contentMarkdown: "Exhausted retry body" },
    });

    const seenDeadLetters: string[] = [];
    let callIdx = 0;
    const statuses = [400, 403, 404, 408];
    const fakeFetch: FetchLike = (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/documents/daily/")) {
        const st = statuses[callIdx++] ?? 503;
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: `ERR_${st}`, message: `Failed ${st}` } }), {
            status: st,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    };
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: fakeFetch,
    });

    const result = await flushOfflineMutationQueue(backend, client, {
      onDeadLetter: (m) => seenDeadLetters.push(m.id),
    });

    expect(result.remaining).toBe(0);
    expect(result.deadLetterCount).toBe(4);
    expect(seenDeadLetters).toEqual(["m_400", "m_403", "m_404", "m_max_attempts"]);

    const deadList = await listDeadLetterMutations(backend);
    expect(deadList).toHaveLength(4);
    expect(deadList.map((d) => d.lastError?.status)).toEqual([400, 403, 404, 408]);
  });

  test("respectBackoff pauses FIFO until nextRetryAt, and recovery primitives retry/export/discard explicitly", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: asWorkspaceId("ws_default"),
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Recoverable Note",
          contentMarkdown: "Full preserved markdown body",
          tags: ["keep"],
        },
      },
      "mut_rec_1",
    );

    const t0 = Date.parse("2026-12-01T12:00:00.000Z");
    let mode: "408" | "403" | "201" = "408";
    let fetchCalls = 0;

    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: () => {
        fetchCalls += 1;
        if (mode === "408") {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "TIMEOUT", message: "Request timeout" } }), {
              status: 408,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        if (mode === "403") {
          return Promise.resolve(
            new Response(JSON.stringify({ error: { code: "FORBIDDEN", message: "Scope denied" } }), {
              status: 403,
              headers: { "content-type": "application/json" },
            }),
          );
        }
        return Promise.resolve(
          new Response(
            JSON.stringify({ document: makeDoc({ id: asDocumentId("doc_recovered"), title: "Recoverable Note" }) }),
            { status: 201, headers: { "content-type": "application/json" } },
          ),
        );
      },
    });

    const first = await flushOfflineMutationQueue(backend, client, { now: t0 });
    expect(first.remaining).toBe(1);
    expect(fetchCalls).toBe(1);

    // Before backoff expires, respectBackoff skips network calls
    const early = await flushOfflineMutationQueue(backend, client, {
      respectBackoff: true,
      now: t0 + 500,
    });
    expect(fetchCalls).toBe(1);
    expect(early.remaining).toBe(1);

    // After backoff expires, next flush runs and hits 403 -> dead_letter
    mode = "403";
    const second = await flushOfflineMutationQueue(backend, client, {
      respectBackoff: true,
      now: t0 + 5_000,
    });
    expect(fetchCalls).toBe(2);
    expect(second.remaining).toBe(0);
    expect(second.deadLetterCount).toBe(1);

    const dead = await listDeadLetterMutations(backend);
    expect(dead).toHaveLength(1);
    const md = formatDeadLetterAsMarkdown(dead[0]!);
    expect(md).toContain("# Recoverable Note");
    expect(md).toContain("Full preserved markdown body");
    expect(md).toContain("HTTP 403");

    // Subsequent auto-flush ignores dead_letter items
    mode = "201";
    await flushOfflineMutationQueue(backend, client);
    expect(fetchCalls).toBe(2);

    // Explicit retry resets status to pending & attempts = 0, allowing flush to succeed
    const retried = await retryDeadLetterMutation(backend, "mut_rec_1");
    expect(retried?.status).toBe("pending");
    expect(retried?.attempts).toBe(0);
    const recovered = await flushOfflineMutationQueue(backend, client);
    expect(recovered.applied).toEqual(["mut_rec_1"]);
    expect(recovered.deadLetterCount).toBe(0);

    // Explicit discard removes only when confirmed
    await backend.putMutation({
      ...retried!,
      id: "mut_discard_1",
      status: "dead_letter",
      nextRetryAt: null,
      lastError: { status: 400, message: "Manual dead letter", at: new Date().toISOString() },
    });
    expect(await discardDeadLetterMutation(backend, "mut_discard_1")).toBe(true);
    expect(await discardDeadLetterMutation(backend, "mut_missing")).toBe(false);
    expect(await listDeadLetterMutations(backend)).toHaveLength(0);
  });

  test("defaults to respectBackoff: true so a not-yet-due retry_wait halts the flush", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: asWorkspaceId("ws_default"),
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Backoff Note",
          contentMarkdown: "Body",
        },
      },
      "mut_default_backoff",
    );

    const t0 = Date.parse("2026-12-01T12:00:00.000Z");
    let calls = 0;
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: () => {
        calls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "RATE_LIMITED", message: "Slow down" } }), {
            status: 429,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });

    const first = await flushOfflineMutationQueue(backend, client, { now: t0 });
    expect(calls).toBe(1);
    expect(first.remaining).toBe(1);
    const stored = (await backend.listMutations())[0]!;
    expect(stored.status).toBe("retry_wait");
    expect(Date.parse(stored.nextRetryAt!)).toBe(t0 + 1_000);

    // No explicit respectBackoff option: the default must still honour nextRetryAt.
    const early = await flushOfflineMutationQueue(backend, client, { now: t0 + 999 });
    expect(calls).toBe(1);
    expect(early.remaining).toBe(1);

    const due = await flushOfflineMutationQueue(backend, client, { now: t0 + 1_000 });
    expect(calls).toBe(2);
    expect(due.remaining).toBe(1);
  });

  test("enforces dead-letter capacity cap while keeping active items intact", async () => {
    expect(DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS).toBe(200);
    const backend = new MemoryOfflineCacheBackend();
    for (let i = 1; i <= 5; i++) {
      await backend.putMutation({
        id: `m_cap_${i}`,
        kind: "daily_append",
        workspaceId: asWorkspaceId("ws_default"),
        date: "2026-12-01",
        queuedAt: `2026-12-01T00:00:0${i}.000Z`,
        attempts: 0,
        input: { contentMarkdown: `Body ${i}` },
      });
    }

    let fetchCalls = 0;
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: () => {
        fetchCalls += 1;
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "BAD_REQUEST", message: "Invalid" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });

    const evictedIds: string[] = [];
    const res = await flushOfflineMutationQueue(backend, client, {
      maxDeadLetterItems: 3,
      onDeadLetterEvicted: (m) => evictedIds.push(m.id),
    });
    expect(res.deadLetterCount).toBe(3);
    expect(res.remaining).toBe(0);
    expect(evictedIds).toEqual(["m_cap_1", "m_cap_2"]);

    const remainingDead = await listDeadLetterMutations(backend);
    expect(remainingDead.map((d) => d.id)).toEqual(["m_cap_3", "m_cap_4", "m_cap_5"]);
    const evictedViaHelper = await listEvictedMutations(backend);
    expect(evictedViaHelper.map((m) => m.id)).toEqual(["m_cap_1", "m_cap_2"]);
    const combinedDead = await listDeadLetterMutations(backend, { includeEvicted: true });
    expect(combinedDead.map((m) => m.id)).toEqual([
      "m_cap_1",
      "m_cap_2",
      "m_cap_3",
      "m_cap_4",
      "m_cap_5",
    ]);

    // Overflow is retained as "evicted", never deleted: user content survives the cap.
    const all = await backend.listMutations();
    expect(all).toHaveLength(5);
    const evicted = all.filter((m) => m.status === "evicted");
    expect(evicted.map((m) => m.id)).toEqual(["m_cap_1", "m_cap_2"]);
    const firstEvicted = evicted[0]!;
    expect(firstEvicted.kind).toBe("daily_append");
    if (firstEvicted.kind === "daily_append") {
      expect(firstEvicted.input.contentMarkdown).toBe("Body 1");
    }

    // Evicted items are never replayed by later flushes.
    const callsBefore = fetchCalls;
    await flushOfflineMutationQueue(backend, client, { maxDeadLetterItems: 3 });
    expect(fetchCalls).toBe(callsBefore);
  });

  test("normalizes a non-positive maxDeadLetterItems to the default cap", async () => {
    const backend = new MemoryOfflineCacheBackend();
    for (let i = 1; i <= DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS + 1; i++) {
      const stamp = `2026-11-01T00:00:00.${String(i).padStart(3, "0")}Z`;
      await backend.putMutation({
        id: `m_old_${i}`,
        kind: "daily_append",
        workspaceId: asWorkspaceId("ws_default"),
        date: "2026-12-01",
        queuedAt: stamp,
        attempts: 1,
        status: "dead_letter",
        nextRetryAt: null,
        lastError: { status: 400, message: "Invalid", at: stamp },
        input: { contentMarkdown: `Old ${i}` },
      });
    }
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "daily_append",
        workspaceId: asWorkspaceId("ws_default"),
        date: "2026-12-01",
        input: { contentMarkdown: "Fresh" },
      },
      "m_new",
    );

    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: () =>
        Promise.resolve(
          new Response(JSON.stringify({ error: { code: "BAD_REQUEST", message: "Invalid" } }), {
            status: 400,
            headers: { "content-type": "application/json" },
          }),
        ),
    });

    const res = await flushOfflineMutationQueue(backend, client, {
      maxDeadLetterItems: 0,
      now: Date.parse("2026-12-01T00:00:00.000Z"),
    });
    const all = await backend.listMutations();
    expect(all.filter((m) => m.status === "dead_letter")).toHaveLength(
      DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS,
    );
    expect(all.filter((m) => m.status === "evicted").map((m) => m.id)).toEqual([
      "m_old_1",
      "m_old_2",
    ]);
    expect(res.deadLetterCount).toBe(DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS);
    expect(res.remaining).toBe(0);
  });

  test("OfflineQueuedMutation enforces discriminated union state invariants at compile time and provides guards", () => {
    const validPending: OfflineQueuedMutation = {
      id: "du_pending",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_default"),
      date: "2026-12-06",
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      nextRetryAt: null,
      input: { contentMarkdown: "ok" },
    };
    const validRetry: OfflineQueuedMutation = {
      ...validPending,
      id: "du_retry",
      status: "retry_wait",
      nextRetryAt: "2026-12-06T00:01:00.000Z",
      lastError: { status: 503, message: "Unavailable", at: "2026-12-06T00:00:00.000Z" },
    };
    const validDead: OfflineQueuedMutation = {
      ...validPending,
      id: "du_dead",
      status: "dead_letter",
      nextRetryAt: null,
      lastError: { status: 400, message: "Invalid", at: "2026-12-06T00:00:00.000Z" },
    };
    const validEvicted: OfflineQueuedMutation = {
      ...validPending,
      id: "du_evicted",
      status: "evicted",
    };

    expect(isPendingOfflineMutation(validPending)).toBe(true);
    expect(isRetryWaitOfflineMutation(validRetry)).toBe(true);
    expect(isDeadLetterOfflineMutation(validDead)).toBe(true);
    expect(isEvictedOfflineMutation(validEvicted)).toBe(true);

    // @ts-expect-error pending mutation cannot carry lastError
    const invalidPending: OfflineQueuedMutation = {
      id: "bad_pending",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_default"),
      date: "2026-12-06",
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      lastError: { message: "boom", at: "2026-12-06T00:00:00.000Z" },
      input: { contentMarkdown: "bad" },
    };
    // @ts-expect-error retry_wait mutation requires nextRetryAt string
    const invalidRetry: OfflineQueuedMutation = {
      id: "bad_retry",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_default"),
      date: "2026-12-06",
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 1,
      status: "retry_wait",
      lastError: { message: "boom", at: "2026-12-06T00:00:00.000Z" },
      input: { contentMarkdown: "bad" },
    };
    // @ts-expect-error dead_letter mutation must have nextRetryAt: null
    const invalidDead: OfflineQueuedMutation = {
      id: "bad_dead",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_default"),
      date: "2026-12-06",
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 1,
      status: "dead_letter",
      nextRetryAt: "2026-12-06T00:05:00.000Z",
      lastError: { message: "boom", at: "2026-12-06T00:00:00.000Z" },
      input: { contentMarkdown: "bad" },
    };

    expect([invalidPending.id, invalidRetry.id, invalidDead.id]).toHaveLength(3);
  });
});
