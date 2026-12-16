import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { InkadeApiError, isRetryableOfflineStatus, type InkadeClient } from "@inkade/sdk";
import fc from "fast-check";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import type { ClipperOfflineQueueItem } from "../shared/storage/types.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import {
  capClipperQueueItems,
  classifyOfflineMutationError,
  computeOfflineNextRetryAt,
  computeOfflineRetryBackoffMs,
  countClipperQueueBuckets,
  DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS,
  DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS,
} from "./offline-queue-policy.ts";
import { enqueueOfflineAction, flushOfflineQueue } from "./offline-queue.ts";

const PBT_SYNC = { seed: 42, numRuns: 100 } as const;
const PBT_ASYNC = { seed: 42, numRuns: 50 } as const;

type SimulatedHttpStatus = 200 | 400 | 401 | 409 | 429 | 503;

const SIMULATED_STATUSES: readonly SimulatedHttpStatus[] = [200, 400, 401, 409, 429, 503];

const clipUrlSlugArb = fc.stringMatching(/^[a-z0-9_-]{1,20}$/);

const clipTitleArb = fc.oneof(
  fc.string({ minLength: 1, maxLength: 48 }),
  fc.constantFrom(
    "离线剪藏内容 · 中文测试",
    "Offline clip with 🚀 emoji & `code`",
    "# Heading\n\n- [ ] Task item",
    "snake_case_identifier_v2",
  ),
);

describe("apps/clipper offline-queue-policy property-based & boundary invariants", () => {
  let webExt: InstalledWebExtMock | null = null;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt?.restore();
    webExt = null;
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
    expect(classifyOfflineMutationError({ message: "   " })).toEqual({
      classification: "retryable",
      message: '{"message":"   "}',
    });
    expect(classifyOfflineMutationError({ message: 42 })).toEqual({
      classification: "retryable",
      message: '{"message":42}',
    });
    expect(classifyOfflineMutationError({ status: "400", message: "string status" })).toEqual({
      classification: "retryable",
      message: "string status",
    });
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

  test("capClipperQueueItems preserves zero item deletion, enforces dead-letter capacity, and normalizes non-positive caps", () => {
    expect(DEFAULT_OFFLINE_MAX_DEAD_LETTER_ITEMS).toBe(200);
    expect(DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS).toBe(10);

    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 12 }),
        fc.integer({ min: 0, max: 6 }),
        fc.integer({ min: 1, max: 5 }),
        (deadCount, activeCount, cap) => {
          const items: ClipperOfflineQueueItem[] = [];
          for (let i = 0; i < deadCount; i += 1) {
            const ts = `2026-12-01T00:00:${String(i).padStart(2, "0")}.000Z`;
            items.push({
              id: `oq_dead_${i}`,
              kind: "ingest-url",
              label: `Dead ${i}`,
              payload: { url: `https://example.com/dead/${i}`, tags: [] },
              createdAt: ts,
              attempts: 1,
              status: "dead_letter",
              nextRetryAt: null,
              lastError: { status: 400, message: "Invalid", at: ts },
            });
          }
          for (let j = 0; j < activeCount; j += 1) {
            items.push({
              id: `oq_act_${j}`,
              kind: "ingest-url",
              label: `Act ${j}`,
              payload: { url: `https://example.com/act/${j}`, tags: [] },
              createdAt: `2026-12-02T00:00:${String(j).padStart(2, "0")}.000Z`,
              attempts: 0,
              status: "pending",
              nextRetryAt: null,
              lastError: null,
            });
          }

          const capped = capClipperQueueItems(items, cap);
          expect(capped).toHaveLength(items.length);
          const buckets = countClipperQueueBuckets(capped);
          expect(buckets.activeCount).toBe(activeCount);
          expect(buckets.deadLetterCount).toBe(Math.min(deadCount, cap));
          expect(buckets.evictedCount).toBe(Math.max(0, deadCount - cap));
        },
      ),
      PBT_SYNC,
    );

    fc.assert(
      fc.property(fc.integer({ min: -50, max: 0 }), (nonPositiveCap) => {
        const items: ClipperOfflineQueueItem[] = [
          {
            id: "oq_nonpos_1",
            kind: "ingest-url",
            label: "Keep me",
            payload: { url: "https://example.com/keep", tags: [] },
            createdAt: "2026-12-01T00:00:00.000Z",
            attempts: 1,
            status: "dead_letter",
            nextRetryAt: null,
            lastError: { status: 400, message: "Invalid", at: "2026-12-01T00:00:00.000Z" },
          },
        ];
        const capped = capClipperQueueItems(items, nonPositiveCap);
        expect(countClipperQueueBuckets(capped).deadLetterCount).toBe(1);
        expect(countClipperQueueBuckets(capped).evictedCount).toBe(0);
      }),
      PBT_SYNC,
    );
  });

  test("flushOfflineQueue preserves zero content loss conservation and FIFO halt under arbitrary enqueue & HTTP status sequences", async () => {
    const itemSpecArb = fc.record({
      slug: clipUrlSlugArb,
      title: clipTitleArb,
      tags: fc.array(fc.stringMatching(/^[a-z0-9_-]{1,8}$/), { maxLength: 3 }),
    });

    await fc.assert(
      fc.asyncProperty(
        fc.array(itemSpecArb, { minLength: 1, maxLength: 8 }),
        fc.array(fc.constantFrom<SimulatedHttpStatus>(...SIMULATED_STATUSES), {
          minLength: 1,
          maxLength: 20,
        }),
        fc.integer({ min: 1, max: 4 }),
        fc.array(
          fc.record({
            advanceMs: fc.constantFrom(0, 500, 1_000, 5_000, 600_000),
            respectBackoff: fc.boolean(),
          }),
          { minLength: 1, maxLength: 6 },
        ),
        async (specs, statuses, maxDeadLetterItems, flushSteps) => {
          await saveOfflineQueueItems([]);
          const enqueuedLabels = new Map<string, string>();
          const enqueuedUrls = new Map<string, string>();

          for (let i = 0; i < specs.length; i += 1) {
            const spec = specs[i]!;
            const url = `https://example.com/pbt/${i}/${spec.slug}`;
            const label = spec.title.trim() || `clip-${i}`;
            const queued = await enqueueOfflineAction({
              kind: "ingest-url",
              label,
              payload: { url, title: spec.title, tags: spec.tags },
            });
            enqueuedLabels.set(queued.id, queued.label);
            enqueuedUrls.set(queued.id, url);
          }

          let statusCursor = 0;
          const client = {
            clips: {
              ingestUrl(input: { url: string }) {
                const status = statuses[statusCursor % statuses.length] ?? 200;
                statusCursor += 1;
                if (status === 200) {
                  return Promise.resolve({ document: { id: `doc_${statusCursor}`, url: input.url } });
                }
                return Promise.reject(new InkadeApiError(status, `CODE_${status}`, `HTTP ${status}`));
              },
            },
          } as unknown as InkadeClient;

          let totalSynced = 0;
          let nowMs = Date.parse("2026-12-06T00:00:00.000Z");
          const totalEnqueued = enqueuedLabels.size;

          for (const step of flushSteps) {
            nowMs += step.advanceMs;
            const res = await flushOfflineQueue(client, {
              now: nowMs,
              respectBackoff: step.respectBackoff,
              maxDeadLetterItems,
            });
            totalSynced += res.synced;

            const stored = await loadOfflineQueueItems();
            const buckets = countClipperQueueBuckets(stored);
            expect(res.remaining).toBe(buckets.activeCount);
            expect(buckets.deadLetterCount).toBeLessThanOrEqual(maxDeadLetterItems);
            expect(totalSynced + stored.length).toBe(totalEnqueued);

            for (const item of stored) {
              expect(item.label).toBe(enqueuedLabels.get(item.id)!);
              if (item.kind === "ingest-url") {
                expect(item.payload.url).toBe(enqueuedUrls.get(item.id)!);
              }
              if (item.status === "retry_wait") {
                expect(item.attempts).toBeGreaterThanOrEqual(1);
                expect(item.attempts).toBeLessThan(DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS);
                expect(item.nextRetryAt).not.toBeNull();
                expect(Number.isFinite(Date.parse(item.nextRetryAt!))).toBe(true);
              }
            }
          }
        },
      ),
      PBT_ASYNC,
    );
  });
});
