import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core";
import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import { saveClipperSettings } from "../shared/storage/settings.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { loadPendingPairingSession, savePendingPairingSession } from "../shared/storage/pairing.ts";
import { handleAdeAndOfflineMessage } from "./handlers/ade-and-offline.ts";
import {
  handleBgClipPageMessage,
  handleUiClipArticleMessage,
} from "./handlers/clip-actions.ts";
import { handleHighlightMessage } from "./handlers/highlight-actions.ts";
import { handlePageAndPairingMessage } from "./handlers/page-and-pairing.ts";

function createMemoryStorageArea() {
  const store: Record<string, unknown> = {};
  return {
    store,
    get(keys?: string | readonly string[] | null) {
      if (!keys) return Promise.resolve({ ...store });
      const list: readonly string[] = typeof keys === "string" ? [keys] : keys;
      const out: Record<string, unknown> = {};
      for (const k of list) {
        if (k in store) out[k] = store[k];
      }
      return Promise.resolve(out);
    },
    set(items: Record<string, unknown>) {
      Object.assign(store, items);
      return Promise.resolve();
    },
    remove(keys: string | readonly string[]) {
      const list: readonly string[] = typeof keys === "string" ? [keys] : keys;
      for (const k of list) delete store[k];
      return Promise.resolve();
    },
  };
}

const SAMPLE_ARTICLE: ExtractedArticle = {
  url: "https://example.com/post",
  title: "Handler Dispatch Spec",
  markdown: "# Handler Dispatch Spec\n\nBody",
  excerpt: "Body",
  htmlSnapshot: "<article><h1>Handler Dispatch Spec</h1></article>",
  cleanHtml: "<article><h1>Handler Dispatch Spec</h1></article>",
  imageUrls: [],
  meta: { domain: "example.com" },
  variables: {},
  extractor: "defuddle-full",
};

function createDeferredResponse(): {
  readonly sendResponse: (res: unknown) => void;
  readonly promise: Promise<unknown>;
} {
  let resolveFn!: (value: unknown) => void;
  const promise = new Promise<unknown>((resolve) => {
    resolveFn = resolve;
  });
  return {
    sendResponse: (res: unknown) => resolveFn(res),
    promise,
  };
}

describe("@inkade/clipper background message handlers", () => {
  let prevChrome: unknown;
  let prevBrowser: unknown;
  let prevFetch: typeof globalThis.fetch;
  let prevLocalStorage: PropertyDescriptor | undefined;
  let runtimeMessages: unknown[];
  let openedTabs: Array<{ readonly url: string }>;

  beforeEach(() => {
    const g = globalThis as unknown as {
      chrome?: unknown;
      browser?: unknown;
      localStorage?: Storage;
    };
    prevChrome = g.chrome;
    prevBrowser = g.browser;
    prevFetch = globalThis.fetch;
    prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    delete g.browser;
    delete (g as { localStorage?: Storage }).localStorage;

    runtimeMessages = [];
    openedTabs = [];

    const localArea = createMemoryStorageArea();
    const syncArea = createMemoryStorageArea();
    g.chrome = {
      storage: { local: localArea, sync: syncArea },
      runtime: {
        sendMessage(msg: unknown) {
          runtimeMessages.push(msg);
          return Promise.resolve(undefined);
        },
      },
      tabs: {
        create(opts: { readonly url: string }) {
          openedTabs.push(opts);
          return Promise.resolve({ id: 99, url: opts.url });
        },
        sendMessage() {
          return Promise.resolve(undefined);
        },
      },
      action: {
        setBadgeText() {
          return Promise.resolve();
        },
        setBadgeBackgroundColor() {
          return Promise.resolve();
        },
      },
    };
  });

  afterEach(() => {
    const g = globalThis as unknown as { chrome?: unknown; browser?: unknown };
    if (prevChrome !== undefined) g.chrome = prevChrome;
    else delete g.chrome;
    if (prevBrowser !== undefined) g.browser = prevBrowser;
    else delete g.browser;
    globalThis.fetch = prevFetch;
    if (prevLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    }
  });

  test("returns false for unmatched message types or missing required payloads", () => {
    const noop = () => {};
    expect(handlePageAndPairingMessage({ type: "UNKNOWN_MSG" }, 1, undefined, noop)).toBe(false);
    expect(handleBgClipPageMessage({ type: "INKADE_BG_CLIP_PAGE" }, 1, noop)).toBe(false);
    expect(handleUiClipArticleMessage({ type: "INKADE_UI_CLIP_ARTICLE" }, 1, noop)).toBe(false);
    expect(
      handleHighlightMessage({ type: "INKADE_UI_CREATE_HIGHLIGHT" }, 1, undefined, undefined, noop),
    ).toBe(false);
    expect(handleAdeAndOfflineMessage({ type: "INKADE_UI_DISPATCH_ADE" }, 1, noop)).toBe(false);
  });

  test("routes INKADE_SELECTION_CHANGED, INKADE_UI_OPEN_DOC, and INKADE_PROXY_FETCH", async () => {
    const selDeferred = createDeferredResponse();
    expect(
      handlePageAndPairingMessage(
        {
          type: "INKADE_SELECTION_CHANGED",
          selection: { url: "https://example.com", title: "Ex", quote: "hello", prefixContext: "", suffixContext: "" },
          selectionMarkdown: "> hello",
        },
        7,
        "https://example.com",
        selDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await selDeferred.promise).toEqual({ ok: true });
    expect(runtimeMessages).toContainEqual({
      type: "INKADE_SELECTION_CHANGED",
      tabId: 7,
      selection: { url: "https://example.com", title: "Ex", quote: "hello", prefixContext: "", suffixContext: "" },
      selectionMarkdown: "> hello",
    });

    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      webAppUrl: "https://app.inkade.test",
      token: "tok_1",
    });
    const openDeferred = createDeferredResponse();
    expect(
      handlePageAndPairingMessage(
        { type: "INKADE_UI_OPEN_DOC", documentId: "doc_123" },
        7,
        undefined,
        openDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await openDeferred.promise).toEqual({ ok: true });
    expect(openedTabs).toEqual([{ url: "https://app.inkade.test/docs/doc_123" }]);

    globalThis.fetch = (() =>
      Promise.resolve(
        new Response("<html>ok</html>", {
          status: 200,
          statusText: "OK",
          headers: { "content-type": "text/html" },
        }),
      )) as unknown as typeof globalThis.fetch;
    const proxyDeferred = createDeferredResponse();
    expect(
      handlePageAndPairingMessage(
        { type: "INKADE_PROXY_FETCH", url: "https://example.com/feed" },
        7,
        undefined,
        proxyDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await proxyDeferred.promise).toEqual({
      ok: true,
      status: 200,
      statusText: "OK",
      contentType: "text/html",
      bodyText: "<html>ok</html>",
    });
  });

  test("enforces nonce and origin validation in INKADE_COMPLETE_PAIRING", async () => {
    await savePendingPairingSession({
      nonce: "nonce_expected",
      expectedOrigin: "https://app.inkade.test",
      createdAt: Date.now(),
    });

    const badNonce = createDeferredResponse();
    expect(
      handlePageAndPairingMessage(
        {
          type: "INKADE_COMPLETE_PAIRING",
          nonce: "wrong",
          serverUrl: "https://api.inkade.test",
          token: "tok_abc",
        },
        1,
        "https://app.inkade.test/clipper/pair",
        badNonce.sendResponse,
      ),
    ).toBe(true);
    expect(await badNonce.promise).toMatchObject({ ok: false });

    const badOrigin = createDeferredResponse();
    expect(
      handlePageAndPairingMessage(
        {
          type: "INKADE_COMPLETE_PAIRING",
          nonce: "nonce_expected",
          serverUrl: "https://api.inkade.test",
          token: "tok_abc",
        },
        1,
        "https://evil.example.com/pair",
        badOrigin.sendResponse,
      ),
    ).toBe(true);
    expect(await badOrigin.promise).toMatchObject({ ok: false });

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              tokenName: "Browser Clipper",
              principalKind: "api_token",
              effectiveSummary: "write:*",
              visibleSpaces: [
                { id: "spc_inbox", slug: "inbox", name: "Inbox", archivedAt: null },
              ],
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    }) as unknown as typeof globalThis.fetch;

    const validPairing = createDeferredResponse();
    expect(
      handlePageAndPairingMessage(
        {
          type: "INKADE_COMPLETE_PAIRING",
          nonce: "nonce_expected",
          serverUrl: "https://api.inkade.test",
          webAppUrl: "https://app.inkade.test",
          token: "tok_abc",
        },
        1,
        "https://app.inkade.test/clipper/pair",
        validPairing.sendResponse,
      ),
    ).toBe(true);
    expect(await validPairing.promise).toEqual({
      ok: true,
      tokenName: "Browser Clipper",
      spacesCount: 1,
    });
    expect(await loadPendingPairingSession()).toBeNull();
  });

  test("clip & ADE handlers queue offline on network error and report quota errors instead of swallowing", async () => {
    const unconfiguredClip = createDeferredResponse();
    expect(
      handleBgClipPageMessage(
        { type: "INKADE_BG_CLIP_PAGE", article: SAMPLE_ARTICLE },
        5,
        unconfiguredClip.sendResponse,
      ),
    ).toBe(true);
    expect(await unconfiguredClip.promise).toMatchObject({ ok: false });

    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_1",
      defaultSpaceId: asSpaceId("spc_1"),
    });

    globalThis.fetch = (() =>
      Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof globalThis.fetch;

    const queuedClip = createDeferredResponse();
    expect(
      handleUiClipArticleMessage(
        { type: "INKADE_UI_CLIP_ARTICLE", article: SAMPLE_ARTICLE },
        5,
        queuedClip.sendResponse,
      ),
    ).toBe(true);
    expect(await queuedClip.promise).toMatchObject({ ok: true, queued: true });
    expect(await loadOfflineQueueItems()).toHaveLength(1);

    // Simulate quota failure on local.set when enqueueing offline action
    const g = globalThis as unknown as {
      chrome: {
        storage: {
          local: {
            get: (keys?: string | readonly string[] | null) => Promise<Record<string, unknown>>;
            set: (items: Record<string, unknown>) => Promise<void>;
          };
        };
      };
    };
    const origSet = g.chrome.storage.local.set;
    g.chrome.storage.local.set = () =>
      Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError"));

    const quotaFailedAde = createDeferredResponse();
    expect(
      handleAdeAndOfflineMessage(
        {
          type: "INKADE_UI_DISPATCH_ADE",
          url: "https://example.com/post",
          anchor: { url: "https://example.com/post", title: "T", quote: "Q", prefixContext: "", suffixContext: "" },
        },
        5,
        quotaFailedAde.sendResponse,
      ),
    ).toBe(true);
    expect(await quotaFailedAde.promise).toMatchObject({
      ok: false,
      error: "Offline queue storage quota exceeded",
    });

    g.chrome.storage.local.set = origSet;
  });

  test("routes highlight delete and offline queue flush cleanly", async () => {
    const unconfiguredFlush = createDeferredResponse();
    expect(
      handleAdeAndOfflineMessage({ type: "INKADE_FLUSH_OFFLINE_QUEUE" }, undefined, unconfiguredFlush.sendResponse),
    ).toBe(true);
    expect(await unconfiguredFlush.promise).toMatchObject({ ok: false });

    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_1",
    });

    const deletedUrls: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (init?.method === "DELETE") {
        deletedUrls.push(url);
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ highlights: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    }) as unknown as typeof globalThis.fetch;

    const deleteHl = createDeferredResponse();
    expect(
      handleHighlightMessage(
        {
          type: "INKADE_UI_DELETE_HIGHLIGHT",
          highlightId: "hl_123",
          documentId: "doc_456",
        },
        12,
        undefined,
        undefined,
        deleteHl.sendResponse,
      ),
    ).toBe(true);
    expect(await deleteHl.promise).toEqual({ ok: true });
    expect(deletedUrls.some((u) => u.endsWith("/api/v1/highlights/hl_123"))).toBe(true);

    const flushRes = createDeferredResponse();
    expect(
      handleAdeAndOfflineMessage({ type: "INKADE_FLUSH_OFFLINE_QUEUE" }, undefined, flushRes.sendResponse),
    ).toBe(true);
    expect(await flushRes.promise).toEqual({ ok: true, synced: 0, remaining: 0 });
  });
});
