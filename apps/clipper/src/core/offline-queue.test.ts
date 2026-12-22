import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { saveClipperSettingsForTests as saveClipperSettings } from "../test-helpers/seed-connection.ts";
import {
  asDocumentId,
  asSpaceId,
  ID_PREFIXES,
  isClientDeterministicId,
  SYNC_WIRE_PROTOCOL_VERSION,
  type SyncPushRequest,
} from "@inkade/core";
import { createInkadeClient, InkadeApiError, type FetchLike, type InkadeClient } from "@inkade/sdk";
import { buildManifestForTarget } from "../../scripts/manifests.ts";
import { makeSampleArticle } from "../test-helpers/fixtures.ts";
import { jsonResponse } from "../test-helpers/fixtures.ts";
import {
  ACCENT_PRESETS,
  AI_PROVIDERS,
  AI_PROVIDER_REGISTRY,
  CLIP_MODES,
  CLIPPER_READER_FONT_SIZE,
  clampReaderFontSize,
  HIGHLIGHT_COLORS,
  HIGHLIGHT_COLOR_ORDER,
  READER_THEMES,
  SURFACE_THEMES,
} from "../shared/clipper-catalog.ts";
import {
  ANTI_HOTLINK_CDN_SPECS,
  ANTI_HOTLINK_HOST_PERMISSIONS,
  EXTENSION_COMMAND_SPECS,
} from "../shared/extension-manifest-meta.ts";
import { loadOfflineQueueItems, saveOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { computeClipperConnectionScopeKey } from "../shared/storage/scope.ts";
import { loadPopupDraft, savePopupDraft } from "../shared/storage/popup-draft.ts";

import { loadCachedWorkspaceTags, saveCachedWorkspaceTags } from "../shared/storage/tag-cache.ts";
import { loadQuarantineRegistry } from "./scope-quarantine.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { buildAntiHotlinkDnrRules } from "./dnr-rules.ts";
import {
  attachOutboundConfirmationToPayload,
  describeOutboundConfirmation,
  executeOfflineQueueItem,
  formatClipperQueueItemAsMarkdown,
  OFFLINE_ACTION_REGISTRY,
  OutboundConfirmationRequiredError,
  requiresOutboundConfirmation,
  VALID_QUEUE_KINDS,
} from "./offline-action-registry.ts";
import {
  buildFailedQueueItemPatch,
  buildInitialQueueError,
  capClipperQueueItems,
  countClipperQueueBuckets,
  DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS,
  formatQueueItemErrorText,
  isRetryableNetworkError,
} from "./offline-queue-policy.ts";
import {
  clearOfflineQueue,
  discardClipperDeadLetterItem,
  enqueueOfflineAction,
  flushOfflineQueue,
  getOfflineQueueItemSyncMeta,
  listClipperDeadLetterItems,
  listClipperEvictedItems,
  removeOfflineQueueItem,
  retryClipperDeadLetterItem,
  retryOfflineQueueItem,
} from "./offline-queue.ts";

const FIXED_NOW_MS = 1_800_000_000_000;

function withTestOutboundConfirm<T extends object>(payload: T, recipient = "Inkade server URL fetcher"): T {
  return attachOutboundConfirmationToPayload(payload, {
    confirmedAt: "2026-12-22T00:00:00.000Z",
    recipient,
    scopeSummary: "Explicitly confirmed in unit test",
  });
}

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
        payload: withTestOutboundConfirm({ url: `https://example.com/${i}`, tags: [] }),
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
      payload: withTestOutboundConfirm({ url: "https://example.com/1", tags: [] }),
      error: new TypeError("Failed to fetch"),
    });
    const item2 = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Second daily link",
      payload: {
        title: "Doc Two",
        url: "https://example.com/2",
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
      payload: withTestOutboundConfirm({
        url: "https://example.com/conflict",
        title: "Keep My Content",
        tags: ["important"],
      }),
    });
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Valid Clip",
      payload: withTestOutboundConfirm({ url: "https://example.com/valid", tags: [] }),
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
        findBySourceUrl: () => Promise.resolve({ found: false, document: null, comments: [] }),
        create: () =>
          Promise.reject(new InkadeApiError(403, "SCOPE_FORBIDDEN", "Space denied")),
      },
      sync: {
        push: () =>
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
        findBySourceUrl: () => Promise.resolve({ found: false, document: null, comments: [] }),
        create: () => Promise.reject(new InkadeApiError(401, "UNAUTHORIZED", "Token expired")),
      },
      sync: {
        push: () => Promise.reject(new InkadeApiError(401, "UNAUTHORIZED", "Token expired")),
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
      kind: "append-daily",
      label: "Throttled",
      payload: { title: "Throttled", url: "https://example.com/throttled", date: "2026-12-07" },
    });
    const throttledClient = {
      documents: {
        getDaily: () => Promise.reject(new InkadeApiError(429, "RATE_LIMITED", "slow down")),
      },
    } as unknown as InkadeClient;
    const first = await flushOfflineQueue(throttledClient, { now: FIXED_NOW_MS });
    expect(first.remaining).toBe(1);
    expect((await loadOfflineQueueItems())[0]?.status).toBe("retry_wait");

    let calls = 0;
    const countingClient = {
      documents: {
        getDaily: () => Promise.resolve({ document: { id: "doc_daily" } }),
      },
      outlineNodes: {
        create: () => {
          calls += 1;
          return Promise.resolve({ id: "nod_ok" });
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
        payload: withTestOutboundConfirm({ url: `https://example.com/dead-${i}` }),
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
      payload: withTestOutboundConfirm({ url: "https://example.com/active" }),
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

  test("concurrent enqueueOfflineAction + flushOfflineQueue serialize via single-flight mutex without losing writes", async () => {
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "First",
      payload: withTestOutboundConfirm({ url: "https://example.com/first", tags: [] }),
    });

    let releaseFirstRequest: (() => void) | undefined;
    const firstRequestStarted = new Promise<void>((resolve) => {
      releaseFirstRequest = resolve;
    });
    let resolveFetch!: () => void;
    const fetchGate = new Promise<void>((resolve) => {
      resolveFetch = resolve;
    });

    const slowClient = {
      clips: {
        async ingestUrl() {
          releaseFirstRequest?.();
          await fetchGate;
          return { document: { id: "doc_first" } };
        },
      },
    } as unknown as InkadeClient;

    const flushPromise = flushOfflineQueue(slowClient);
    await firstRequestStarted;

    // Concurrent enqueue while flush is mid-flight waits for the lock before reading & saving.
    const enqueuePromise = enqueueOfflineAction({
      kind: "ingest-url",
      label: "Second",
      payload: { url: "https://example.com/second", tags: [] },
    });
    resolveFetch();

    const [flushResult, secondItem] = await Promise.all([flushPromise, enqueuePromise]);
    expect(flushResult.synced).toBe(1);
    expect(secondItem.status).toBe("pending");
    const stored = await loadOfflineQueueItems();
    expect(stored.map((item) => item.label)).toEqual(["Second"]);
  });

  test("OFFLINE_ACTION_REGISTRY derives VALID_QUEUE_KINDS and formats errors consistently", async () => {
    expect([...VALID_QUEUE_KINDS].map(String).sort()).toEqual(
      Object.keys(OFFLINE_ACTION_REGISTRY).sort(),
    );
    const item = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Err",
      payload: { url: "https://example.com/err" },
      error: new InkadeApiError(403, "SCOPE_FORBIDDEN", "Space denied"),
    });
    expect(item.status).toBe("pending");
    expect(item.lastError).toMatchObject({ status: 403, code: "SCOPE_FORBIDDEN", message: "Space denied" });
    expect(formatQueueItemErrorText(item)).toBe("403 · Space denied");
    expect(formatQueueItemErrorText(item, { includeHttpPrefix: true, includeCode: true })).toBe(
      "HTTP 403 · SCOPE_FORBIDDEN · Space denied",
    );
  });

  test("clipper-catalog AI_PROVIDER_REGISTRY & extension-manifest-meta stay consistent with manifest & DNR rules", () => {
    expect(CLIP_MODES.map((m) => m.id)).toEqual(["client-dom", "server-ingest"]);
    expect(READER_THEMES.map((r) => r.id)).toEqual(["light", "sepia", "dimmed", "dark"]);
    expect(SURFACE_THEMES.map((s) => s.id)).toContain("dark-dimmed");
    expect(ACCENT_PRESETS.map((a) => a.id)).toContain("terracotta");
    expect(HIGHLIGHT_COLORS.map((c) => c.id)).toEqual([...HIGHLIGHT_COLOR_ORDER]);
    expect(clampReaderFontSize(99)).toBe(CLIPPER_READER_FONT_SIZE.max);
    expect(clampReaderFontSize(5)).toBe(CLIPPER_READER_FONT_SIZE.min);
    expect(clampReaderFontSize(Number.NaN)).toBe(CLIPPER_READER_FONT_SIZE.default);

    expect(AI_PROVIDERS.map((p) => String(p.id))).toEqual(Object.keys(AI_PROVIDER_REGISTRY));
    const req = AI_PROVIDER_REGISTRY.anthropic.buildRequest({
      baseUrl: "https://api.anthropic.com",
      model: "claude-3-5-haiku-latest",
      apiKey: "sk-ant",
      systemText: "sys",
      userText: "usr",
    });
    expect(req.endpoint).toBe("https://api.anthropic.com/v1/messages");
    expect(AI_PROVIDER_REGISTRY.anthropic.extractText({ content: [{ type: "text", text: "ok" }] })).toBe("ok");

    const chromeManifest = buildManifestForTarget("chrome", "0.1.0");
    expect(chromeManifest.host_permissions).toEqual([...ANTI_HOTLINK_HOST_PERMISSIONS]);
    expect(Object.keys(chromeManifest.commands as Record<string, unknown>)).toEqual(
      EXTENSION_COMMAND_SPECS.map((c) => c.name),
    );
    expect(buildAntiHotlinkDnrRules()).toHaveLength(ANTI_HOTLINK_CDN_SPECS.length);
  });

  test("active queue 100-item exact cap, error serialization, markdown formatting, and backoff bypass", async () => {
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
      lastError: null,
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
      lastError: null,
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
      lastError: null,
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

    // Enqueueing a 101st active item evicts the oldest active (oq_act_0) instead of deleting it,
    // so the oldest capture stays recoverable via listClipperEvictedItems.
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Act 100",
      payload: { url: "https://example.com/act-100" },
    });
    const afterOverflow = await loadOfflineQueueItems();
    expect(countClipperQueueBuckets(afterOverflow).activeCount).toBe(100);
    expect(afterOverflow.find((item) => item.id === "oq_act_0")?.status).toBe("evicted");
    expect(countClipperQueueBuckets(afterOverflow).evictedCount).toBe(2);
    expect(afterOverflow.some((item) => item.id === "oq_evicted_1")).toBe(true);

    // 2. Non-Error initial error serialization preserves readable structured lastError
    await clearOfflineQueue();
    const ingestItem = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Keep Non-Daily",
      payload: { url: "https://example.com/keep" },
      error: 42n,
    });
    expect(ingestItem.lastError?.message).toBe("42");

    const objErrItem = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Obj Error",
      payload: { url: "https://example.com/obj" },
      error: { code: "E_CUSTOM" },
    });
    expect(objErrItem.lastError?.message).toBe('{"code":"E_CUSTOM"}');

    // removeOfflineQueueItem deletes ONLY the targeted id
    await removeOfflineQueueItem(objErrItem.id);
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

    // 4. retryOfflineQueueItem failure updates ONLY the targeted item, leaving siblings untouched,
    //    AND strips any outbound confirmation flag so reconnect flush never silently auto-sends.
    await clearOfflineQueue();
    const sibA = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Sib A",
      payload: { url: "https://example.com/a" },
    });
    const sibB = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Sib B",
      payload: withTestOutboundConfirm({ url: "https://example.com/b" }),
    });
    const retryRes = await retryOfflineQueueItem(fail429Client, sibA.id, {
      confirmOutbound: {
        confirmedAt: "2026-12-22T00:00:00.000Z",
        recipient: "Inkade server URL fetcher",
        scopeSummary: "Single-use confirmation",
      },
    });
    expect(retryRes.synced).toBe(false);
    const afterSibRetry = await loadOfflineQueueItems();
    const sibAAfter = afterSibRetry.find((x) => x.id === sibA.id);
    expect(sibAAfter?.status).toBe("retry_wait");
    expect(sibAAfter ? requiresOutboundConfirmation(sibAAfter) : false).toBe(true);
    expect(afterSibRetry.find((x) => x.id === sibB.id)?.status).toBe("pending");
    expect(afterSibRetry.find((x) => x.id === sibB.id)?.attempts).toBe(0);

    // 5. flushOfflineQueue({ respectBackoff: false }) bypasses future nextRetryAt on authorized
    //    items while refusing to auto-replay the failed outbound item whose confirmation was stripped.
    const okClient = {
      clips: {
        ingestUrl: () => Promise.resolve({ document: { id: "doc_ok" } }),
      },
    } as unknown as InkadeClient;
    const forced = await flushOfflineQueue(okClient, {
      respectBackoff: false,
      now: FIXED_NOW_MS,
    });
    expect(forced.synced).toBe(1);
    expect(forced.remaining).toBe(1);
    expect(forced.skippedUnconfirmedCount).toBe(1);
    expect((await loadOfflineQueueItems()).map((item) => item.id)).toEqual([sibA.id]);

    // 6. formatClipperQueueItemAsMarkdown edge cases (empty tags, missing errors, URL title fallback)
    const clipNoMetaMd = formatClipperQueueItemAsMarkdown({
      id: "oq_md_1",
      kind: "clip-page",
      label: "Clip Label",
      createdAt: "2026-12-01T00:00:00.000Z",
      attempts: 0,
      status: "pending",
      nextRetryAt: null,
      lastError: null,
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
      lastError: null,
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
      lastError: null,
      payload: {
        title: "Note",
        url: "https://example.com/d",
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
      lastError: null,
      payload: {
        url: "https://example.com/fallback-title",
        tags: [],
      },
    });
    expect(ingestFallbackMd).toContain("# https://example.com/fallback-title");
    expect(ingestFallbackMd).not.toContain("- Tags:");
  });

  test("preserves sibling queue items on single retry success, falls back default dead cap on <= 0, and respects retry_wait cutoff", async () => {
    const client = {
      documents: {
        getDaily: () => Promise.resolve({ document: { id: "doc_daily" } }),
      },
      outlineNodes: {
        create: (input: { documentId: string; contentMarkdown: string }) =>
          Promise.resolve({ id: "node_1", ...input }),
      },
    } as unknown as InkadeClient;

    await enqueueOfflineAction({
      kind: "append-daily",
      label: "First",
      payload: { date: "2026-12-01", title: "A", url: "https://a.test" },
    });
    const second = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Second",
      payload: { date: "2026-12-01", title: "B", url: "https://b.test" },
    });

    const retried = await retryOfflineQueueItem(client, second.id);
    expect(retried.synced).toBe(true);
    expect(retried.remaining).toBe(1);
    expect(retried.deadLetterCount).toBe(0);

    const remaining = await loadOfflineQueueItems();
    expect(remaining).toHaveLength(1);
    expect(remaining[0]?.label).toBe("First");

    // Backoff at exact boundary `nextRetryAt <= nowMs` is due immediately; default dead cap > 0
    await saveOfflineQueueItems([
      {
        ...remaining[0]!,
        status: "retry_wait",
        nextRetryAt: new Date(10_000).toISOString(),
      },
    ]);
    const flushed = await flushOfflineQueue(client, { now: 10_000, maxDeadLetterItems: 0 });
    expect(flushed.synced).toBe(1);
    expect(flushed.remaining).toBe(0);
    expect("deadLetterCount" in flushed).toBe(false);

    // Direct policy edge boundaries
    expect(buildInitialQueueError(undefined, "2026-12-01T00:00:00.000Z")).toBeNull();
    expect(buildInitialQueueError(null, "2026-12-01T00:00:00.000Z")).toBeNull();
    expect(buildInitialQueueError("network timeout", "2026-12-01T00:00:00.000Z")?.message).toContain(
      "network timeout",
    );

    const sampleItem = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Policy Check",
      payload: { url: "https://policy.test", tags: [] },
    });
    const plainFail = buildFailedQueueItemPatch(
      { ...sampleItem, attempts: DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS - 2 },
      new TypeError("Failed to fetch"),
      50_000,
    );
    expect(plainFail.status).toBe("retry_wait");
    expect(plainFail.lastError).toBeTruthy();
    expect("code" in (plainFail.lastError ?? {})).toBe(false);

    const boundaryDead = buildFailedQueueItemPatch(
      { ...sampleItem, attempts: DEFAULT_OFFLINE_MAX_RETRY_ATTEMPTS - 1 },
      new TypeError("Failed to fetch"),
      50_000,
    );
    expect(boundaryDead.status).toBe("dead_letter");
    expect(boundaryDead.nextRetryAt).toBeNull();

    expect(
      formatQueueItemErrorText({ lastError: { message: "", at: "2026-12-01T00:00:00.000Z" } }),
    ).toBeNull();
    expect(
      capClipperQueueItems([boundaryDead], 1).map((item) => item.status),
    ).toEqual(["dead_letter"]);
  });

  test("batches clip creations, clip updates, highlight creations, and daily appends through /api/v1/sync/push with deterministic IDs", async () => {
    await saveClipperSettings({
      serverUrl: "http://127.0.0.1:3456",
      token: "ink_test",
    });
    const sample = makeSampleArticle({
      url: "https://example.com/offline-batch",
      title: "Offline Batch Doc",
      markdown: "# Offline Batch Doc\n\nBody",
      htmlSnapshot: "",
      imageUrls: [],
    });

    const queuedCreate = await enqueueOfflineAction({
      kind: "clip-page",
      label: "New Clip",
      payload: {
        extracted: sample,
        spaceId: asSpaceId("spc_inbox"),
        tags: ["offline"],
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: false,
      },
    });
    const queuedUpdate = await enqueueOfflineAction({
      kind: "clip-page",
      label: "Update Clip",
      payload: {
        extracted: { ...sample, url: "https://example.com/existing-doc" },
        existingDocumentId: asDocumentId("doc_existing_batch_1"),
        markdownOverride: "Updated offline body",
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: false,
      },
    });
    const queuedHl = await enqueueOfflineAction({
      kind: "save-highlight",
      label: "Queued Highlight",
      payload: {
        url: sample.url,
        spaceId: asSpaceId("spc_inbox"),
        anchor: { quote: "Body", prefixContext: "", suffixContext: "" },
        color: "amber",
        bodyMarkdown: "Note",
      },
    });
    const queuedDaily = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Queued Daily",
      payload: {
        title: "Offline Batch Doc",
        url: sample.url,
        date: "2026-12-07",
      },
    });

    expect(queuedCreate.mutationId.startsWith("mut_")).toBe(true);
    expect(isClientDeterministicId(ID_PREFIXES.document, queuedCreate.entityId)).toBe(true);
    expect(queuedCreate.partitionKey).toBe(`doc:${queuedCreate.entityId}`);
    expect(queuedUpdate.entityId).toBe("doc_existing_batch_1");
    expect(queuedUpdate.partitionKey).toBe("doc:doc_existing_batch_1");
    expect(isClientDeterministicId(ID_PREFIXES.entityComment, queuedHl.entityId)).toBe(true);
    expect(queuedHl.partitionKey).toBe(`cmt:${queuedHl.entityId}`);
    expect(isClientDeterministicId(ID_PREFIXES.outlineNode, queuedDaily.entityId)).toBe(true);
    expect(queuedDaily.partitionKey).toBe("daily:2026-12-07");
    expect(queuedDaily.clientId).toBe(queuedCreate.clientId);

    const pushCalls: SyncPushRequest[] = [];
    const apiFetch: FetchLike = (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/v1/sync/push") && init?.method === "POST") {
        const req = JSON.parse(typeof init.body === "string" ? init.body : "{}") as SyncPushRequest;
        pushCalls.push(req);
        return Promise.resolve(
          jsonResponse({
            protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
            entityTypeManifestHash: "hash_v3",
            syncEpoch: "ep_1",
            serverCurrentSeq: 20,
            results: req.mutations.map((m, idx) => ({
              mutationId: m.mutationId,
              status: idx === 1 ? ("merged" as const) : ("applied" as const),
              canonicalEntityId: m.op.op === "prose.patch" ? m.op.documentId : m.op.entityId,
              newVersion: idx === 1 ? 3 : 1,
              syncSeq: 20 + idx,
            })),
          }),
        );
      }
      return Promise.reject(new Error(`Unexpected API call: ${url}`));
    };

    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:3456",
      token: "ink_test",
      fetch: apiFetch,
    });

    const flushRes = await flushOfflineQueue(client, { now: FIXED_NOW_MS });
    expect(flushRes).toEqual({ synced: 4, remaining: 0 });
    expect(pushCalls).toHaveLength(1);
    expect(pushCalls[0]?.clientId).toBe(queuedCreate.clientId);
    expect(pushCalls[0]?.mutations.map((m) => m.op.op)).toEqual([
      "object.upsert",
      "prose.patch",
      "relation.mutate",
      "daily.append",
    ]);
    expect(pushCalls[0]?.mutations[2]?.dependsOn).toEqual([queuedCreate.mutationId]);

    // Sync conflict / rejected handling inside a sync.push batch
    const conflictItem = await enqueueOfflineAction({
      kind: "clip-page",
      label: "Conflict Update",
      payload: {
        extracted: sample,
        existingDocumentId: asDocumentId("doc_conflict_1"),
        markdownOverride: "Conflicting local edit",
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: false,
      },
    });
    const retryableDaily = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Unauthorized Daily",
      payload: {
        title: "Retry Daily",
        url: "https://example.com/retry-daily",
        date: "2026-12-07",
      },
    });
    const conflictClientFetch: FetchLike = (_input, init) => {
      const req = JSON.parse(typeof init?.body === "string" ? init.body : "{}") as SyncPushRequest;
      return Promise.resolve(
        jsonResponse({
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          entityTypeManifestHash: "hash_v3",
          syncEpoch: "ep_1",
          serverCurrentSeq: 25,
          results: [
            {
              mutationId: req.mutations[0]!.mutationId,
              status: "conflict",
              conflict: {
                reason: "overlapping_changes",
                baseVersion: 1,
                serverVersion: 2,
                ancestorMarkdown: "base",
                serverMarkdown: "server",
                localMarkdown: "local",
              },
            },
            {
              mutationId: req.mutations[1]!.mutationId,
              status: "rejected",
              errorCode: "UNAUTHORIZED",
              errorMessage: "Token expired",
            },
          ],
        }),
      );
    };
    const conflictRes = await flushOfflineQueue(
      createInkadeClient({
        baseUrl: "http://127.0.0.1:3456",
        token: "ink_test",
        fetch: conflictClientFetch,
      }),
      { now: FIXED_NOW_MS },
    );
    expect(conflictRes.synced).toBe(0);
    expect(conflictRes.deadLetterCount).toBe(1);
    expect(conflictRes.remaining).toBe(1);

    const remainingAfterConflict = await loadOfflineQueueItems();
    const deadConflict = remainingAfterConflict.find((x) => x.id === conflictItem.id)!;
    const waitingDaily = remainingAfterConflict.find((x) => x.id === retryableDaily.id)!;
    expect(deadConflict.status).toBe("dead_letter");
    expect(waitingDaily.status).toBe("retry_wait");
    // Stable mutationId and deterministic nod_<ulid> survive failed sync/push for exact retry
    const preservedDailyMeta = await getOfflineQueueItemSyncMeta(waitingDaily);
    expect(preservedDailyMeta.mutationId).toBe(retryableDaily.mutationId);
    expect(preservedDailyMeta.entityId).toBe(retryableDaily.entityId);
  });

  test("isolates offline queue, tag cache, and popup drafts across re-pairing to a different server or principal token", async () => {
    const sample = makeSampleArticle({
      url: "https://intranet.example/deal",
      title: "Alice Confidential Deal",
      markdown: "Offer ceiling 420M EUR",
      htmlSnapshot: "",
      imageUrls: [],
    });

    await saveClipperSettings({
      serverUrl: "http://127.0.0.1:4101",
      webAppUrl: "http://127.0.0.1:4101",
      token: "ink_alice_clipper_token",
    });
    const aliceQueued = await enqueueOfflineAction({
      kind: "clip-page",
      label: "Alice Confidential Deal",
      payload: {
        extracted: sample,
        spaceId: asSpaceId("spc_research"),
        title: "Alice Confidential Deal",
        tags: [],
        mirrorImages: false,
        saveHtmlSnapshot: false,
      },
    });
    expect(aliceQueued.targetScope).toBeTruthy();

    await saveCachedWorkspaceTags([{ tag: "alice-secret-tag", count: 3 }]);
    await savePopupDraft({
      url: sample.url,
      title: "Alice Draft",
      tagsCsv: "alice-secret-tag",
      spaceId: asSpaceId("spc_research"),
      highlightNote: "",
      aiSummary: "",
      personalNote: "confidential",
      bodyOverride: "",
    });

    // Even before re-pairing, flushing with a client for a different server/token must NOT replay Alice's clip
    const foreignRequests: string[] = [];
    const foreignClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4102",
      token: "ink_carol_clipper_token",
      fetch: (input: string | URL | Request) => {
        foreignRequests.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
        return Promise.resolve(jsonResponse({ ok: true }));
      },
    });
    const blockedFlush = await flushOfflineQueue(foreignClient, { respectBackoff: false });
    expect(blockedFlush.synced).toBe(0);
    expect(foreignRequests).toEqual([]);
    const blockedRetry = await retryOfflineQueueItem(foreignClient, aliceQueued.id);
    expect(blockedRetry.synced).toBe(false);
    expect(foreignRequests).toEqual([]);

    // Re-pairing to server B / Carol purges Alice's queued clip, workspace tag cache, and popup draft
    await saveClipperSettings({
      serverUrl: "http://127.0.0.1:4102",
      webAppUrl: "http://127.0.0.1:4102",
      token: "ink_carol_clipper_token",
    });
    expect(await loadOfflineQueueItems()).toEqual([]);
    expect(await loadCachedWorkspaceTags()).toBeNull();
    expect(await loadPopupDraft(sample.url)).toBeNull();

    // Same server, switching token from Bob -> Alice also purges Bob's queued clip
    await saveClipperSettings({
      serverUrl: "http://127.0.0.1:4101",
      token: "ink_bob_clipper_token",
    });
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Bob Secret",
      payload: { url: "https://intranet.example/bob", tags: [] },
    });
    expect(await loadOfflineQueueItems()).toHaveLength(1);

    await saveClipperSettings({ token: "ink_alice_clipper_token" });
    // The gate seals Bob's unsent clip instead of deleting it, and reconnecting the original
    // Alice scope restores her sealed clip verbatim.
    const restored = await loadOfflineQueueItems();
    expect(restored.map((item) => item.label)).toEqual(["Alice Confidential Deal"]);
    expect(await loadPopupDraft(sample.url)).not.toBeNull();
    const registry = await loadQuarantineRegistry();
    const bobScope = computeClipperConnectionScopeKey(
      "http://127.0.0.1:4101",
      "ink_bob_clipper_token",
    );
    expect(registry.slots[bobScope]?.queue.map((item) => item.label)).toEqual(["Bob Secret"]);
  });
});

describe("apps/clipper offline-queue DEF-09 partition-scoped backoff (no head-of-line blocking)", () => {
  const NOW = FIXED_NOW_MS;
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  function mockClient(called: string[]) {
    return {
      clips: {
        ingestUrl(input: { url: string }) {
          called.push(input.url);
          return Promise.resolve({ document: { id: "doc_flushed_clip" } });
        },
      },
    } as unknown as InkadeClient;
  }

  test("a not-yet-due retry_wait only defers its own target document so unrelated items still flush", async () => {
    const poison = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Poison",
      payload: withTestOutboundConfirm({ url: "https://example.com/poison", tags: [] }),
    });
    const sameTarget = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Same target follow-up",
      payload: withTestOutboundConfirm({ url: "https://example.com/poison", tags: [] }),
    });
    const healthy = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Healthy",
      payload: withTestOutboundConfirm({ url: "https://example.com/healthy", tags: [] }),
    });

    await saveOfflineQueueItems(
      (await loadOfflineQueueItems()).map((item) =>
        item.id === poison.id
          ? {
              ...item,
              status: "retry_wait" as const,
              nextRetryAt: new Date(NOW + 120_000).toISOString(),
              lastError: {
                status: 503,
                code: "UPSTREAM",
                message: "gateway down",
                at: new Date(NOW).toISOString(),
              },
            }
          : item,
      ),
    );

    const called: string[] = [];
    const result = await flushOfflineQueue(mockClient(called), { now: NOW });

    expect(called).toEqual(["https://example.com/healthy"]);
    expect(result.synced).toBe(1);
    expect(result.remaining).toBe(2);

    const stored = await loadOfflineQueueItems();
    expect(stored.map((item) => item.id)).toEqual([poison.id, sameTarget.id]);
    expect(stored[0]?.status).toBe("retry_wait");
    // The same-target follower keeps its FIFO position and is never attempted early.
    expect(stored[1]?.status).toBe("pending");
    expect(stored[1]?.attempts).toBe(0);
    expect(healthy.id).toBeTruthy();
  });

  test("once the backoff window is due the same target flushes in strict FIFO order", async () => {
    const head = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Head",
      payload: withTestOutboundConfirm({ url: "https://example.com/a", tags: [] }),
    });
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Follower",
      payload: withTestOutboundConfirm({ url: "https://example.com/a", tags: [] }),
    });
    await saveOfflineQueueItems(
      (await loadOfflineQueueItems()).map((item) =>
        item.id === head.id
          ? {
              ...item,
              status: "retry_wait" as const,
              nextRetryAt: new Date(NOW).toISOString(),
            }
          : item,
      ),
    );

    const called: string[] = [];
    const result = await flushOfflineQueue(mockClient(called), { now: NOW });

    expect(called).toEqual(["https://example.com/a", "https://example.com/a"]);
    expect(result.synced).toBe(2);
    expect(result.remaining).toBe(0);
  });
});

describe("apps/clipper S1.5 outbound confirmation gate & legacy safety", () => {
  let webExt: InstalledWebExtMock;

  beforeEach(() => {
    webExt = installWebExtMock();
  });

  afterEach(() => {
    webExt.restore();
  });

  test("unconfirmed dispatch-ade and ingest-url never auto-send and never block authorized storage writes", async () => {
    const legacyAde = await enqueueOfflineAction({
      kind: "dispatch-ade",
      label: "Legacy ADE Handoff",
      payload: {
        url: "https://example.com/spec",
        title: "Spec",
        adeKind: "cursor",
        prompt: "Summarize architecture",
      },
    });
    const unconfirmedIngest = await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Unconfirmed URL Fetch",
      payload: { url: "https://example.com/fetch-later", tags: [] },
    });
    const authorizedDaily = await enqueueOfflineAction({
      kind: "append-daily",
      label: "Daily Note",
      payload: { title: "Read Later", url: "https://example.com/read", date: "2026-12-22" },
    });

    expect(requiresOutboundConfirmation(legacyAde)).toBe(true);
    expect(requiresOutboundConfirmation(unconfirmedIngest)).toBe(true);
    expect(requiresOutboundConfirmation(authorizedDaily)).toBe(false);
    expect(describeOutboundConfirmation(legacyAde)).toMatchObject({
      category: "outbound-dispatch",
      recipient: "cursor",
      requiresConfirmation: true,
      confirmed: false,
    });

    const called: string[] = [];
    const client = {
      clips: {
        ingestUrl: (input: { url: string }) => {
          called.push(`ingest:${input.url}`);
          return Promise.resolve({ document: { id: "doc_ing" } });
        },
      },
      documents: {
        getDaily: () => Promise.resolve({ document: { id: "doc_daily" } }),
      },
      outlineNodes: {
        create: (input: { contentMarkdown: string }) => {
          called.push(`daily:${input.contentMarkdown}`);
          return Promise.resolve({ id: "nod_1" });
        },
      },
      threadBindings: {
        upsert: () => {
          called.push("ade:dispatch");
          return Promise.resolve({ id: "bnd_1" });
        },
      },
    } as unknown as InkadeClient;

    // Direct execution must fail closed without confirmation.
    let rejected: unknown = null;
    try {
      await executeOfflineQueueItem(client, legacyAde);
    } catch (err) {
      rejected = err;
    }
    expect(rejected).toBeInstanceOf(OutboundConfirmationRequiredError);

    // Automatic flush skips unconfirmed outbound/fetch items while flushing authorized daily append.
    const flushed = await flushOfflineQueue(client, { now: FIXED_NOW_MS });
    expect(flushed.synced).toBe(1);
    expect(flushed.remaining).toBe(2);
    expect(flushed.skippedUnconfirmedCount).toBe(2);
    expect(called.every((entry) => entry.startsWith("daily:"))).toBe(true);

    // Single-item retry without confirmation stays awaiting confirmation.
    const blockedRetry = await retryOfflineQueueItem(client, unconfirmedIngest.id);
    expect(blockedRetry.synced).toBe(false);
    expect(blockedRetry.awaitingConfirmation).toBe(true);
    expect(called.some((entry) => entry.startsWith("ingest:"))).toBe(false);

    // Single-item retry WITH explicit confirmation executes cleanly.
    const confirmedRetry = await retryOfflineQueueItem(client, unconfirmedIngest.id, {
      confirmOutbound: {
        confirmedAt: "2026-12-22T12:00:00.000Z",
        recipient: "Inkade server URL fetcher",
        scopeSummary: "Public URL fetch",
      },
    });
    expect(confirmedRetry.synced).toBe(true);
    expect(confirmedRetry.remaining).toBe(1);
    expect(called).toContain("ingest:https://example.com/fetch-later");
    expect((await loadOfflineQueueItems()).map((item) => item.id)).toEqual([legacyAde.id]);
  });

  test("legacy unscoped queue items are fail-closed as foreign when an account is active and quarantined instead of replayed", async () => {
    await saveClipperSettings({
      serverUrl: "https://account-b.example.com",
      token: "ink_account_b",
    });
    await saveOfflineQueueItems([
      {
        id: "oq_legacy_unscoped",
        kind: "append-daily",
        label: "Legacy unscoped daily item",
        payload: { title: "Legacy", url: "https://example.com/legacy" },
        createdAt: "2026-10-01T00:00:00.000Z",
        attempts: 0,
        status: "pending",
        nextRetryAt: null,
        lastError: null,
      },
    ]);

    let apiCalls = 0;
    const activeClient = createInkadeClient({
      baseUrl: "https://account-b.example.com",
      token: "ink_account_b",
      fetch: () => {
        apiCalls += 1;
        return Promise.resolve(jsonResponse({}));
      },
    });
    const flushRes = await flushOfflineQueue(activeClient, { now: FIXED_NOW_MS });
    expect(flushRes.synced).toBe(0);
    expect(apiCalls).toBe(0);

    const { quarantineForeignScopeItems } = await import("./scope-quarantine.ts");
    const activeScope = computeClipperConnectionScopeKey(
      "https://account-b.example.com",
      "ink_account_b",
    );
    const sealed = await quarantineForeignScopeItems(activeScope);
    expect(sealed).toBe(1);
    expect(await loadOfflineQueueItems()).toHaveLength(0);
    const registry = await loadQuarantineRegistry();
    expect(
      Object.values(registry.slots).some((slot) =>
        slot.queue.some((q) => q.id === "oq_legacy_unscoped"),
      ),
    ).toBe(true);
  });
});
