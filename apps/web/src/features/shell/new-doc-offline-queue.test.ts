import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fc from "fast-check";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import { createInkadeClient, type InkadeClient } from "@inkade/sdk";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestDoc } from "../../test-utils/factories.ts";
import {
  clearNewDocDraftCreateStarted,
  createDocumentIdempotencyKey,
  draftStorageKey,
  hasNewDocDraftCreateStarted,
  markNewDocDraftCreateStarted,
} from "./new-doc-draft-session.ts";
import {
  enqueueOfflineCreateDocumentDraft,
  flushPendingNewDocOfflineQueue,
  listAllPendingNewDocOfflineQueueItems,
  OFFLINE_CREATE_QUEUE_PREFIX,
  type QueuedOfflineCreateDocument,
} from "./new-doc-offline-queue.ts";

const WORKSPACE_SCOPE = "http://localhost:3000";
const SPACE_ID = asSpaceId("spc_queue_test");
const WORKSPACE_ID = asWorkspaceId("ws_queue_test");
const AUTH_TOKEN_STORAGE_KEY = "inkade:auth-token";

type MockResponseSpec =
  | { readonly ok: true; readonly docId?: string; readonly kind?: "article" | "outline"; readonly title?: string }
  | { readonly ok: false; readonly status: number; readonly code: string; readonly message: string }
  | { readonly ok: false; readonly networkError: string };

function createScriptedClient(opts: {
  token?: string;
  onCreate: (ctx: {
    body: { spaceId: string; kind: "article" | "outline"; title: string; contentMarkdown: string; tags: string[] };
    idempotencyKey: string | null;
  }) => MockResponseSpec;
  outlineBatchError?: Error;
}): {
  client: InkadeClient;
  createdRecords: DocumentRecord[];
  idempotencyKeys: Array<string | null>;
  outlineBatches: Array<{ documentId: string; operationsCount: number }>;
} {
  const createdRecords: DocumentRecord[] = [];
  const idempotencyKeys: Array<string | null> = [];
  const outlineBatches: Array<{ documentId: string; operationsCount: number }> = [];
  let seq = 0;

  const customFetch: typeof fetch = Object.assign(
    (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const rawBody = typeof init?.body === "string" ? init.body : "{}";

      if (method === "POST" && url.endsWith("/api/v1/documents")) {
        const headers = new Headers(init?.headers);
        const idem = headers.get("Idempotency-Key");
        const parsed = JSON.parse(rawBody) as {
          spaceId: string;
          kind: "article" | "outline";
          title: string;
          contentMarkdown: string;
          tags: string[];
        };
        const decision = opts.onCreate({ body: parsed, idempotencyKey: idem });
        if (!decision.ok) {
          if ("networkError" in decision) {
            return Promise.reject(new TypeError(decision.networkError));
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({
                error: {
                  code: decision.code,
                  message: decision.message,
                },
              }),
              { status: decision.status, headers: { "Content-Type": "application/json" } },
            ),
          );
        }
        seq += 1;
        idempotencyKeys.push(idem);
        const record = makeTestDoc({
          id: asDocumentId(decision.docId ?? `doc_srv_${seq}`),
          workspaceId: WORKSPACE_ID,
          spaceId: SPACE_ID,
          title: decision.title ?? parsed.title,
          kind: decision.kind ?? parsed.kind,
          contentMarkdown: parsed.contentMarkdown,
          tags: [...(parsed.tags ?? [])],
        });
        createdRecords.push(record);
        return Promise.resolve(
          new Response(JSON.stringify({ document: record }), {
            status: 201,
            headers: { "Content-Type": "application/json" },
          }),
        );
      }

      if (method === "GET" && url.includes("/api/v1/documents")) {
        const outlines = createdRecords.filter((doc) => doc.kind === "outline");
        return Promise.resolve(
          new Response(
            JSON.stringify({ documents: outlines, total: outlines.length, hasMore: false }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      if (method === "POST" && url.endsWith("/api/v1/outline-nodes/batch")) {
        if (opts.outlineBatchError) {
          return Promise.reject(opts.outlineBatchError);
        }
        const parsed = JSON.parse(rawBody) as {
          documentId: string;
          operations: unknown[];
        };
        outlineBatches.push({
          documentId: parsed.documentId,
          operationsCount: parsed.operations.length,
        });
        return Promise.resolve(
          new Response(
            JSON.stringify({ documentId: parsed.documentId, nodes: [] }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }

      return Promise.resolve(
        new Response(JSON.stringify({ error: { code: "NOT_FOUND", message: "Unexpected route" } }), {
          status: 404,
          headers: { "Content-Type": "application/json" },
        }),
      );
    },
    { preconnect: () => undefined },
  );

  const client = createInkadeClient({
    baseUrl: WORKSPACE_SCOPE,
    token: opts.token,
    workspaceId: WORKSPACE_ID,
    fetch: customFetch,
  });

  return { client, createdRecords, idempotencyKeys, outlineBatches };
}

describe("apps/web new-doc-offline-queue unit & property invariants", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ url: WORKSPACE_SCOPE });
  });

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  test("preserves idempotencyKey across retries, halts cleanly on 401/403, and clears associated draft on recovery", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_alice_secret");
    harness!.window.localStorage.setItem(
      draftStorageKey(WORKSPACE_SCOPE, "draft-retry"),
      JSON.stringify({ title: "Retry Note" }),
    );
    markNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-retry");
    expect(hasNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-retry")).toBe(true);

    await enqueueOfflineCreateDocumentDraft(
      WORKSPACE_SCOPE,
      "draft-retry",
      {
        spaceId: SPACE_ID,
        kind: "article",
        title: "Retry Note",
        contentMarkdown: "# Body stays intact",
        tags: ["offline", "retry"],
      },
      WORKSPACE_ID,
    );
    await enqueueOfflineCreateDocumentDraft(
      WORKSPACE_SCOPE,
      "draft-second",
      {
        spaceId: SPACE_ID,
        kind: "article",
        title: "Second Note",
        contentMarkdown: "# Also preserved",
        tags: [],
      },
      WORKSPACE_ID,
    );

    // 401 pauses replay immediately without incrementing attempts or dropping entries
    const authFail = createScriptedClient({
      token: "tok_alice_secret",
      onCreate: () => ({ ok: false, status: 401, code: "UNAUTHORIZED", message: "expired" }),
    });
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, authFail.client)).toBe(0);
    let entries = listAllPendingNewDocOfflineQueueItems();
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.item.status === "pending" && e.item.attempts === 0)).toBe(true);

    // 403 also halts immediately without mutating queue items
    const forbiddenFail = createScriptedClient({
      token: "tok_alice_secret",
      onCreate: () => ({ ok: false, status: 403, code: "FORBIDDEN", message: "forbidden" }),
    });
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, forbiddenFail.client)).toBe(0);
    entries = listAllPendingNewDocOfflineQueueItems();
    expect(entries).toHaveLength(2);
    expect(entries.every((e) => e.item.attempts === 0)).toBe(true);

    // Transient 503 increments attempts while keeping status = pending
    let transientCalls = 0;
    const transientFail = createScriptedClient({
      token: "tok_alice_secret",
      onCreate: () => {
        transientCalls += 1;
        return { ok: false, status: 503, code: "UNAVAILABLE", message: "try again" };
      },
    });
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, transientFail.client)).toBe(0);
    expect(transientCalls).toBe(2);
    entries = listAllPendingNewDocOfflineQueueItems();
    expect(entries.every((e) => e.item.status === "pending" && e.item.attempts === 1 && e.item.lastStatus === 503)).toBe(
      true,
    );

    // Next recovery round replays with stable idempotencyKey and clears draft-started marker + draft JSON
    const recovered = createScriptedClient({
      token: "tok_alice_secret",
      onCreate: () => ({ ok: true }),
    });
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, recovered.client)).toBe(2);
    expect(recovered.idempotencyKeys).toEqual([
      createDocumentIdempotencyKey("draft-retry"),
      createDocumentIdempotencyKey("draft-second"),
    ]);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);
    expect(harness!.window.localStorage.getItem(draftStorageKey(WORKSPACE_SCOPE, "draft-retry"))).toBeNull();
    expect(hasNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-retry")).toBe(false);
    clearNewDocDraftCreateStarted(WORKSPACE_SCOPE, "draft-retry");
  });

  test("moves non-retryable 4xx and retry-exhausted items to dead_letter without deleting them, and skips dead_letter on future flushes", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_dead_letter");
    await enqueueOfflineCreateDocumentDraft(WORKSPACE_SCOPE, "bad-400", {
      spaceId: SPACE_ID,
      kind: "article",
      title: "Bad Payload",
      contentMarkdown: "Important unsaved body",
      tags: ["keep"],
    });
    await enqueueOfflineCreateDocumentDraft(WORKSPACE_SCOPE, "flaky-429", {
      spaceId: SPACE_ID,
      kind: "article",
      title: "Rate Limited",
      contentMarkdown: "Exhausted retries body",
      tags: [],
    });

    const roundResponses = createScriptedClient({
      token: "tok_dead_letter",
      onCreate: ({ body }) => {
        if (body.title === "Bad Payload") {
          return { ok: false, status: 400, code: "INVALID_INPUT", message: "invalid" };
        }
        return { ok: false, status: 429, code: "RATE_LIMITED", message: "slow down" };
      },
    });

    // First round: 400 goes immediately to dead_letter; 429 stays pending (attempts = 1)
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, roundResponses.client)).toBe(0);
    let byId = new Map(listAllPendingNewDocOfflineQueueItems().map((e) => [e.draftKey, e.item]));
    expect(byId.get("bad-400")?.status).toBe("dead_letter");
    expect(byId.get("bad-400")?.attempts).toBe(1);
    expect(byId.get("bad-400")?.input.contentMarkdown).toBe("Important unsaved body");
    expect(byId.get("flaky-429")?.status).toBe("pending");
    expect(byId.get("flaky-429")?.attempts).toBe(1);

    // Exhaust remaining 5 attempts (total MAX_RETRY_ATTEMPTS = 6) for flaky-429
    let flakyCalls = 0;
    const flakyCounter = createScriptedClient({
      token: "tok_dead_letter",
      onCreate: () => {
        flakyCalls += 1;
        return { ok: false, status: 429, code: "RATE_LIMITED", message: "still throttled" };
      },
    });
    for (let round = 2; round <= 6; round += 1) {
      await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, flakyCounter.client);
    }
    expect(flakyCalls).toBe(5);
    byId = new Map(listAllPendingNewDocOfflineQueueItems().map((e) => [e.draftKey, e.item]));
    expect(byId.get("flaky-429")?.status).toBe("dead_letter");
    expect(byId.get("flaky-429")?.attempts).toBe(6);

    // Subsequent flush skips both dead-letter entries completely
    let afterCalls = 0;
    const afterClient = createScriptedClient({
      token: "tok_dead_letter",
      onCreate: () => {
        afterCalls += 1;
        return { ok: true };
      },
    });
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, afterClient.client)).toBe(0);
    expect(afterCalls).toBe(0);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(2);
  });

  test("handles missing queuedAt, empty id/spaceId entries, empty-message Errors, and non-numeric status records", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_edge_cases");
    const storageKey = `${OFFLINE_CREATE_QUEUE_PREFIX}${WORKSPACE_SCOPE}`;
    await enqueueOfflineCreateDocumentDraft(WORKSPACE_SCOPE, "valid-edge", {
      spaceId: SPACE_ID,
      kind: "article",
      title: "Valid Edge",
      contentMarkdown: "Edge body",
      tags: [],
    });

    const existing = JSON.parse(harness!.window.localStorage.getItem(storageKey) ?? "[]") as unknown[];
    const firstValid = existing[0] as QueuedOfflineCreateDocument;
    harness!.window.localStorage.setItem(
      storageKey,
      JSON.stringify([
        ...existing,
        { id: "", kind: "create_document", workspaceId: "ws_queue_test", input: { spaceId: SPACE_ID } },
        { id: "empty_space", kind: "create_document", workspaceId: "ws_queue_test", input: { spaceId: "" } },
        {
          id: "offline_create_no_queued_at",
          kind: "create_document",
          workspaceId: "ws_queue_test",
          input: { spaceId: SPACE_ID, kind: "article", title: "No QueuedAt", contentMarkdown: "body", tags: [] },
          ownerScope: firstValid.ownerScope,
        },
      ]),
    );

    const parsedItems = listAllPendingNewDocOfflineQueueItems();
    expect(parsedItems).toHaveLength(2);
    const validParsed = parsedItems.find((e) => e.draftKey === "valid-edge");
    const fallbackParsed = parsedItems.find((e) => e.draftKey === "no_queued_at");
    expect(validParsed?.item.queuedAt).toBe(firstValid.queuedAt);
    expect(typeof fallbackParsed?.item.queuedAt).toBe("string");

    // Reject with non-network empty-message Error and non-numeric plain status record
    let attemptIndex = 0;
    const rejectingClient = createInkadeClient({
      baseUrl: WORKSPACE_SCOPE,
      token: "tok_edge_cases",
      workspaceId: WORKSPACE_ID,
      fetch: Object.assign(
        (): Promise<Response> => {
          attemptIndex += 1;
          if (attemptIndex === 1) {
            return Promise.reject(new Error(""));
          }
          return Promise.reject(Object.assign(new Error("malformed status"), { status: "503" }));
        },
        { preconnect: () => undefined },
      ),
    });

    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, rejectingClient)).toBe(0);
    const afterFlush = listAllPendingNewDocOfflineQueueItems();
    expect(afterFlush).toHaveLength(2);
    expect(afterFlush[0]?.item.status).toBe("pending");
    expect(afterFlush[0]?.item.lastError).toBe("Error");
    expect(afterFlush[0]?.item.lastStatus).toBeUndefined();
    expect(afterFlush[1]?.item.status).toBe("pending");
    expect(afterFlush[1]?.item.lastStatus).toBeUndefined();
  });

  test("single-flight lock serializes concurrent flushes, isolates owner scopes, and tolerates outline follow-up failure", async () => {
    harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_owner_a");
    await enqueueOfflineCreateDocumentDraft(WORKSPACE_SCOPE, "outline-a", {
      spaceId: SPACE_ID,
      kind: "outline",
      title: "Offline Outline",
      contentMarkdown: "- First heading\n  - Nested bullet",
      tags: ["outline"],
    });

    // Inject malformed item alongside valid entry to verify tolerant queue parsing
    const storageKey = `${OFFLINE_CREATE_QUEUE_PREFIX}${WORKSPACE_SCOPE}`;
    const existingRaw = JSON.parse(harness!.window.localStorage.getItem(storageKey) ?? "[]") as unknown[];
    harness!.window.localStorage.setItem(
      storageKey,
      JSON.stringify([
        ...existingRaw,
        null,
        { id: "bad", kind: "unknown_kind", workspaceId: "ws_1", input: { spaceId: SPACE_ID } },
        { id: "bad_input", kind: "create_document", workspaceId: "ws_1", input: {} },
      ]),
    );
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(1);

    // Wrong principal cannot replay Owner A's queued create
    const ownerBClient = createScriptedClient({
      token: "tok_owner_b",
      onCreate: () => ({ ok: true }),
    });
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, ownerBClient.client)).toBe(0);
    expect(ownerBClient.createdRecords).toHaveLength(0);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(1);

    // Concurrent flush calls from Owner A create document once even if outline follow-up batch throws
    const ownerAClient = createScriptedClient({
      token: "tok_owner_a",
      onCreate: () => ({ ok: true, docId: "doc_outline_1", kind: "outline" }),
      outlineBatchError: new Error("outline follow-up temporary error"),
    });
    const origWarn = console.warn;
    console.warn = () => undefined;
    try {
      const [countA, countB] = await Promise.all([
        flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, ownerAClient.client),
        flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, ownerAClient.client),
      ]);
      expect(countA).toBe(1);
      expect(countB).toBe(1);
    } finally {
      console.warn = origWarn;
    }
    expect(ownerAClient.createdRecords).toHaveLength(1);
    expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);

    // Happy-path outline follow-up submits outlineNodes.batch operations
    await enqueueOfflineCreateDocumentDraft(WORKSPACE_SCOPE, "outline-b", {
      spaceId: SPACE_ID,
      kind: "outline",
      title: "Outline Happy",
      contentMarkdown: "- Top item\n  - Sub item",
      tags: [],
    });
    const happyOutlineClient = createScriptedClient({
      token: "tok_owner_a",
      onCreate: () => ({ ok: true, docId: "doc_outline_2", kind: "outline" }),
    });
    expect(await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, happyOutlineClient.client)).toBe(1);
    expect(happyOutlineClient.outlineBatches).toHaveLength(1);
    expect(happyOutlineClient.outlineBatches[0]?.documentId).toBe("doc_outline_2");
    expect(happyOutlineClient.outlineBatches[0]!.operationsCount).toBeGreaterThan(0);
  });

  test("property invariant: arbitrary create drafts and failure sequences satisfy zero content loss conservation", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(
          fc.record({
            draftKey: fc.stringMatching(/^[a-z0-9]{4,12}$/),
            title: fc.string({ minLength: 1, maxLength: 32 }),
            contentMarkdown: fc.string({ minLength: 1, maxLength: 80 }),
            tags: fc.array(fc.stringMatching(/^[a-z0-9]{2,8}$/), { maxLength: 3 }),
            outcomes: fc.array(
              fc.constantFrom<MockResponseSpec["ok"] extends true ? never : number | "ok" | "network">(
                "ok",
                400,
                401,
                403,
                404,
                408,
                409,
                429,
                500,
                503,
                "network",
              ),
              { minLength: 1, maxLength: 8 },
            ),
          }),
          { minLength: 1, maxLength: 5 },
        ),
        async (draftSpecs) => {
          harness!.reset();
          harness!.window.localStorage.setItem(AUTH_TOKEN_STORAGE_KEY, "tok_prop_user");

          // Ensure distinct draft keys per run
          const uniqueSpecs = draftSpecs.map((spec, idx) => ({
            ...spec,
            uniqueDraftKey: `${spec.draftKey}_${idx}`,
          }));
          const outcomeCursor = new Map<string, number>();

          for (const spec of uniqueSpecs) {
            await enqueueOfflineCreateDocumentDraft(
              WORKSPACE_SCOPE,
              spec.uniqueDraftKey,
              {
                spaceId: SPACE_ID,
                kind: "article",
                title: spec.title,
                contentMarkdown: spec.contentMarkdown,
                tags: spec.tags,
              },
              WORKSPACE_ID,
            );
            outcomeCursor.set(spec.uniqueDraftKey, 0);
          }

          const ackedDraftKeys = new Set<string>();
          const propClient = createScriptedClient({
            token: "tok_prop_user",
            onCreate: ({ idempotencyKey }) => {
              const draftKey = (idempotencyKey ?? "").replace(/^draft_/, "");
              const spec = uniqueSpecs.find((s) => s.uniqueDraftKey === draftKey)!;
              const idx = outcomeCursor.get(draftKey) ?? 0;
              outcomeCursor.set(draftKey, idx + 1);
              const nextOutcome = spec.outcomes[idx] ?? "ok";
              if (nextOutcome === "ok") {
                ackedDraftKeys.add(draftKey);
                return { ok: true };
              }
              if (nextOutcome === "network") {
                return { ok: false, networkError: "Failed to fetch" };
              }
              return {
                ok: false,
                status: nextOutcome,
                code: `ERR_${nextOutcome}`,
                message: `status ${nextOutcome}`,
              };
            },
          });

          for (let round = 0; round < 8; round += 1) {
            await flushPendingNewDocOfflineQueue(WORKSPACE_SCOPE, propClient.client);
          }

          const remaining: QueuedOfflineCreateDocument[] = listAllPendingNewDocOfflineQueueItems().map(
            (e) => e.item,
          );
          const remainingIds = new Set(remaining.map((item) => item.id.replace(/^offline_create_/, "")));

          // Conservation: every enqueued item is either acknowledged on server OR still preserved in storage
          expect(ackedDraftKeys.size + remainingIds.size).toBe(uniqueSpecs.length);
          for (const spec of uniqueSpecs) {
            const onServer = ackedDraftKeys.has(spec.uniqueDraftKey);
            const inQueue = remaining.find((item) => item.id === `offline_create_${spec.uniqueDraftKey}`);
            expect(onServer !== Boolean(inQueue)).toBe(true);
            if (inQueue) {
              expect(inQueue.input.contentMarkdown).toBe(spec.contentMarkdown);
              expect(inQueue.input.tags).toEqual(spec.tags);
              expect(inQueue.idempotencyKey).toBe(createDocumentIdempotencyKey(spec.uniqueDraftKey));
              expect(inQueue.attempts).toBeLessThanOrEqual(6);
              if (inQueue.status === "pending") {
                expect(inQueue.attempts).toBeLessThan(6);
              }
            }
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});
