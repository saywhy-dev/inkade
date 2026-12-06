import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { InkadeApiError, type InkadeClient } from "@inkade/sdk";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import {
  ChromeStorageOfflineBackend,
  clearOfflineQueue,
  countClipperQueueBuckets,
  discardClipperDeadLetterItem,
  enqueueOfflineAction,
  flushOfflineQueue,
  formatClipperQueueItemAsMarkdown,
  isRetryableNetworkError,
  listClipperDeadLetterItems,
  listClipperEvictedItems,
  removeOfflineQueueItem,
  retryClipperDeadLetterItem,
  retryOfflineQueueItem,
} from "./offline-queue.ts";

const FIXED_NOW_MS = 1_800_000_000_000;

describe("apps/clipper offline-queue classification, daily append & dead-letter", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  test("401/408/429 are classified as retryable and pause Clipper FIFO queue immediately", async () => {
    expect(isRetryableNetworkError(new InkadeApiError(401, "UNAUTHORIZED", "expired"))).toBe(true);
    expect(isRetryableNetworkError(new InkadeApiError(408, "TIMEOUT", "timeout"))).toBe(true);
    expect(isRetryableNetworkError(new InkadeApiError(429, "RATE_LIMITED", "slow down"))).toBe(true);
    expect(isRetryableNetworkError(new InkadeApiError(400, "BAD_REQUEST", "invalid"))).toBe(false);
    expect(isRetryableNetworkError(new InkadeApiError(409, "CONFLICT", "conflict"))).toBe(false);

    for (let i = 1; i <= 5; i++) {
      await enqueueOfflineAction({
        kind: "ingest-url",
        label: `Clip ${i}`,
        payload: { url: `https://example.com/${i}`, tags: [] },
      });
    }

    const called: string[] = [];
    const client = {
      clips: {
        ingestUrl(input: { url: string }) {
          called.push(input.url);
          return Promise.reject(new InkadeApiError(401, "UNAUTHORIZED", "Token expired"));
        },
      },
    } as unknown as InkadeClient;

    const res = await flushOfflineQueue(client, { now: FIXED_NOW_MS });
    expect(called).toEqual(["https://example.com/1"]);
    expect(res.synced).toBe(0);
    expect(res.remaining).toBe(5);

    const stored = await loadOfflineQueueItems();
    expect(stored).toHaveLength(5);
    expect(stored[0]?.status).toBe("retry_wait");
    expect(stored[0]?.nextRetryAt).toBeTruthy();
    expect(stored[1]?.attempts).toBe(0);
  });

  test("flushes FIFO ingest-url and append-daily actions with badge updates and item management", async () => {
    expect(isRetryableNetworkError(new TypeError("Failed to fetch"))).toBe(true);
    expect(isRetryableNetworkError(new InkadeApiError(503, "SERVICE_UNAVAILABLE", "down"))).toBe(
      true,
    );
    expect(isRetryableNetworkError(new InkadeApiError(403, "SCOPE_FORBIDDEN", "denied"))).toBe(
      false,
    );

    const item1 = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "First offline URL",
      payload: { url: "https://example.com/1", tags: [] },
      error: new TypeError("Failed to fetch"),
    });
    const item2 = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Second daily link",
      payload: {
        title: "Doc Two",
        url: "https://example.com/2",
        documentId: "doc_2",
        date: "2026-11-24",
      },
    });
    expect(webExt.badgeTexts.at(-1)).toMatchObject({ text: "2" });
    expect(await loadOfflineQueueItems()).toHaveLength(2);

    let dailyFailOnce = true;
    const called: string[] = [];
    const mockClient = {
      clips: {
        ingestUrl(input: { url: string }) {
          called.push(`ingest:${input.url}`);
          return Promise.resolve({ document: { id: "doc_1" } });
        },
      },
      documents: {
        getDaily(date: string) {
          called.push(`daily:${date}`);
          if (dailyFailOnce) {
            dailyFailOnce = false;
            return Promise.reject(new TypeError("Failed to fetch"));
          }
          return Promise.resolve({ document: { id: "doc_daily" } });
        },
      },
      outlineNodes: {
        create(input: { documentId: string; contentMarkdown: string }) {
          called.push(`outline:${input.documentId}`);
          return Promise.resolve({ id: "node_1", ...input });
        },
      },
    } as unknown as InkadeClient;

    const firstFlush = await flushOfflineQueue(mockClient, { now: FIXED_NOW_MS });
    expect(firstFlush.synced).toBe(1);
    expect(firstFlush.remaining).toBe(1);
    expect(webExt.badgeTexts.at(-1)).toMatchObject({ text: "1" });

    const remainingBeforeRetry = await loadOfflineQueueItems();
    expect(remainingBeforeRetry[0]?.id).toBe(item2.id);
    expect(remainingBeforeRetry[0]?.attempts).toBe(1);

    const secondFlush = await flushOfflineQueue(mockClient, { now: FIXED_NOW_MS + 120_000 });
    expect(secondFlush.synced).toBe(1);
    expect(secondFlush.remaining).toBe(0);
    expect(webExt.badgeTexts.at(-1)).toMatchObject({ text: "" });
    expect(called).toContain("outline:doc_daily");

    const item3 = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Remove me",
      payload: { url: "https://example.com/3" },
    });
    expect(item1.id).not.toBe(item3.id);
    await removeOfflineQueueItem(item3.id);
    expect(await loadOfflineQueueItems()).toHaveLength(0);

    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Clear me",
      payload: { url: "https://a.com" },
    });
    await clearOfflineQueue();
    expect(await loadOfflineQueueItems()).toHaveLength(0);
  });

  test("409/403/400/404 move item to dead_letter preserving payload while allowing later items to sync", async () => {
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Conflicting Clip",
      payload: {
        url: "https://example.com/conflict",
        title: "Keep My Content",
        tags: ["important"],
      },
    });
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Valid Clip",
      payload: { url: "https://example.com/valid", tags: [] },
    });

    const client = {
      clips: {
        ingestUrl(input: { url: string }) {
          if (input.url.endsWith("/conflict")) {
            return Promise.reject(new InkadeApiError(409, "VERSION_CONFLICT", "Conflict"));
          }
          return Promise.resolve({ document: { id: "doc_ok" } });
        },
      },
    } as unknown as InkadeClient;

    const res = await flushOfflineQueue(client, { now: FIXED_NOW_MS });
    expect(res.synced).toBe(1);
    expect(res.remaining).toBe(0);

    const stored = await loadOfflineQueueItems();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.label).toBe("Conflicting Clip");
    expect(stored[0]?.status).toBe("dead_letter");
    expect(res.deadLetterCount).toBe(1);
  });

  test("recovery primitives retry, export Markdown, discard explicitly, and preserve items on storage quota error", async () => {
    const queued = await enqueueOfflineAction({
      kind: "clip-page",
      label: "Important Clip",
      payload: {
        spaceId: asSpaceId("spc_1"),
        title: "Important Clip",
        markdownOverride: "Preserved user clip markdown body",
        tags: ["offline", "keep"],
        extracted: {
          title: "Important Clip",
          url: "https://example.com/article",
          excerpt: "Preserved",
          markdown: "Preserved user clip markdown body",
          htmlSnapshot: "<p>Preserved user clip markdown body</p>",
          cleanHtml: "<p>Preserved user clip markdown body</p>",
          imageUrls: [],
          meta: { domain: "example.com", schemaTypes: [] },
          variables: {},
          extractor: "test",
        },
      },
    });

    const failingClient = {
      clips: {
        createFromClip: () =>
          Promise.reject(new InkadeApiError(403, "SCOPE_FORBIDDEN", "Space denied")),
      },
      documents: {
        findBySourceUrl: () => Promise.resolve({ found: false, document: null, highlights: [] }),
        create: () =>
          Promise.reject(new InkadeApiError(403, "SCOPE_FORBIDDEN", "Space denied")),
      },
    } as unknown as InkadeClient;

    const first = await flushOfflineQueue(failingClient, { now: FIXED_NOW_MS });
    expect(first.synced).toBe(0);
    expect(first.remaining).toBe(0);
    expect(first.deadLetterCount).toBe(1);

    const deadItems = await listClipperDeadLetterItems();
    expect(deadItems).toHaveLength(1);
    const md = formatClipperQueueItemAsMarkdown(deadItems[0]!);
    expect(md).toContain("# Important Clip");
    expect(md).toContain("Preserved user clip markdown body");
    expect(md).toContain("HTTP 403");

    const reset = await retryClipperDeadLetterItem(queued.id);
    expect(reset?.status).toBe("pending");
    expect(reset?.attempts).toBe(0);
    expect(countClipperQueueBuckets(await loadOfflineQueueItems()).deadLetterCount).toBe(0);

    // Retry single item with 401 -> retry_wait, not dead_letter
    const authFailClient = {
      documents: {
        findBySourceUrl: () => Promise.resolve({ found: false, document: null, highlights: [] }),
        create: () => Promise.reject(new InkadeApiError(401, "UNAUTHORIZED", "Token expired")),
      },
    } as unknown as InkadeClient;
    const retry401 = await retryOfflineQueueItem(authFailClient, queued.id);
    expect(retry401.synced).toBe(false);
    expect(retry401.status).toBe("retry_wait");
    expect(retry401.remaining).toBe(1);

    // Explicit discard removes the item
    await discardClipperDeadLetterItem(queued.id);
    expect(await loadOfflineQueueItems()).toHaveLength(0);

    // Quota error surfaces cleanly without claiming synced
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Quota Test",
      payload: { url: "https://example.com/q", tags: [] },
    });
    const origSet = webExt.local.set.bind(webExt.local);
    webExt.local.set = () => Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError"));
    try {
      const quotaFlush = await flushOfflineQueue(
        {
          clips: {
            ingestUrl: () => Promise.resolve({ document: { id: "doc_q" } }),
          },
        } as unknown as InkadeClient,
        { now: FIXED_NOW_MS },
      );
      expect(quotaFlush.lastError).toContain("quota exceeded");
      expect(quotaFlush.remaining).toBe(1);
    } finally {
      webExt.local.set = origSet;
    }
  });

  test("backoff is respected by default so a throttled server is not hammered", async () => {
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Throttled",
      payload: { url: "https://example.com/throttled" },
    });
    const throttledClient = {
      clips: {
        ingestUrl: () => Promise.reject(new InkadeApiError(429, "RATE_LIMITED", "slow down")),
      },
    } as unknown as InkadeClient;
    const first = await flushOfflineQueue(throttledClient, { now: FIXED_NOW_MS });
    expect(first.remaining).toBe(1);
    expect((await loadOfflineQueueItems())[0]?.status).toBe("retry_wait");

    let calls = 0;
    const countingClient = {
      clips: {
        ingestUrl: () => {
          calls += 1;
          return Promise.resolve({ document: { id: "doc_ok" } });
        },
      },
    } as unknown as InkadeClient;
    const paused = await flushOfflineQueue(countingClient, { now: FIXED_NOW_MS + 100 });
    expect(calls).toBe(0);
    expect(paused.synced).toBe(0);
    expect(paused.remaining).toBe(1);

    const resumed = await flushOfflineQueue(countingClient, { now: FIXED_NOW_MS + 10 * 60 * 1000 });
    expect(resumed.synced).toBe(1);
    expect(calls).toBe(1);
  });

  test("dead-letter capacity is configurable and trimming never evicts active work", async () => {
    const deadLetterClient = {
      clips: {
        ingestUrl: () => Promise.reject(new InkadeApiError(400, "BAD_REQUEST", "invalid")),
      },
    } as unknown as InkadeClient;
    for (let i = 1; i <= 3; i++) {
      await enqueueOfflineAction({
        kind: "ingest-url",
        label: `Dead ${i}`,
        payload: { url: `https://example.com/dead-${i}` },
      });
      await flushOfflineQueue(deadLetterClient, { now: FIXED_NOW_MS + i * 1000 });
    }
    expect((await listClipperDeadLetterItems()).map((item) => item.label)).toEqual([
      "Dead 1",
      "Dead 2",
      "Dead 3",
    ]);

    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Active",
      payload: { url: "https://example.com/active" },
    });
    const throttledClient = {
      clips: {
        ingestUrl: () => Promise.reject(new InkadeApiError(429, "RATE_LIMITED", "slow down")),
      },
    } as unknown as InkadeClient;
    const res = await flushOfflineQueue(throttledClient, {
      maxDeadLetterItems: 1,
      now: FIXED_NOW_MS + 10_000,
    });
    expect(res.synced).toBe(0);

    const stored = await loadOfflineQueueItems();
    expect(
      stored.filter((item) => item.status === "dead_letter").map((item) => item.label),
    ).toEqual(["Dead 3"]);
    expect(
      stored.filter((item) => item.status === "evicted").map((item) => item.label),
    ).toEqual(["Dead 1", "Dead 2"]);
    expect((await listClipperEvictedItems()).map((item) => item.label)).toEqual([
      "Dead 1",
      "Dead 2",
    ]);
    expect(countClipperQueueBuckets(stored)).toMatchObject({
      activeCount: 1,
      deadLetterCount: 1,
      evictedCount: 2,
    });
    expect(stored.find((item) => item.label === "Active")?.status).toBe("retry_wait");

    // Non-positive caps normalize to default instead of dropping or uncapping items.
    await flushOfflineQueue(throttledClient, { maxDeadLetterItems: 0, now: 1 });
    expect((await listClipperDeadLetterItems()).map((item) => item.label)).toEqual(["Dead 3"]);
  });

  test("active queue 100-item exact cap, backend mutation isolation, error serialization, markdown formatting, and backoff bypass", async () => {
    // 1. Exact 100-item active cap: 100 active retained, 101st drops oldest active (and evicted items are not active)
    const hundredActive = Array.from({ length: 100 }, (_, i) => ({
      id: `oq_act_${i}`,
      kind: "ingest-url" as const,
      label: `Act ${i}`,
      payload: { url: `https://example.com/act-${i}` },
      createdAt: `2026-11-01T00:00:${String(i % 60).padStart(2, "0")}.000Z`,
      attempts: 0,
      status: "pending" as const,
      nextRetryAt: null,
    }));
    const evictedEntry = {
      id: "oq_evicted_1",
      kind: "ingest-url" as const,
      label: "Evicted One",
      payload: { url: "https://example.com/evicted" },
      createdAt: "2026-10-01T00:00:00.000Z",
      attempts: 5,
      status: "evicted" as const,
      nextRetryAt: null,
    };
    const deadEntry = {
      id: "oq_dead_1",
      kind: "ingest-url" as const,
      label: "Dead One",
      payload: { url: "https://example.com/dead" },
      createdAt: "2026-10-02T00:00:00.000Z",
      attempts: 5,
      status: "dead_letter" as const,
      nextRetryAt: null,
    };
    await saveOfflineQueueItems([evictedEntry, deadEntry, ...hundredActive]);

    // listClipperDeadLetterItems({ includeEvicted: true }) returns dead_letter + evicted only (never pending)
    const deadAndEvicted = await listClipperDeadLetterItems({ includeEvicted: true });
    expect(deadAndEvicted.map((x) => x.id).sort()).toEqual(["oq_dead_1", "oq_evicted_1"]);

    // Flushing with a failure when exactly 100 active items exist keeps all 100 active items
    const fail429Client = {
      clips: {
        ingestUrl: () => Promise.reject(new InkadeApiError(429, "RATE_LIMITED", "slow")),
      },
    } as unknown as InkadeClient;
    await flushOfflineQueue(fail429Client, { now: FIXED_NOW_MS });
    expect(countClipperQueueBuckets(await loadOfflineQueueItems()).activeCount).toBe(100);

    // Enqueueing a 101st active item drops the oldest active (oq_act_0) and keeps 100 active
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Act 100",
      payload: { url: "https://example.com/act-100" },
    });
    const afterOverflow = await loadOfflineQueueItems();
    expect(countClipperQueueBuckets(afterOverflow).activeCount).toBe(100);
    expect(afterOverflow.some((item) => item.id === "oq_act_0")).toBe(false);
    expect(afterOverflow.some((item) => item.id === "oq_evicted_1")).toBe(true);

    // 2. ChromeStorageOfflineBackend listMutations / putMutation / deleteMutation / clearMutations
    await clearOfflineQueue();
    const ingestItem = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Keep Non-Daily",
      payload: { url: "https://example.com/keep" },
      error: 42n,
    });
    expect(ingestItem.lastError).toBe("42");

    const objErrItem = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Obj Error",
      payload: { url: "https://example.com/obj" },
      error: { code: "E_CUSTOM" },
    });
    expect(objErrItem.lastError).toBe('{"code":"E_CUSTOM"}');

    const dailyItem = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Daily Note",
      payload: {
        title: "Daily Link",
        url: "https://example.com/daily",
        documentId: "doc_daily_keep",
        date: "2026-12-01",
      },
    });
    // Mark dailyItem with a future nextRetryAt
    const loadedForRetry = await loadOfflineQueueItems();
    const retryAtIso = new Date(FIXED_NOW_MS + 60_000).toISOString();
    await saveOfflineQueueItems(
      loadedForRetry.map((it) =>
        it.id === dailyItem.id ? { ...it, status: "retry_wait" as const, nextRetryAt: retryAtIso } : it,
      ),
    );

    const backend = new ChromeStorageOfflineBackend();
    const mutations = await backend.listMutations();
    expect(mutations).toHaveLength(1);
    expect(mutations[0]?.id).toBe(dailyItem.id);
    expect(mutations[0]?.nextRetryAt).toBe(retryAtIso);

    // putMutation preserves existing append-daily payload (url/documentId) without pendingAppendMeta
    await backend.putMutation({ ...mutations[0]!, attempts: 2 });
    const afterPut = (await loadOfflineQueueItems()).find((it) => it.id === dailyItem.id);
    expect(afterPut?.kind).toBe("append-daily");
    if (afterPut?.kind === "append-daily") {
      expect(afterPut.payload.url).toBe("https://example.com/daily");
      expect(afterPut.payload.documentId).toBe("doc_daily_keep");
      expect(afterPut.attempts).toBe(2);
    }

    // deleteMutation deletes ONLY the targeted id
    await backend.deleteMutation(objErrItem.id);
    expect((await loadOfflineQueueItems()).map((x) => x.id)).toEqual([ingestItem.id, dailyItem.id]);

    // clearMutations removes ONLY append-daily items, preserving ingest-url
    await backend.clearMutations();
    expect((await loadOfflineQueueItems()).map((x) => x.id)).toEqual([ingestItem.id]);

    // 3. isRetryableNetworkError on plain Error messages and navigator.onLine === false
    expect(isRetryableNetworkError(new Error("ECONNREFUSED 127.0.0.1"))).toBe(true);
    expect(isRetryableNetworkError(new Error("Schema mismatch"))).toBe(false);
    const prevNavDescriptor = Object.getOwnPropertyDescriptor(globalThis, "navigator");
    Object.defineProperty(globalThis, "navigator", {
      value: { onLine: false },
      configurable: true,
    });
    try {
      expect(isRetryableNetworkError(new Error("Opaque failure while offline"))).toBe(true);
    } finally {
      if (prevNavDescriptor) {
        Object.defineProperty(globalThis, "navigator", prevNavDescriptor);
      } else {
        delete (globalThis as { navigator?: unknown }).navigator;
      }
    }

    // 4. retryOfflineQueueItem failure updates ONLY the targeted item, leaving siblings untouched
    await clearOfflineQueue();
    const sibA = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Sib A",
      payload: { url: "https://example.com/a" },
    });
    const sibB = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Sib B",
      payload: { url: "https://example.com/b" },
    });
    const retryRes = await retryOfflineQueueItem(fail429Client, sibA.id);
    expect(retryRes.synced).toBe(false);
    const afterSibRetry = await loadOfflineQueueItems();
    expect(afterSibRetry.find((x) => x.id === sibA.id)?.status).toBe("retry_wait");
    expect(afterSibRetry.find((x) => x.id === sibB.id)?.status).toBe("pending");
    expect(afterSibRetry.find((x) => x.id === sibB.id)?.attempts).toBe(0);

    // 5. flushOfflineQueue({ respectBackoff: false }) bypasses future nextRetryAt on retry_wait items
    const okClient = {
      clips: {
        ingestUrl: () => Promise.resolve({ document: { id: "doc_ok" } }),
      },
    } as unknown as InkadeClient;
    const forced = await flushOfflineQueue(okClient, {
      respectBackoff: false,
      now: FIXED_NOW_MS,
    });
    expect(forced.synced).toBe(2);
    expect(forced.remaining).toBe(0);

    // 6. formatClipperQueueItemAsMarkdown edge cases (empty tags, missing errors, URL title fallback)
    const clipNoMetaMd = formatClipperQueueItemAsMarkdown({
      id: "oq_md_1",
      kind: "clip-page",
      label: "Clip Label",
      createdAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      nextRetryAt: null,
      payload: {
        spaceId: asSpaceId("spc_1"),
        title: "Clean Clip",
        tags: [],
        extracted: {
          title: "Clean Clip",
          url: "https://example.com/clean",
          excerpt: "Short",
          markdown: "Body",
          htmlSnapshot: "",
          cleanHtml: "",
          imageUrls: [],
          meta: { domain: "example.com", schemaTypes: [] },
          variables: {},
          extractor: "test",
        },
      },
    });
    expect(clipNoMetaMd).not.toContain("- Tags:");
    expect(clipNoMetaMd).not.toContain("- Error:");

    const hlNoTagsMd = formatClipperQueueItemAsMarkdown({
      id: "oq_md_2",
      kind: "save-highlight",
      label: "HL",
      createdAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      nextRetryAt: null,
      payload: {
        url: "https://example.com/hl",
        title: "Highlight Title",
        tags: [],
        anchor: { quote: "Important quote", prefixContext: "", suffixContext: "" },
        color: "amber",
      },
    });
    expect(hlNoTagsMd).not.toContain("- Tags:");
    expect(hlNoTagsMd).toContain("> Important quote");

    const dailyNoErrMd = formatClipperQueueItemAsMarkdown({
      id: "oq_md_3",
      kind: "append-daily",
      label: "Daily",
      createdAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      nextRetryAt: null,
      payload: {
        title: "Note",
        url: "https://example.com/d",
        documentId: "doc_1",
        date: "2026-12-01",
      },
    });
    expect(dailyNoErrMd).not.toContain("- Error:");

    const ingestFallbackMd = formatClipperQueueItemAsMarkdown({
      id: "oq_md_4",
      kind: "ingest-url",
      label: "",
      createdAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      nextRetryAt: null,
      payload: {
        url: "https://example.com/fallback-title",
        tags: [],
      },
    });
    expect(ingestFallbackMd).toContain("# https://example.com/fallback-title");
    expect(ingestFallbackMd).not.toContain("- Tags:");
  });
});
