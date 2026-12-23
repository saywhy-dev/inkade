import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { createDeferredResponse } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { dispatchBackgroundMessage } from "../background/router.ts";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import {
  capClipperQueueItems,
  countClipperQueueBuckets,
} from "./offline-queue-policy.ts";
import {
  clearOfflineQueueViaBackground,
  enqueueOfflineAction,
  enqueueOfflineActionViaBackground,
  flushOfflineQueueViaBackground,
  listClipperEvictedItems,
  removeOfflineQueueItemViaBackground,
  toOfflineEnqueueRequest,
} from "./offline-queue.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { recordAttemptedSyncMeta } from "./sync-protocol.ts";

const SAMPLE_ARTICLE = makeSampleArticle({ url: "https://example.com/queue-post" });

function clipPayload(n: number) {
  return {
    kind: "clip-page" as const,
    label: `Clip ${n}`,
    payload: {
      extracted: SAMPLE_ARTICLE,
      spaceId: asSpaceId("spc_inbox"),
      tags: [] as string[],
      mode: "client-dom" as const,
    },
  };
}

describe("@inkade/clipper offline queue single-writer & overflow recovery", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
    initInkadeI18n("zh-CN");
  });

  test("S11-F10: active overflow is evicted (recoverable) instead of silently dropped", () => {
    const items = Array.from({ length: 103 }, (_, index) => ({
      id: `oq_${index}`,
      kind: "ingest-url" as const,
      payload: { url: `https://example.com/${index}`, tags: [] },
      label: `Item ${index}`,
      createdAt: new Date(1_800_000_000_000 + index).toISOString(),
      attempts: 0,
      status: "pending" as const,
      nextRetryAt: null,
      lastError: null,
    }));

    const capped = capClipperQueueItems(items);
    expect(capped).toHaveLength(103);
    expect(capped.filter((item) => item.status === "evicted")).toHaveLength(3);
    // The oldest captures are the ones set aside, and they stay in the store.
    expect(capped.filter((item) => item.status === "evicted").map((item) => item.id)).toEqual([
      "oq_0",
      "oq_1",
      "oq_2",
    ]);
    expect(countClipperQueueBuckets(capped)).toMatchObject({
      activeCount: 100,
      evictedCount: 3,
    });
  });

  test("S11-F10: enqueueing past the active cap keeps every captured clip recoverable", async () => {
    for (let index = 0; index < 101; index++) {
      await enqueueOfflineAction(clipPayload(index));
    }
    expect(await loadOfflineQueueItems()).toHaveLength(101);
    const evicted = await listClipperEvictedItems();
    expect(evicted).toHaveLength(1);
    expect(evicted[0]?.label).toBe("Clip 0");
  });

  test("S11-F09: the popup hands enqueues to the background writer and never writes the queue itself", async () => {
    const requested: unknown[] = [];
    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: (msg) => {
        requested.push(msg);
        return Promise.resolve({ ok: true });
      },
    });

    const error = new TypeError("Failed to fetch");
    recordAttemptedSyncMeta(error, {
      mutationId: "mut_attempted",
      entityId: asDocumentId("doc_attempted"),
      documentId: asDocumentId("doc_attempted"),
    });
    await enqueueOfflineActionViaBackground({ ...clipPayload(1), error });

    // Nothing was written from this realm: the background is the single writer.
    expect(await loadOfflineQueueItems()).toHaveLength(0);
    expect(requested).toHaveLength(1);
    const message = requested[0] as Record<string, unknown>;
    expect(message).toMatchObject({
      type: CLIPPER_MESSAGES.enqueueOfflineAction,
      kind: "clip-page",
      label: "Clip 1",
    });
    expect((message.syncMeta as Record<string, unknown>).mutationId).toBe("mut_attempted");
    expect((message.initialError as { message?: string }).message).toContain("Failed to fetch");
  });

  test("S11-F09: the background enqueue route is the single writer and rejects storage failures", async () => {
    const deferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.enqueueOfflineAction, ...clipPayload(2) },
        { tabId: 3 },
        deferred.sendResponse,
      ),
    ).toBe(true);
    // P2-23: the acknowledgement ships the authoritative, revisioned queue snapshot.
    const ack = (await deferred.promise) as {
      readonly ok: boolean;
      readonly snapshot?: {
        readonly revision: number;
        readonly scopeKey: string | null;
        readonly items: readonly { readonly label: string }[];
        readonly counts: { readonly total: number };
      };
    };
    expect(ack.ok).toBe(true);
    expect(ack.snapshot?.items.map((item) => item.label)).toEqual(["Clip 2"]);
    expect(ack.snapshot?.counts.total).toBe(1);
    expect(ack.snapshot?.revision).toBeGreaterThan(0);
    const stored = await loadOfflineQueueItems();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.label).toBe("Clip 2");

    // A second write strictly increases the revision the surfaces order snapshots by.
    const second = createDeferredResponse();
    dispatchBackgroundMessage(
      { type: CLIPPER_MESSAGES.enqueueOfflineAction, ...clipPayload(21) },
      { tabId: 3 },
      second.sendResponse,
    );
    const secondAck = (await second.promise) as {
      readonly snapshot?: { readonly revision: number; readonly counts: { readonly total: number } };
    };
    expect(secondAck.snapshot?.counts.total).toBe(2);
    expect(secondAck.snapshot?.revision).toBeGreaterThan(ack.snapshot?.revision ?? 0);

    // Quota failure is reported instead of silently losing the capture.
    webExt.local.set = () =>
      Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError"));
    const failed = createDeferredResponse();
    dispatchBackgroundMessage(
      { type: CLIPPER_MESSAGES.enqueueOfflineAction, ...clipPayload(3) },
      { tabId: 3 },
      failed.sendResponse,
    );
    expect(await failed.promise).toEqual({
      ok: false,
      error: "STORAGE_QUOTA_EXCEEDED",
    });
  });

  test("S11-F09: enqueue and flush fall back locally only when no background worker is reachable", async () => {
    webExt.restore();
    webExt = installWebExtMock({ runtimeSendMessage: () => Promise.resolve(undefined) });

    await enqueueOfflineActionViaBackground(clipPayload(4));
    expect((await loadOfflineQueueItems()).map((item) => item.label)).toEqual(["Clip 4"]);

    const flushed = await flushOfflineQueueViaBackground({
      sync: { push: () => Promise.resolve({ results: [] }) },
    } as never);
    expect(flushed.remaining).toBeGreaterThanOrEqual(0);
  });

  test("S11-F09: an offline flush is delegated to the worker acknowledgement", async () => {
    webExt.restore();
    const flushSnapshot = {
      revision: 41,
      scopeKey: "https://api.inkade.test::abc",
      items: [],
      counts: { pending: 0, retryWait: 0, deadLetter: 0, evicted: 0, total: 0 },
    };
    webExt = installWebExtMock({
      runtimeSendMessage: (msg) => {
        expect(msg).toEqual({ type: CLIPPER_MESSAGES.flushOfflineQueue });
        return Promise.resolve({
          ok: true,
          synced: 2,
          remaining: 1,
          lastError: "HTTP 500",
          snapshot: flushSnapshot,
        });
      },
    });

    const res = await flushOfflineQueueViaBackground({} as never);
    expect(res).toMatchObject({ synced: 2, remaining: 1, lastError: "HTTP 500" });
    // The surface projects the post-flush snapshot the worker measured, not a local recount.
    expect(res.snapshot).toMatchObject({
      revision: 41,
      scopeKey: flushSnapshot.scopeKey,
      counts: { total: 0 },
    });
  });

  test("S11-F09: explicit worker flush failure throws instead of replaying the queue in the UI realm", async () => {
    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: (msg) => {
        expect(msg).toEqual({ type: CLIPPER_MESSAGES.flushOfflineQueue });
        return Promise.resolve({ ok: false, error: "worker flush failed" });
      },
    });
    let clientTouched = false;
    const client = {
      sync: {
        push: () => {
          clientTouched = true;
          return Promise.resolve({ results: [] });
        },
      },
    } as never;
    const error = await flushOfflineQueueViaBackground(client).then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    expect(error).toBe("worker flush failed");
    expect(clientTouched).toBe(false);
  });

  test("S11-F09: clear/remove routes execute in the background single writer and client helpers use them", async () => {
    const keep = await enqueueOfflineAction(clipPayload(11));
    const removeMe = await enqueueOfflineAction(clipPayload(12));

    const removeAck = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.removeOfflineQueueItem, id: removeMe.id },
        { tabId: 2 },
        removeAck.sendResponse,
      ),
    ).toBe(true);
    const removedResult = (await removeAck.promise) as {
      readonly ok: boolean;
      readonly snapshot?: { readonly items: readonly { readonly id: string }[] };
    };
    expect(removedResult.ok).toBe(true);
    expect(removedResult.snapshot?.items.map((item) => item.id)).toEqual([keep.id]);
    expect((await loadOfflineQueueItems()).map((item) => item.id)).toEqual([keep.id]);

    const clearAck = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.clearOfflineQueue },
        { tabId: 2 },
        clearAck.sendResponse,
      ),
    ).toBe(true);
    const clearedResult = (await clearAck.promise) as {
      readonly ok: boolean;
      readonly snapshot?: { readonly items: readonly unknown[] };
    };
    expect(clearedResult.ok).toBe(true);
    expect(clearedResult.snapshot?.items).toEqual([]);
    expect(await loadOfflineQueueItems()).toEqual([]);

    // UI helpers send worker messages and never bypass them with a local write when worker replies.
    const requested: unknown[] = [];
    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: (msg) => {
        requested.push(msg);
        if ((msg as { type?: string }).type === CLIPPER_MESSAGES.clearOfflineQueue) {
          return Promise.resolve({
            ok: true,
            snapshot: {
              revision: 9,
              scopeKey: null,
              items: [],
              counts: { pending: 0, retryWait: 0, deadLetter: 0, evicted: 0, total: 0 },
            },
          });
        }
        return Promise.resolve({
          ok: true,
          snapshot: {
            revision: 10,
            scopeKey: null,
            items: [],
            counts: { pending: 0, retryWait: 0, deadLetter: 0, evicted: 0, total: 0 },
          },
        });
      },
    });
    await clearOfflineQueueViaBackground();
    await removeOfflineQueueItemViaBackground("oq_x");
    expect(requested).toEqual([
      { type: CLIPPER_MESSAGES.clearOfflineQueue },
      { type: CLIPPER_MESSAGES.removeOfflineQueueItem, id: "oq_x" },
    ]);
  });

  test("toOfflineEnqueueRequest keeps deterministic retry metadata across the message boundary", () => {
    const error = new TypeError("Failed to fetch");
    recordAttemptedSyncMeta(error, { mutationId: "mut_1", entityId: "doc_1" });
    const request = toOfflineEnqueueRequest({ ...clipPayload(5), error }, "2026-12-01T00:00:00.000Z");
    expect(request.syncMeta).toMatchObject({ mutationId: "mut_1", entityId: "doc_1" });
    expect(request.initialError).toMatchObject({ message: "Failed to fetch" });

    const explicitErr = {
      kind: "network" as const,
      retryable: true,
      message: "Custom initial error",
      at: "2026-12-01T00:00:00.000Z",
    };
    const explicitReq = toOfflineEnqueueRequest({
      ...clipPayload(6),
      initialError: explicitErr,
    });
    expect(explicitReq.initialError).toEqual(explicitErr);
    expect("syncMeta" in explicitReq).toBe(false);
  });

  test("background enqueue propagates worker errors and flush forwards optional counters accurately", async () => {
    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false, error: "Storage locked" }),
    });
    const lockedErr = await enqueueOfflineActionViaBackground(clipPayload(7)).then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    expect(lockedErr).toBe("Storage locked");

    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false }),
    });
    const fallbackErr = await enqueueOfflineActionViaBackground(clipPayload(8)).then(
      () => null,
      (err: unknown) => (err instanceof Error ? err.message : String(err)),
    );
    expect(fallbackErr).toBe("Failed to enqueue offline action");

    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.resolve({ ok: true, synced: 1, remaining: 2, deadLetterCount: 1 }),
    });
    const withDeadLetter = await flushOfflineQueueViaBackground({} as never);
    expect(withDeadLetter.deadLetterCount).toBe(1);
    expect("lastError" in withDeadLetter).toBe(false);

    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: true, synced: 1, remaining: 0 }),
    });
    const cleanFlush = await flushOfflineQueueViaBackground({} as never);
    expect("deadLetterCount" in cleanFlush).toBe(false);
    expect("lastError" in cleanFlush).toBe(false);
  });
});
