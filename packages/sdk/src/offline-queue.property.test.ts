import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentRecord } from "@inkade/core";
import fc from "fast-check";
import { InkadeClient } from "./client.ts";
import { InkadeApiError } from "./errors.ts";
import type { FetchLike } from "./http-transport.ts";
import {
  classifyOfflineMutationError,
  compareOfflineQueuedMutations,
  computeOfflineNextRetryAt,
  computeOfflineRetryBackoffMs,
  DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS,
  enqueueOfflineMutationWithCache,
  flushOfflineMutationQueue,
  formatDeadLetterAsMarkdown,
  isRetryableOfflineStatus,
  listActiveMutations,
  listDeadLetterMutations,
  listEvictedMutations,
  MemoryOfflineCacheBackend,
  type OfflineMutationPayload,
  type OfflineQueuedMutation,
} from "./offline-queue.ts";
import { apiErrorResponse, jsonResponse, makeTestDocument } from "./test-helpers.ts";

const PBT_SYNC = { seed: 42, numRuns: 100 } as const;
const PBT_ASYNC = { seed: 42, numRuns: 80 } as const;

type SimulatedHttpStatus = 200 | 400 | 401 | 409 | 429 | 503;

const SIMULATED_STATUSES: readonly SimulatedHttpStatus[] = [200, 400, 401, 409, 429, 503];

const contentTextArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 48 }),
  fc.constantFrom(
    "离线草稿内容 · 中文测试",
    "Offline note with 🚀 emoji & `code`",
    "# Heading\n\n- [ ] Task item",
    "snake_case_identifier_v2",
  ),
);

function buildPayload(
  kind: OfflineMutationPayload["kind"],
  index: number,
  body: string,
  tags: string[],
): OfflineMutationPayload {
  const workspaceId = asWorkspaceId("ws_pbt");
  const documentId = asDocumentId(`doc_pbt_${index}`);
  if (kind === "create_document") {
    return {
      kind: "create_document",
      workspaceId,
      input: {
        spaceId: asSpaceId("spc_inbox"),
        kind: "clip",
        title: `Title ${index}`,
        contentMarkdown: body,
        tags,
      },
    };
  }
  if (kind === "update_document") {
    return {
      kind: "update_document",
      workspaceId,
      documentId,
      input: {
        title: `Updated ${index}`,
        contentMarkdown: body,
        tags,
        expectedVersion: 1,
      },
    };
  }
  if (kind === "batch_outline") {
    return {
      kind: "batch_outline",
      workspaceId,
      documentId,
      input: {
        documentId,
        operations: [{ op: "create", parentNodeId: null, contentMarkdown: body }],
      },
    };
  }
  return {
    kind: "daily_append",
    workspaceId,
    date: "2026-12-06",
    input: {
      contentMarkdown: body,
      checked: null,
      authorType: "human",
    },
  };
}

function extractPreservedBody(mutation: OfflineMutationPayload): string {
  if (mutation.kind === "create_document") return mutation.input.contentMarkdown ?? "";
  if (mutation.kind === "update_document") return mutation.input.contentMarkdown ?? "";
  if (mutation.kind === "daily_append") return mutation.input.contentMarkdown;
  const firstOp = mutation.input.operations[0];
  return firstOp && "contentMarkdown" in firstOp && typeof firstOp.contentMarkdown === "string"
    ? firstOp.contentMarkdown
    : "";
}

function buildSuccessResponse(url: string, method: string, bodyText: string): Response {
  if (url.includes("/api/v1/documents/daily/") && method === "GET") {
    return jsonResponse({
      document: makeTestDocument({
        id: asDocumentId("doc_daily_pbt"),
        kind: "outline",
        dailyDate: "2026-12-06",
      }),
      nodes: [],
      bindings: [],
    });
  }
  if (url.endsWith("/api/v1/outline-nodes") && method === "POST") {
    return jsonResponse(
      {
        node: {
          id: "nod_pbt_1",
          documentId: "doc_daily_pbt",
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "ok",
          contentText: "ok",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          createdAt: "2026-12-06T00:00:00.000Z",
          updatedAt: "2026-12-06T00:00:00.000Z",
          deletedAt: null,
        },
      },
      201,
    );
  }
  if (url.endsWith("/api/v1/outline-nodes/batch") && method === "POST") {
    const parsed = bodyText ? (JSON.parse(bodyText) as { documentId?: string }) : {};
    return jsonResponse({
      documentId: parsed.documentId ?? "doc_pbt_0",
      tempIdMap: {},
      created: [],
      updated: [],
      moved: [],
      deletedIds: [],
      nodes: [],
    });
  }
  if (url.includes("/api/v1/documents/") && method === "PATCH") {
    const idPart = url.split("/api/v1/documents/")[1] ?? "doc_pbt_0";
    return jsonResponse({
      document: makeTestDocument({ id: asDocumentId(idPart), version: 2 }),
    });
  }
  return jsonResponse({ document: makeTestDocument({ id: asDocumentId("doc_created_pbt") }) }, 201);
}

describe("packages/sdk offline-queue property-based invariants", () => {
  test("zero content loss conservation, dead-letter cap, and FIFO halt under arbitrary enqueue and HTTP status sequences", async () => {
    const itemSpecArb = fc.record({
      kind: fc.constantFrom<OfflineMutationPayload["kind"]>(
        "create_document",
        "update_document",
        "batch_outline",
        "daily_append",
      ),
      body: contentTextArb,
      tags: fc.array(fc.stringMatching(/^[a-z0-9_-]{1,8}$/), { maxLength: 3 }),
    });

    await fc.assert(
      fc.asyncProperty(
        fc.array(itemSpecArb, { minLength: 1, maxLength: 10 }),
        fc.array(fc.constantFrom<SimulatedHttpStatus>(...SIMULATED_STATUSES), {
          minLength: 1,
          maxLength: 24,
        }),
        fc.integer({ min: 1, max: 4 }),
        fc.integer({ min: 1, max: 5 }),
        fc.array(
          fc.record({
            advanceMs: fc.constantFrom(0, 500, 1_000, 5_000, 600_000),
            respectBackoff: fc.boolean(),
          }),
          { minLength: 1, maxLength: 8 },
        ),
        async (specs, statuses, maxRetryAttempts, maxDeadLetterItems, flushSteps) => {
          const backend = new MemoryOfflineCacheBackend();
          const enqueuedBodies = new Map<string, string>();
          const enqueuedIds: string[] = [];

          for (let i = 0; i < specs.length; i += 1) {
            const spec = specs[i]!;
            const mutationId = `mut_pbt_${i}`;
            const payload = buildPayload(spec.kind, i, spec.body, spec.tags);
            await enqueueOfflineMutationWithCache(backend, payload, mutationId);
            enqueuedIds.push(mutationId);
            enqueuedBodies.set(mutationId, spec.body);
          }

          let statusCursor = 0;
          const serverDocsById = new Map<string, DocumentRecord>();
          const fetchFn: FetchLike = (input, init) => {
            const url =
              typeof input === "string"
                ? input
                : input instanceof URL
                  ? input.toString()
                  : input.url;
            const method = (init?.method ?? "GET").toUpperCase();
            const bodyText = typeof init?.body === "string" ? init.body : "";

            // 409 conflict pull-back: GET /api/v1/documents/:id (excluding /daily/)
            if (
              method === "GET" &&
              url.includes("/api/v1/documents/") &&
              !url.includes("/api/v1/documents/daily/")
            ) {
              const idPart = url.split("/api/v1/documents/")[1] ?? "doc_pbt_0";
              const doc = makeTestDocument({
                id: asDocumentId(idPart),
                version: 42,
                contentMarkdown: `Server latest for ${idPart}`,
              });
              serverDocsById.set(idPart, doc);
              return Promise.resolve(jsonResponse({ document: doc }));
            }

            // For daily_append: only consume a response status on the GET /daily/ probe when failing,
            // or succeed through both GET /daily/ and POST /outline-nodes on 200.
            if (url.endsWith("/api/v1/outline-nodes") && method === "POST") {
              return Promise.resolve(buildSuccessResponse(url, method, bodyText));
            }

            const status = statuses[statusCursor % statuses.length] ?? 200;
            statusCursor += 1;

            if (status === 200) {
              return Promise.resolve(buildSuccessResponse(url, method, bodyText));
            }
            return Promise.resolve(apiErrorResponse(status, `CODE_${status}`, `HTTP ${status}`));
          };

          const client = new InkadeClient({
            baseUrl: "http://127.0.0.1:3456",
            fetch: fetchFn,
          });

          const totalApplied = new Set<string>();
          let nowMs = Date.parse("2026-12-06T00:00:00.000Z");

          for (const step of flushSteps) {
            nowMs += step.advanceMs;
            const res = await flushOfflineMutationQueue(backend, client, {
              now: nowMs,
              respectBackoff: step.respectBackoff,
              maxRetryAttempts,
              maxDeadLetterItems,
            });

            for (const id of res.applied) {
              // Each enqueued mutation can be applied at most once
              expect(totalApplied.has(id)).toBe(false);
              totalApplied.add(id);
            }

            const active = await listActiveMutations(backend);
            const dead = await listDeadLetterMutations(backend);
            const evicted = await listEvictedMutations(backend);
            const allStored = await backend.listMutations();

            // Exact partition & zero content loss conservation:
            // applied ∪ active ∪ dead_letter ∪ evicted === totalEnqueued
            const activeIds = new Set(active.map((m) => m.id));
            const deadIds = new Set(dead.map((m) => m.id));
            const evictedIds = new Set(evicted.map((m) => m.id));

            expect(res.remaining).toBe(active.length);
            expect(res.deadLetterCount).toBe(dead.length);
            expect(dead.length).toBeLessThanOrEqual(maxDeadLetterItems);
            expect(active.length + dead.length + evicted.length).toBe(allStored.length);
            expect(totalApplied.size + active.length + dead.length + evicted.length).toBe(
              enqueuedIds.length,
            );

            for (const id of enqueuedIds) {
              const memberships =
                Number(totalApplied.has(id)) +
                Number(activeIds.has(id)) +
                Number(deadIds.has(id)) +
                Number(evictedIds.has(id));
              expect(memberships).toBe(1);
            }

            // Every unapplied mutation retains its exact original user content and valid state metadata
            for (const stored of allStored) {
              expect(extractPreservedBody(stored)).toBe(enqueuedBodies.get(stored.id)!);
              if (stored.status === "retry_wait") {
                expect(stored.attempts).toBeGreaterThanOrEqual(1);
                expect(stored.attempts).toBeLessThan(maxRetryAttempts);
                expect(stored.nextRetryAt).not.toBeNull();
                expect(Number.isFinite(Date.parse(stored.nextRetryAt))).toBe(true);
              }
            }

            // Every 409 conflict for document-targeted mutations pulls latest serverDocument into cache
            for (const conflict of res.conflicts) {
              expect(conflict.status).toBe(409);
              if (
                conflict.mutation.kind === "update_document" ||
                conflict.mutation.kind === "batch_outline"
              ) {
                expect(conflict.serverDocument?.version).toBe(42);
                const cached = await backend.getDocument(conflict.mutation.documentId);
                expect(cached?.version).toBe(42);
              }
            }

            // If any retryable error occurred in this flush, it must be the final failure (FIFO halted)
            const retryableFailures = res.failed.filter((f) => f.retryable);
            expect(retryableFailures.length).toBeLessThanOrEqual(1);
            if (retryableFailures.length === 1) {
              expect(res.failed[res.failed.length - 1]?.retryable).toBe(true);
            }
          }
        },
      ),
      PBT_ASYNC,
    );
  });

  test("exponential backoff is monotonic non-decreasing, bounded within [baseMs, maxMs], and aligns with nextRetryAt", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        fc.integer({ min: 0, max: 25 }),
        fc.integer({ min: 0, max: 25 }),
        fc.integer({ min: 1_700_000_000_000, max: 1_900_000_000_000 }),
        (baseMs, extraMaxMs, rawA, rawB, nowMs) => {
          const maxMs = baseMs + extraMaxMs;
          const a1 = Math.min(rawA, rawB);
          const a2 = Math.max(rawA, rawB);

          const b1 = computeOfflineRetryBackoffMs(a1, baseMs, maxMs);
          const b2 = computeOfflineRetryBackoffMs(a2, baseMs, maxMs);

          expect(b1).toBeGreaterThanOrEqual(baseMs);
          expect(b1).toBeLessThanOrEqual(maxMs);
          expect(b2).toBeGreaterThanOrEqual(b1);
          expect(b2).toBeLessThanOrEqual(maxMs);

          // Exponent clamps at 10 (attempts >= 11 saturate identically)
          if (a1 >= 11) {
            expect(b1).toBe(computeOfflineRetryBackoffMs(11, baseMs, maxMs));
          }

          const nextIso = computeOfflineNextRetryAt(a1, nowMs);
          expect(Date.parse(nextIso)).toBe(nowMs + computeOfflineRetryBackoffMs(a1));
        },
      ),
      PBT_SYNC,
    );
  });

  test("compareOfflineQueuedMutations defines a total order (queuedAt > sequence > id) without NaN", () => {
    const mutationArb = fc
      .record({
        id: fc.stringMatching(/^mut_[a-z0-9]{1,6}$/),
        queuedAt: fc.constantFrom(
          "2026-12-06T00:00:00.000Z",
          "2026-12-06T00:00:00.001Z",
          "2026-12-06T00:00:00.002Z",
        ),
        sequence: fc.option(fc.integer({ min: 0, max: 5 }), { nil: undefined }),
      })
      .map(
        ({ id, queuedAt, sequence }): OfflineQueuedMutation => ({
          id,
          queuedAt,
          ...(sequence !== undefined ? { sequence } : {}),
          attempts: 0,
          status: "pending",
          kind: "daily_append",
          workspaceId: asWorkspaceId("ws_pbt"),
          date: "2026-12-06",
          input: { contentMarkdown: id },
        }),
      );

    fc.assert(
      fc.property(mutationArb, mutationArb, mutationArb, (a, b, c) => {
        expect(compareOfflineQueuedMutations(a, a)).toBe(0);

        const ab = compareOfflineQueuedMutations(a, b);
        const ba = compareOfflineQueuedMutations(b, a);
        const bc = compareOfflineQueuedMutations(b, c);
        const ac = compareOfflineQueuedMutations(a, c);

        expect(Number.isFinite(ab)).toBe(true);
        expect(Math.sign(ab)).toBe(-Math.sign(ba));
        if (ab <= 0 && bc <= 0) {
          expect(ac).toBeLessThanOrEqual(0);
        }

        // Strict tie-breaker precedence: queuedAt > sequence (when both defined) > id
        const byTime = a.queuedAt.localeCompare(b.queuedAt);
        if (byTime !== 0) {
          expect(Math.sign(ab)).toBe(Math.sign(byTime));
        } else if (
          a.sequence !== undefined &&
          b.sequence !== undefined &&
          a.sequence !== b.sequence
        ) {
          expect(Math.sign(ab)).toBe(Math.sign(a.sequence - b.sequence));
        } else {
          expect(Math.sign(ab)).toBe(Math.sign(a.id.localeCompare(b.id)));
        }
      }),
      PBT_SYNC,
    );
  });

  test("classifyOfflineMutationError matches isRetryableOfflineStatus across all HTTP codes and never throws on arbitrary errors", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 699 }),
        fc.option(fc.stringMatching(/^[A-Z_]{3,16}$/), { nil: undefined }),
        fc.string({ minLength: 1, maxLength: 40 }),
        (status, code, message) => {
          const expectedRetryable =
            status === 0 || status === 401 || status === 408 || status === 429 || status >= 500;
          expect(isRetryableOfflineStatus(status)).toBe(expectedRetryable);

          const apiErr = new InkadeApiError(status, code ?? "ERR", message);
          const classifiedApi = classifyOfflineMutationError(apiErr);
          expect(classifiedApi.classification).toBe(
            expectedRetryable ? "retryable" : "dead_letter",
          );
          expect(classifiedApi.status).toBe(status);
          expect(classifiedApi.code).toBe(code ?? "ERR");
          expect(classifiedApi.message).toBe(message);

          const plainObj = {
            status,
            ...(code !== undefined ? { code } : {}),
            message,
          };
          const classifiedPlain = classifyOfflineMutationError(plainObj);
          expect(classifiedPlain.classification).toBe(
            expectedRetryable ? "retryable" : "dead_letter",
          );
          expect(classifiedPlain.status).toBe(status);
          expect(classifiedPlain.code).toBe(code);
        },
      ),
      PBT_SYNC,
    );

    const arbitraryThrownArb = fc.oneof(
      fc.string(),
      fc.integer(),
      fc.boolean(),
      fc.bigInt(),
      fc.constant(null),
      fc.constant(undefined),
      fc.record({ message: fc.oneof(fc.string(), fc.integer(), fc.constant(null)) }),
    );

    fc.assert(
      fc.property(arbitraryThrownArb, (thrown) => {
        const res = classifyOfflineMutationError(thrown);
        expect(res.classification).toBe("retryable");
        expect(typeof res.message).toBe("string");
      }),
      PBT_SYNC,
    );
  });

  test("formatDeadLetterAsMarkdown preserves content and tag formatting across all mutation kinds", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<OfflineMutationPayload["kind"]>(
          "create_document",
          "update_document",
          "batch_outline",
          "daily_append",
        ),
        contentTextArb,
        fc.array(fc.stringMatching(/^[a-z0-9_-]{1,10}$/), { maxLength: 4 }),
        fc.boolean(),
        (kind, body, tags, includeError) => {
          const payload = buildPayload(kind, 1, body, tags);
          const mutation: OfflineQueuedMutation = includeError
            ? {
                ...payload,
                id: "mut_fmt",
                queuedAt: "2026-12-06T00:00:00.000Z",
                attempts: 1,
                status: "dead_letter",
                nextRetryAt: null,
                lastError: {
                  status: 400,
                  code: "BAD_REQUEST",
                  message: "Invalid input",
                  at: "2026-12-06T00:00:01.000Z",
                },
              }
            : {
                ...payload,
                id: "mut_fmt",
                queuedAt: "2026-12-06T00:00:00.000Z",
                attempts: 1,
                status: "evicted",
                nextRetryAt: null,
              };

          const md = formatDeadLetterAsMarkdown(mutation);
          expect(md).toContain(body.trimEnd());
          expect(md).toContain(includeError ? "HTTP 400 · BAD_REQUEST · Invalid input" : "none");

          if (kind === "create_document" || kind === "update_document") {
            if (tags.length === 0) {
              expect(md).not.toContain("- Tags:");
            } else {
              for (const tag of tags) {
                expect(md).toContain(`#${tag}`);
              }
            }
          }
          if (kind === "batch_outline") {
            expect(md).toContain("# Outline Batch (");
            expect(md).toContain("- [create] ");
          }
        },
      ),
      PBT_SYNC,
    );
  });

  test("non-positive maxDeadLetterItems falls back to DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: -50, max: 0 }), async (nonPositiveCap) => {
        const backend = new MemoryOfflineCacheBackend();
        await enqueueOfflineMutationWithCache(
          backend,
          buildPayload("daily_append", 0, "keep me", []),
          "mut_nonpos_cap",
        );
        const client = new InkadeClient({
          baseUrl: "http://127.0.0.1:3456",
          fetch: () => Promise.resolve(apiErrorResponse(400, "BAD_REQUEST", "Invalid")),
        });
        const res = await flushOfflineMutationQueue(backend, client, {
          maxDeadLetterItems: nonPositiveCap,
        });
        expect(res.deadLetterCount).toBe(1);
        expect(res.deadLetterCount).toBeLessThanOrEqual(DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS);
      }),
      { seed: 42, numRuns: 80 },
    );
  });
});
