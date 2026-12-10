import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import { InkadeClient } from "./client.ts";
import { InkadeApiError } from "./errors.ts";
import type { FetchLike } from "./http-transport.ts";
import {
  classifyOfflineMutationError,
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
  listActiveMutations,
  listDeadLetterMutations,
  listEvictedMutations,
  MemoryOfflineCacheBackend,
  retryDeadLetterMutation,
  type OfflineMutationBackend,
  type OfflineQueuedMutation,
} from "./offline.ts";
import { apiErrorResponse, jsonResponse, makeTestDocument } from "./test-helpers.ts";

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
      return Promise.resolve(apiErrorResponse(401, "UNAUTHORIZED", "Token expired"));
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
    expect(paused.failed[0]?.error).toBeInstanceOf(InkadeApiError);
    expect((paused.failed[0]?.error as InkadeApiError).status).toBe(401);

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
      return Promise.resolve(apiErrorResponse(429, "RATE_LIMITED", "Slow down"));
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

    const serverLatest = makeTestDocument({
      id: asDocumentId("doc_1"),
      version: 5,
      contentMarkdown: "Server edit",
    });
    const fakeFetch: FetchLike = (_input, init) => {
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH") {
        return Promise.resolve(apiErrorResponse(409, "VERSION_CONFLICT", "Version mismatch"));
      }
      return Promise.resolve(jsonResponse({ document: serverLatest }));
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
    const entries = [
      ["m_400", 400, "2026-12-01T00:00:01.000Z"],
      ["m_403", 403, "2026-12-01T00:00:02.000Z"],
      ["m_404", 404, "2026-12-01T00:00:03.000Z"],
    ] as const;
    for (const [id, status, queuedAt] of entries) {
      await backend.putMutation({
        id,
        kind: "daily_append",
        workspaceId: asWorkspaceId("ws_default"),
        date: "2026-12-01",
        queuedAt,
        attempts: 0,
        input: { contentMarkdown: `Keep ${status} body` },
      });
    }
    // Pre-existing legacy record without status/nextRetryAt/lastError already at attempts = 9
    await backend.putMutation({
      id: "m_max_attempts",
      kind: "daily_append",
      workspaceId: asWorkspaceId("ws_default"),
      date: "2026-12-01",
      queuedAt: "2026-12-01T00:01:00.000Z",
      attempts: DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS - 1,
      input: { contentMarkdown: "Exhausted retry body" },
    });

    const seenDeadLetters: string[] = [];
    let callIdx = 0;
    const statuses = [400, 403, 404, 408];
    const fakeFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.includes("/documents/daily/")) {
        // The SDK probes GET first, then falls back to the idempotent POST ensure route only on
        // 404. Keep this fixture's per-mutation status sequence on the GET call.
        if (method === "POST") {
          return Promise.resolve(apiErrorResponse(404, "NOT_FOUND", "Daily not found"));
        }
        const st = statuses[callIdx++] ?? 503;
        return Promise.resolve(apiErrorResponse(st, `ERR_${st}`, `Failed ${st}`));
      }
      return Promise.resolve(jsonResponse({}));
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
          return Promise.resolve(apiErrorResponse(408, "TIMEOUT", "Request timeout"));
        }
        if (mode === "403") {
          return Promise.resolve(apiErrorResponse(403, "FORBIDDEN", "Scope denied"));
        }
        return Promise.resolve(
          jsonResponse(
            {
              document: makeTestDocument({
                id: asDocumentId("doc_recovered"),
                title: "Recoverable Note",
              }),
            },
            201,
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
        return Promise.resolve(apiErrorResponse(429, "RATE_LIMITED", "Slow down"));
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
        return Promise.resolve(apiErrorResponse(400, "BAD_REQUEST", "Invalid"));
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
      fetch: () => Promise.resolve(apiErrorResponse(400, "BAD_REQUEST", "Invalid")),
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

  test("queues and replays daily_append offline mutations via daily outline API", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "daily_append",
        workspaceId: asWorkspaceId("ws_default"),
        date: "2026-11-24",
        input: {
          contentMarkdown: "Queued offline daily thought",
          checked: null,
          authorType: "human",
        },
      },
      "mut_daily_1",
    );

    const createdPayloads: Array<Record<string, unknown>> = [];
    const dailyDoc = makeTestDocument({
      id: asDocumentId("doc_daily_2026_11_24"),
      spaceId: asSpaceId("spc_daily"),
      kind: "outline",
      title: "Daily · 2026-11-24",
      dailyDate: "2026-11-24",
    });

    const fakeFetch: FetchLike = (input, init) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.endsWith("/api/v1/documents/daily/2026-11-24") && method === "GET") {
        return Promise.resolve(jsonResponse({ document: dailyDoc, nodes: [], bindings: [] }));
      }
      if (url.endsWith("/api/v1/outline-nodes") && method === "POST") {
        const body =
          typeof init?.body === "string"
            ? (JSON.parse(init.body) as Record<string, unknown>)
            : {};
        createdPayloads.push(body);
        return Promise.resolve(
          jsonResponse(
            {
              node: {
                id: "nod_daily_1",
                documentId: dailyDoc.id,
                parentNodeId: null,
                sortOrder: 0,
                contentMarkdown: body.contentMarkdown,
                checked: null,
                collapsed: false,
                authorType: "human",
                createdAt: "2026-11-24T00:00:00.000Z",
                updatedAt: "2026-11-24T00:00:00.000Z",
              },
            },
            201,
          ),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };

    const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: fakeFetch });
    const result = await flushOfflineMutationQueue(backend, client);

    expect(result.applied).toEqual(["mut_daily_1"]);
    expect(result.remaining).toBe(0);
    expect(createdPayloads).toHaveLength(1);
    expect(createdPayloads[0]).toMatchObject({
      documentId: "doc_daily_2026_11_24",
      contentMarkdown: "Queued offline daily thought",
      authorType: "human",
    });
    expect((await backend.getDocument(asDocumentId("doc_daily_2026_11_24")))?.dailyDate).toBe(
      "2026-11-24",
    );
  });

  test("replays batch_outline offline mutations and fetches serverDocument on 409 conflict", async () => {
    const backend = new MemoryOfflineCacheBackend();
    const docOk = asDocumentId("doc_outline_ok");
    const docConflict = asDocumentId("doc_outline_conflict");

    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "batch_outline",
        workspaceId: asWorkspaceId("ws_default"),
        documentId: docOk,
        input: {
          documentId: docOk,
          operations: [{ op: "create", parentNodeId: null, contentMarkdown: "Queued bullet" }],
        },
      },
      "mut_batch_ok",
    );
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "batch_outline",
        workspaceId: asWorkspaceId("ws_default"),
        documentId: docConflict,
        input: {
          documentId: docConflict,
          operations: [{ op: "create", parentNodeId: null, contentMarkdown: "Conflicting bullet" }],
        },
      },
      "mut_batch_conflict",
    );

    const serverLatest = makeTestDocument({
      id: docConflict,
      kind: "outline",
      title: "Server Outline Latest",
      version: 9,
    });
    const batchBodies: Array<Record<string, unknown>> = [];

    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: ((input, init) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? "GET").toUpperCase();
        if (url.endsWith("/api/v1/outline-nodes/batch") && method === "POST") {
          const body =
            typeof init?.body === "string"
              ? (JSON.parse(init.body) as Record<string, unknown>)
              : {};
          batchBodies.push(body);
          if (body.documentId === docConflict) {
            return Promise.resolve(
              apiErrorResponse(409, "OUTLINE_CONFLICT", "Outline version conflict"),
            );
          }
          return Promise.resolve(jsonResponse({ document: makeTestDocument({ id: docOk }), nodes: [] }));
        }
        if (url.endsWith(`/api/v1/documents/${docConflict}`) && method === "GET") {
          return Promise.resolve(jsonResponse({ document: serverLatest }));
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      }) satisfies FetchLike,
    });

    const res = await flushOfflineMutationQueue(backend, client);
    expect(res.applied).toEqual(["mut_batch_ok"]);
    expect(res.conflicts).toHaveLength(1);
    expect(res.conflicts[0]?.status).toBe(409);
    expect(res.conflicts[0]?.serverDocument?.version).toBe(9);
    expect(batchBodies).toHaveLength(2);
    expect((await backend.getDocument(docConflict))?.version).toBe(9);
  });

  test("classifies network TypeError as retryable, sets retry_wait, and halts FIFO", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: asWorkspaceId("ws_default"),
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "article",
          title: "Offline Draft 1",
          contentMarkdown: "Body 1",
        },
      },
      "mut_net_1",
    );
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: asWorkspaceId("ws_default"),
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "article",
          title: "Offline Draft 2",
          contentMarkdown: "Body 2",
        },
      },
      "mut_net_2",
    );

    let calls = 0;
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: () => {
        calls += 1;
        return Promise.reject(new TypeError("Failed to fetch"));
      },
    });

    const result = await flushOfflineMutationQueue(backend, client);
    expect(calls).toBe(1);
    expect(result.applied).toEqual([]);
    expect(result.remaining).toBe(2);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0]?.retryable).toBe(true);
    expect(result.failed[0]?.mutation.status).toBe("retry_wait");
    expect(result.failed[0]?.mutation.lastError?.message).toBe("Failed to fetch");
  });

  test("serializes concurrent flushOfflineMutationQueue calls per backend so create_document fires only once", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: asWorkspaceId("ws_default"),
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Single Flight Create",
          contentMarkdown: "Must not duplicate",
        },
      },
      "mut_concurrent_create",
    );

    let createCalls = 0;
    let releaseCreate!: () => void;
    const createGate = new Promise<void>((resolve) => {
      releaseCreate = resolve;
    });

    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: async () => {
        createCalls += 1;
        await createGate;
        return jsonResponse(
          {
            document: makeTestDocument({
              id: asDocumentId("doc_created_once"),
              title: "Single Flight Create",
            }),
          },
          201,
        );
      },
    });

    const p1 = flushOfflineMutationQueue(backend, client);
    const p2 = flushOfflineMutationQueue(backend, client);
    const p3 = flushOfflineMutationQueue(backend, client);
    releaseCreate();

    const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
    expect(createCalls).toBe(1);
    expect(r1.applied).toEqual(["mut_concurrent_create"]);
    expect(r2.applied).toEqual([]);
    expect(r3.applied).toEqual([]);
    expect(r1.remaining).toBe(0);
    expect(r2.remaining).toBe(0);
  });

  test("preserves strict monotonic FIFO order for >10 mutations enqueued within the same millisecond", async () => {
    const backend = new MemoryOfflineCacheBackend();
    const originalNow = Date.now;
    Date.now = () => 1_760_000_000_000;
    try {
      for (let i = 1; i <= 12; i++) {
        await enqueueOfflineMutationWithCache(
          backend,
          {
            kind: "create_document",
            workspaceId: asWorkspaceId("ws_default"),
            input: {
              spaceId: asSpaceId("spc_inbox"),
              kind: "clip",
              title: `Burst ${i}`,
              contentMarkdown: `Body ${i}`,
            },
          },
          `mut_1760000000000_${i}`,
        );
      }
    } finally {
      Date.now = originalNow;
    }

    const listed = await backend.listMutations();
    expect(listed.map((m) => m.id)).toEqual(
      Array.from({ length: 12 }, (_, idx) => `mut_1760000000000_${idx + 1}`),
    );
    for (let i = 1; i < listed.length; i++) {
      expect(listed[i - 1]!.queuedAt < listed[i]!.queuedAt).toBe(true);
      expect((listed[i - 1]!.sequence ?? 0) < (listed[i]!.sequence ?? 0)).toBe(true);
    }
  });

  test("optimistically updates cached document fields on update_document enqueue and degrades cleanly without putDocument", async () => {
    const docId = asDocumentId("doc_cache_opt");
    const backend = new MemoryOfflineCacheBackend();
    await backend.putDocument(
      makeTestDocument({
        id: docId,
        title: "Original Title",
        contentMarkdown: "Original Body",
        tags: ["orig"],
        pinned: false,
      }),
    );

    // Partial update: only contentMarkdown & pinned change; title & tags stay intact
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "update_document",
        workspaceId: asWorkspaceId("ws_default"),
        documentId: docId,
        input: {
          contentMarkdown: "Updated Body",
          pinned: true,
        },
      },
      "mut_opt_1",
    );
    const afterFirst = await backend.getDocument(docId);
    expect(afterFirst?.title).toBe("Original Title");
    expect(afterFirst?.contentMarkdown).toBe("Updated Body");
    expect(afterFirst?.tags).toEqual(["orig"]);
    expect(afterFirst?.pinned).toBe(true);

    // Second partial update: only title & tags change; contentMarkdown & pinned must not be overwritten
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "update_document",
        workspaceId: asWorkspaceId("ws_default"),
        documentId: docId,
        input: {
          title: "Renamed Title",
          tags: ["new-tag"],
        },
      },
      "mut_opt_2",
    );
    const afterSecond = await backend.getDocument(docId);
    expect(afterSecond?.title).toBe("Renamed Title");
    expect(afterSecond?.contentMarkdown).toBe("Updated Body");
    expect(afterSecond?.tags).toEqual(["new-tag"]);
    expect(afterSecond?.pinned).toBe(true);

    // Non-update mutation must not alter cached doc
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: asWorkspaceId("ws_default"),
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Other Doc",
          contentMarkdown: "Other Body",
        },
      },
      "mut_opt_create",
    );
    expect((await backend.getDocument(docId))?.title).toBe("Renamed Title");

    // Queue-only backend that exposes getDocument without putDocument must not throw
    const stored = new Map<string, OfflineQueuedMutation>();
    const partialBackend: OfflineMutationBackend = {
      listMutations: () => Promise.resolve([...stored.values()]),
      putMutation: (m) => {
        stored.set(m.id, m);
        return Promise.resolve();
      },
      deleteMutation: (id) => {
        stored.delete(id);
        return Promise.resolve();
      },
      clearMutations: () => {
        stored.clear();
        return Promise.resolve();
      },
      getDocument: (id) => backend.getDocument(id),
    };
    await enqueueOfflineMutationWithCache(
      partialBackend,
      {
        kind: "update_document",
        workspaceId: asWorkspaceId("ws_default"),
        documentId: docId,
        input: { contentMarkdown: "Partial backend update" },
      },
      "mut_partial_backend",
    );
    expect(stored.has("mut_partial_backend")).toBe(true);
  });

  test("respectBackoff: false bypasses future nextRetryAt and preserves lastError.code on failures", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await enqueueOfflineMutationWithCache(
      backend,
      {
        kind: "create_document",
        workspaceId: asWorkspaceId("ws_default"),
        input: {
          spaceId: asSpaceId("spc_inbox"),
          kind: "clip",
          title: "Force Flush Note",
          contentMarkdown: "Body",
        },
      },
      "mut_force_flush",
    );

    const t0 = Date.parse("2026-12-06T00:00:00.000Z");
    let mode: "429" | "201" = "429";
    let calls = 0;
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: () => {
        calls += 1;
        if (mode === "429") {
          return Promise.resolve(apiErrorResponse(429, "RATE_LIMITED", "Too many requests"));
        }
        return Promise.resolve(
          jsonResponse({ document: makeTestDocument({ id: asDocumentId("doc_flushed") }) }, 201),
        );
      },
    });

    const first = await flushOfflineMutationQueue(backend, client, { now: t0 });
    expect(calls).toBe(1);
    expect(first.failed[0]?.mutation.lastError?.code).toBe("RATE_LIMITED");
    expect(first.failed[0]?.mutation.lastError?.status).toBe(429);

    // Explicit respectBackoff: false must replay immediately even before nextRetryAt
    mode = "201";
    const forced = await flushOfflineMutationQueue(backend, client, {
      now: t0 + 10,
      respectBackoff: false,
    });
    expect(calls).toBe(2);
    expect(forced.applied).toEqual(["mut_force_flush"]);
    expect(forced.remaining).toBe(0);
    expect(await listActiveMutations(backend)).toEqual([]);
  });

  test("classifies primitive, malformed object, and circular errors cleanly without throwing", () => {
    expect(classifyOfflineMutationError("plain string error")).toEqual({
      classification: "retryable",
      message: "plain string error",
    });
    expect(classifyOfflineMutationError(404)).toEqual({
      classification: "retryable",
      message: "404",
    });
    expect(classifyOfflineMutationError(Number.NaN)).toEqual({
      classification: "retryable",
      message: "NaN",
    });
    expect(classifyOfflineMutationError(true)).toEqual({
      classification: "retryable",
      message: "true",
    });
    expect(classifyOfflineMutationError(123n)).toEqual({
      classification: "retryable",
      message: "123",
    });
    expect(classifyOfflineMutationError({ message: "object msg" })).toEqual({
      classification: "retryable",
      message: "object msg",
    });
    // Non-string or whitespace-only message falls back to JSON serialization
    expect(classifyOfflineMutationError({ message: "   " })).toEqual({
      classification: "retryable",
      message: '{"message":"   "}',
    });
    expect(classifyOfflineMutationError({ message: 42 })).toEqual({
      classification: "retryable",
      message: '{"message":42}',
    });
    // Non-numeric status must not enter HTTP status classification
    expect(classifyOfflineMutationError({ status: "400", message: "string status" })).toEqual({
      classification: "retryable",
      message: "string status",
    });
    // Numeric status with non-string code omits code
    expect(classifyOfflineMutationError({ status: 400, code: 999, message: "bad" })).toEqual({
      classification: "dead_letter",
      status: 400,
      message: "bad",
    });
    expect(classifyOfflineMutationError(null)).toEqual({
      classification: "retryable",
      message: "null",
    });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(classifyOfflineMutationError(circular)).toEqual({
      classification: "retryable",
      message: "Unknown offline error",
    });
  });

  test("formatDeadLetterAsMarkdown handles empty tags, omitted update contentMarkdown, serverDocument, and batch_outline", () => {
    const createEmptyTags = formatDeadLetterAsMarkdown({
      id: "mut_fmt_1",
      kind: "create_document",
      workspaceId: asWorkspaceId("ws_default"),
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 1,
      status: "dead_letter",
      nextRetryAt: null,
      lastError: { status: 400, message: "Bad request", at: "2026-12-06T00:00:01.000Z" },
      input: {
        spaceId: asSpaceId("spc_inbox"),
        kind: "article",
        title: "No Tags Doc",
        tags: [],
        contentMarkdown: "Body text",
      },
    });
    expect(createEmptyTags).not.toContain("- Tags:");
    expect(createEmptyTags).toContain("Body text");

    const updateNoTagsNoBody = formatDeadLetterAsMarkdown({
      id: "mut_fmt_2",
      kind: "update_document",
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_u1"),
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 1,
      status: "dead_letter",
      nextRetryAt: null,
      lastError: {
        status: 409,
        code: "CONFLICT",
        message: "Version mismatch",
        at: "2026-12-06T00:00:01.000Z",
        serverDocument: makeTestDocument({ id: asDocumentId("doc_u1"), title: "Srv", version: 7 }),
      },
      input: {
        pinned: true,
      },
    });
    expect(updateNoTagsNoBody).toContain("# Update doc_u1");
    expect(updateNoTagsNoBody).not.toContain("- Tags:");
    expect(updateNoTagsNoBody).not.toContain("undefined");
    expect(updateNoTagsNoBody).toContain("- Server Version: 7 (Srv)");

    const updateWithContentAndTags = formatDeadLetterAsMarkdown({
      id: "mut_fmt_3",
      kind: "update_document",
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_u2"),
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 1,
      status: "dead_letter",
      nextRetryAt: null,
      lastError: { status: 400, message: "Rejected", at: "2026-12-06T00:00:01.000Z" },
      input: {
        title: "Edited Title",
        tags: ["alpha"],
        contentMarkdown: "Preserved update body",
      },
    });
    expect(updateWithContentAndTags).toContain("- Tags: #alpha");
    expect(updateWithContentAndTags).toContain("Preserved update body");

    const batchOutline = formatDeadLetterAsMarkdown({
      id: "mut_fmt_4",
      kind: "batch_outline",
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_o1"),
      queuedAt: "2026-12-06T00:00:00.000Z",
      attempts: 1,
      status: "dead_letter",
      nextRetryAt: null,
      lastError: { status: 400, message: "Invalid batch", at: "2026-12-06T00:00:01.000Z" },
      input: {
        documentId: asDocumentId("doc_o1"),
        operations: [
          { op: "create", parentNodeId: null, contentMarkdown: "Bullet A" },
          { op: "delete", nodeId: asOutlineNodeId("nod_del") },
        ],
      },
    });
    expect(batchOutline).toContain("# Outline Batch (doc_o1)");
    expect(batchOutline).toContain("- [create] Bullet A");
    expect(batchOutline).toContain("- [delete] ");
  });
});

describe("packages/sdk offline-queue DEF-09 partition-scoped backoff (no head-of-line blocking)", () => {
  const T0 = Date.parse("2026-01-01T00:00:00.000Z");

  function createMutation(
    id: string,
    clientTempId: string,
    sequence: number,
    queuedOffsetMs: number,
    overrides?: {
      readonly status: "retry_wait";
      readonly nextRetryAt: string;
      readonly lastError: { status: number; message: string; at: string };
    },
  ) {
    return {
      id,
      kind: "create_document" as const,
      workspaceId: asWorkspaceId("ws_default"),
      clientTempId,
      input: {
        spaceId: asSpaceId("spc_inbox"),
        kind: "clip" as const,
        title: `Draft ${id}`,
        contentMarkdown: `Body ${id}`,
      },
      queuedAt: new Date(T0 + queuedOffsetMs).toISOString(),
      sequence,
      attempts: overrides ? 1 : 0,
      ...(overrides ?? {}),
    };
  }

  function notDueYet(queuedOffsetMs: number) {
    return {
      status: "retry_wait" as const,
      nextRetryAt: new Date(T0 + 60_000).toISOString(),
      lastError: {
        status: 503,
        message: "Service unavailable",
        at: new Date(T0 + queuedOffsetMs).toISOString(),
      },
    };
  }

  function createClient() {
    const titles: string[] = [];
    const fakeFetch: FetchLike = (_input, init) => {
      const body = typeof init?.body === "string" ? (JSON.parse(init.body) as { title?: string }) : {};
      const title = body.title ?? "unknown";
      titles.push(title);
      return Promise.resolve(
        jsonResponse(
          { document: makeTestDocument({ id: asDocumentId("doc_flushed"), title }) },
          201,
        ),
      );
    };
    const client = new InkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      fetch: fakeFetch,
    });
    return { client, titles };
  }

  test("a not-yet-due retry_wait only blocks its own entity partition so unrelated pendings still flush", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await backend.putMutation(createMutation("mut_a_1", "tmp_doc_a", 1, -10_000, notDueYet(-10_000)));
    await backend.putMutation(createMutation("mut_b_1", "tmp_doc_b", 2, -9_000));
    const { client, titles } = createClient();

    const result = await flushOfflineMutationQueue(backend, client, { now: T0 });

    expect(titles).toEqual(["Draft mut_b_1"]);
    expect(result.applied).toEqual(["mut_b_1"]);
    expect(result.remaining).toBe(1);
    const stored = await backend.listMutations();
    expect(stored.map((m) => m.id)).toEqual(["mut_a_1"]);
    expect(stored[0]?.status).toBe("retry_wait");
    expect(stored[0]?.attempts).toBe(1);
  });

  test("same-entity mutations stay strictly ordered behind a deferred head while other entities flush", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await backend.putMutation(createMutation("mut_a_1", "tmp_doc_a", 1, -10_000, notDueYet(-10_000)));
    await backend.putMutation(createMutation("mut_a_2", "tmp_doc_a", 2, -9_000));
    await backend.putMutation(createMutation("mut_b_1", "tmp_doc_b", 3, -8_000));
    const { client, titles } = createClient();

    const result = await flushOfflineMutationQueue(backend, client, { now: T0 });

    expect(titles).toEqual(["Draft mut_b_1"]);
    expect(result.applied).toEqual(["mut_b_1"]);
    expect(result.remaining).toBe(2);
    const stored = await backend.listMutations();
    expect(stored.map((m) => m.id)).toEqual(["mut_a_1", "mut_a_2"]);
    // The same-entity follower was never attempted, so its retry budget is intact.
    expect(isPendingOfflineMutation(stored[1]!)).toBe(true);
    expect(stored[1]?.attempts).toBe(0);
  });

  test("partitioning never lets a follower jump a deferred same-entity head once the window is due", async () => {
    const backend = new MemoryOfflineCacheBackend();
    await backend.putMutation(createMutation("mut_a_1", "tmp_doc_a", 1, -10_000, notDueYet(-10_000)));
    await backend.putMutation(createMutation("mut_a_2", "tmp_doc_a", 2, -9_000));
    const { client, titles } = createClient();

    const result = await flushOfflineMutationQueue(backend, client, { now: T0 + 60_000 });

    expect(titles).toEqual(["Draft mut_a_1", "Draft mut_a_2"]);
    expect(result.applied).toEqual(["mut_a_1", "mut_a_2"]);
    expect(result.remaining).toBe(0);
  });
});
