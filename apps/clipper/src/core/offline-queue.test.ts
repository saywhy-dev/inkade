import { beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import { InkadeApiError, type InkadeClient } from "@inkade/sdk";
import { buildManifestForTarget } from "../../scripts/manifests.ts";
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
import { CLIPPER_OFFLINE_QUEUE_KEY } from "../shared/storage/area.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { buildAntiHotlinkDnrRules } from "./dnr-rules.ts";
import {
  formatClipperQueueItemAsMarkdown,
  OFFLINE_ACTION_REGISTRY,
  VALID_QUEUE_KINDS,
} from "./offline-action-registry.ts";
import {
  discardClipperDeadLetterItem,
  enqueueOfflineAction,
  flushOfflineQueue,
  listClipperDeadLetterItems,
  listClipperEvictedItems,
  retryClipperDeadLetterItem,
  retryOfflineQueueItem,
} from "./offline-queue.ts";
import {
  countClipperQueueBuckets,
  formatQueueItemErrorText,
  isRetryableNetworkError,
} from "./offline-queue-policy.ts";

let memoryStore: Record<string, unknown> = {};

function installMockStorage(): void {
  memoryStore = {};
  (globalThis as unknown as { chrome: unknown }).chrome = {
    storage: {
      local: {
        get: (key: string) => Promise.resolve({ [key]: memoryStore[key] }),
        set: (patch: Record<string, unknown>) => {
          Object.assign(memoryStore, patch);
          return Promise.resolve();
        },
      },
    },
    action: {
      setBadgeBackgroundColor: () => Promise.resolve(),
      setBadgeText: () => Promise.resolve(),
    },
  };
}

describe("apps/clipper offline-queue SZ-07 classification & dead-letter", () => {
  beforeEach(() => {
    installMockStorage();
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

    const res = await flushOfflineQueue(client);
    expect(called).toEqual(["https://example.com/1"]);
    expect(res.synced).toBe(0);
    expect(res.remaining).toBe(5);

    const stored = await loadOfflineQueueItems();
    expect(stored).toHaveLength(5);
    expect((stored[0] as { status?: string }).status).toBe("retry_wait");
    expect((stored[0] as { nextRetryAt?: string | null }).nextRetryAt).toBeTruthy();
    expect(stored[1]?.attempts).toBe(0);
    expect(Array.isArray(memoryStore[CLIPPER_OFFLINE_QUEUE_KEY])).toBe(true);
  });

  test("409/403/400/404 move item to dead_letter preserving payload while allowing later items to sync", async () => {
    await enqueueOfflineAction({
      kind: "ingest-url",
      label: "Conflicting Clip",
      payload: { url: "https://example.com/conflict", title: "Keep My Content", tags: ["important"] },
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

    const res = await flushOfflineQueue(client);
    expect(res.synced).toBe(1);
    expect(res.remaining).toBe(0);

    const stored = await loadOfflineQueueItems();
    expect(stored).toHaveLength(1);
    expect(stored[0]?.label).toBe("Conflicting Clip");
    expect((stored[0] as { status?: string }).status).toBe("dead_letter");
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

    const first = await flushOfflineQueue(failingClient);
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
    (globalThis as unknown as { chrome: unknown }).chrome = {
      storage: {
        local: {
          get: (key: string) => Promise.resolve({ [key]: memoryStore[key] }),
          set: () => Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError")),
        },
      },
    };
    const quotaFlush = await flushOfflineQueue({
      clips: {
        ingestUrl: () => Promise.resolve({ document: { id: "doc_q" } }),
      },
    } as unknown as InkadeClient);
    expect(quotaFlush.lastError).toContain("quota exceeded");
    expect(quotaFlush.remaining).toBe(1);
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
    const first = await flushOfflineQueue(throttledClient);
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
    const paused = await flushOfflineQueue(countingClient);
    expect(calls).toBe(0);
    expect(paused.synced).toBe(0);
    expect(paused.remaining).toBe(1);

    const resumed = await flushOfflineQueue(countingClient, { now: Date.now() + 10 * 60 * 1000 });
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
      await flushOfflineQueue(deadLetterClient, { now: 1_800_000_000_000 + i * 1000 });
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
    const res = await flushOfflineQueue(throttledClient, { maxDeadLetterItems: 1 });
    expect(res.synced).toBe(0);

    const stored = await loadOfflineQueueItems();
    expect(
      stored.filter((item) => item.status === "dead_letter").map((item) => item.label),
    ).toEqual(["Dead 3"]);
    expect(
      stored.filter((item) => item.status === "evicted").map((item) => item.label),
    ).toEqual(["Dead 1", "Dead 2"]);
    expect((await listClipperEvictedItems()).map((item) => item.label)).toEqual(["Dead 1", "Dead 2"]);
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
      payload: { url: "https://example.com/first", tags: [] },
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
    expect(READER_THEMES.map((r) => r.id)).toEqual(["light", "sepia", "dark"]);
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
});
