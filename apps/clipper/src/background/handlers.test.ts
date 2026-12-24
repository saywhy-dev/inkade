import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { saveClipperSettingsForTests as saveClipperSettings } from "../test-helpers/seed-connection.ts";
import { asSpaceId } from "@inkade/core/clipper-lite";
import { initInkadeI18n, t } from "@inkade/i18n";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import {
  DEFAULT_CLIPPER_SETTINGS,
  loadClipperSettings,
  normalizeServerUrl,
} from "../shared/storage/settings.ts";
import { loadOfflineQueueItems } from "../shared/storage/offline-queue.ts";
import { loadPendingPairingSession, savePendingPairingSession } from "../shared/storage/pairing.ts";
import {
  createDeferredResponse,
  jsonResponse,
  makeSampleArticle,
} from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";
import { handlePageReady } from "./handlers/page-and-pairing.ts";
import { isSafeProxyFetchTarget } from "../core/proxy-fetch-guard.ts";
import { BACKGROUND_MESSAGE_ROUTES, dispatchBackgroundMessage } from "./router.ts";

const SAMPLE_ARTICLE = makeSampleArticle({
  title: "Handler Dispatch Spec",
  markdown: "# Handler Dispatch Spec\n\nBody",
  excerpt: "Body",
  htmlSnapshot: "<article><h1>Handler Dispatch Spec</h1></article>",
  cleanHtml: "<article><h1>Handler Dispatch Spec</h1></article>",
});

describe("@inkade/clipper background message handlers", () => {
  let webExt: InstalledWebExtMock;
  let prevFetch: typeof globalThis.fetch;
  let prevLocalStorage: PropertyDescriptor | undefined;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    prevFetch = globalThis.fetch;
    prevLocalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    delete (globalThis as { localStorage?: Storage }).localStorage;

    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve(undefined),
      tabsSendMessage: () => Promise.resolve(undefined),
    });
  });

  afterEach(() => {
    webExt.restore();
    globalThis.fetch = prevFetch;
    if (prevLocalStorage) {
      Object.defineProperty(globalThis, "localStorage", prevLocalStorage);
    } else {
      delete (globalThis as { localStorage?: Storage }).localStorage;
    }
    initInkadeI18n("zh-CN");
  });

  test("returns false for unmatched message types or missing required payloads", () => {
    const noop = () => {};
    expect(Object.keys(BACKGROUND_MESSAGE_ROUTES).length).toBeGreaterThanOrEqual(16);
    expect(dispatchBackgroundMessage({ type: "UNKNOWN_MSG" }, { tabId: 1 }, noop)).toBe(false);
    expect(dispatchBackgroundMessage({ type: CLIPPER_MESSAGES.bgClipPage }, { tabId: 1 }, noop)).toBe(false);
    expect(dispatchBackgroundMessage({ type: CLIPPER_MESSAGES.uiClipArticle }, { tabId: 1 }, noop)).toBe(false);
    expect(dispatchBackgroundMessage({ type: CLIPPER_MESSAGES.uiCreateHighlight }, { tabId: 1 }, noop)).toBe(false);
    expect(dispatchBackgroundMessage({ type: CLIPPER_MESSAGES.uiDispatchAde }, { tabId: 1 }, noop)).toBe(false);
  });

  test("routes INKADE_SELECTION_CHANGED, INKADE_UI_OPEN_DOC, and INKADE_PROXY_FETCH", async () => {
    const selDeferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.selectionChanged,
          selection: { url: "https://example.com", title: "Ex", quote: "hello", prefixContext: "", suffixContext: "" },
          selectionMarkdown: "> hello",
        },
        { tabId: 7, tabUrl: "https://example.com" },
        selDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await selDeferred.promise).toEqual({ ok: true });
    expect(webExt.sentMessages).toContainEqual({
      type: CLIPPER_MESSAGES.selectionChanged,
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
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.uiOpenDoc, documentId: "doc_123" },
        { tabId: 7 },
        openDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await openDeferred.promise).toEqual({ ok: true });
    expect(webExt.openedTabs).toEqual([{ url: "https://app.inkade.test/docs/doc_123" }]);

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
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.proxyFetch, url: "https://example.com/feed" },
        { tabId: 7 },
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

  test("INKADE_PROXY_FETCH fails closed on unsafe URLs, redirects, methods, and oversized bodies", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (() => {
      fetchCalls += 1;
      return Promise.resolve(new Response("should not be fetched", { status: 200 }));
    }) as unknown as typeof globalThis.fetch;

    const blockedTargets = [
      "http://127.0.0.1:3456/api",
      "http://169.254.169.254/latest/meta-data",
      "http://10.0.0.5/feed",
      "http://[::1]/feed",
      "http://printer.local/feed",
      "http://service.internal/feed",
      "file:///etc/passwd",
    ];
    for (const url of blockedTargets) {
      const deferred = createDeferredResponse();
      expect(
        dispatchBackgroundMessage(
          { type: CLIPPER_MESSAGES.proxyFetch, url },
          { tabId: 7 },
          deferred.sendResponse,
        ),
      ).toBe(true);
      expect(await deferred.promise).toMatchObject({ ok: false, status: 403, blocked: true });
    }

    const postDeferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.proxyFetch, url: "https://example.com/feed", method: "POST" },
        { tabId: 7 },
        postDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await postDeferred.promise).toMatchObject({ ok: false, status: 403, blocked: true });
    expect(fetchCalls).toBe(0);

    // 3xx redirects are never followed: a Location header must not smuggle an unvalidated hop.
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(null, { status: 302, headers: { location: "http://127.0.0.1/" } }),
      )) as unknown as typeof globalThis.fetch;
    const redirectDeferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.proxyFetch, url: "https://example.com/redirect" },
        { tabId: 7 },
        redirectDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await redirectDeferred.promise).toMatchObject({
      ok: false,
      status: 403,
      statusText: "REDIRECT_BLOCKED",
      blocked: true,
    });

    // Bodies over 2 MB are aborted while streaming instead of buffered into memory.
    globalThis.fetch = (() =>
      Promise.resolve(
        new Response("x".repeat(2 * 1024 * 1024 + 1), { status: 200 }),
      )) as unknown as typeof globalThis.fetch;
    const oversizedDeferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.proxyFetch, url: "https://example.com/huge" },
        { tabId: 7 },
        oversizedDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await oversizedDeferred.promise).toMatchObject({ ok: false, status: 413, blocked: true });
  });

  test("INKADE_COMPLETE_PAIRING fails closed when the pinned origin has no sender tab URL", async () => {
    await savePendingPairingSession({
      nonce: "nonce_missing_sender",
      expectedOrigin: "https://app.inkade.test",
      createdAt: Date.now(),
    });

    const deferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.completePairing,
          nonce: "nonce_missing_sender",
          serverUrl: "https://api.inkade.test",
          token: "tok_abc",
        },
        { tabId: 1 },
        deferred.sendResponse,
      ),
    ).toBe(true);
    expect(await deferred.promise).toEqual({
      ok: false,
      error: t("clipper.pairingOriginMismatch"),
    });
    expect(await loadPendingPairingSession()).not.toBeNull();
  });

  test("enforces nonce and origin validation in INKADE_COMPLETE_PAIRING", async () => {
    await savePendingPairingSession({
      nonce: "nonce_expected",
      expectedOrigin: "https://app.inkade.test",
      createdAt: Date.now(),
    });

    const badNonce = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.completePairing,
          nonce: "wrong",
          serverUrl: "https://api.inkade.test",
          token: "tok_abc",
        },
        { tabId: 1, tabUrl: "https://app.inkade.test/clipper/pair" },
        badNonce.sendResponse,
      ),
    ).toBe(true);
    expect(await badNonce.promise).toEqual({
      ok: false,
      error: t("clipper.pairingSessionInvalid"),
    });

    const badOrigin = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.completePairing,
          nonce: "nonce_expected",
          serverUrl: "https://api.inkade.test",
          token: "tok_abc",
        },
        { tabId: 1, tabUrl: "https://evil.example.com/pair" },
        badOrigin.sendResponse,
      ),
    ).toBe(true);
    expect(await badOrigin.promise).toEqual({
      ok: false,
      error: t("clipper.pairingOriginMismatch"),
    });

    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (url.endsWith("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            tokenName: "Browser Clipper",
            principalKind: "api_token",
            effectiveSummary: "write:*",
            visibleSpaces: [
              { id: "spc_inbox", slug: "inbox", name: "Inbox", archivedAt: null },
            ],
          }),
        );
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    }) as unknown as typeof globalThis.fetch;

    const validPairing = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.completePairing,
          nonce: "nonce_expected",
          serverUrl: "https://api.inkade.test",
          webAppUrl: "https://app.inkade.test",
          token: "tok_abc",
        },
        { tabId: 1, tabUrl: "https://app.inkade.test/clipper/pair" },
        validPairing.sendResponse,
      ),
    ).toBe(true);
    expect(await validPairing.promise).toEqual({
      ok: true,
      tokenName: "Browser Clipper",
      spacesCount: 1,
      affectedQueueCount: 0,
      restoredQueueCount: 0,
    });
    expect(await loadPendingPairingSession()).toBeNull();
  });

  test("clip & ADE handlers queue offline on network error and report quota errors instead of swallowing", async () => {
    const unconfiguredClip = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.bgClipPage, article: SAMPLE_ARTICLE },
        { tabId: 5 },
        unconfiguredClip.sendResponse,
      ),
    ).toBe(true);
    expect(await unconfiguredClip.promise).toEqual({
      ok: false,
      error: t("clipper.setupPromptTitle"),
    });

    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_1",
      defaultSpaceId: asSpaceId("spc_1"),
    });

    globalThis.fetch = (() =>
      Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof globalThis.fetch;

    const queuedClip = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.uiClipArticle, article: SAMPLE_ARTICLE },
        { tabId: 5 },
        queuedClip.sendResponse,
      ),
    ).toBe(true);
    expect(await queuedClip.promise).toMatchObject({ ok: true, queued: true });
    expect(await loadOfflineQueueItems()).toHaveLength(1);

    // Simulate quota failure on local.set when enqueueing offline action
    const origSet = webExt.local.set.bind(webExt.local);
    webExt.local.set = () =>
      Promise.reject(new DOMException("Quota exceeded", "QuotaExceededError"));

    const quotaFailedAde = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.uiDispatchAde,
          url: "https://example.com/post",
          anchor: { url: "https://example.com/post", title: "T", quote: "Q", prefixContext: "", suffixContext: "" },
        },
        { tabId: 5 },
        quotaFailedAde.sendResponse,
      ),
    ).toBe(true);
    expect(await quotaFailedAde.promise).toEqual({
      ok: false,
      error: "STORAGE_QUOTA_EXCEEDED",
    });

    webExt.local.set = origSet;
  });

  test("routes highlight delete and offline queue flush cleanly", async () => {
    const unconfiguredFlush = createDeferredResponse();
    expect(
      dispatchBackgroundMessage({ type: CLIPPER_MESSAGES.flushOfflineQueue }, {}, unconfiguredFlush.sendResponse),
    ).toBe(true);
    expect(await unconfiguredFlush.promise).toEqual({
      ok: false,
      error: t("clipper.setupPromptTitle"),
    });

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
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      return Promise.resolve(jsonResponse({ comments: [] }));
    }) as unknown as typeof globalThis.fetch;

    const deleteHl = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.uiDeleteHighlight,
          commentId: "cmt_123",
          documentId: "doc_456",
        },
        { tabId: 12 },
        deleteHl.sendResponse,
      ),
    ).toBe(true);
    expect(await deleteHl.promise).toEqual({ ok: true });
    expect(deletedUrls.some((u) => u.endsWith("/api/v1/comments/cmt_123"))).toBe(true);

    const flushRes = createDeferredResponse();
    expect(
      dispatchBackgroundMessage({ type: CLIPPER_MESSAGES.flushOfflineQueue }, {}, flushRes.sendResponse),
    ).toBe(true);
    // P2-23: the flush acknowledgement carries the authoritative post-flush queue snapshot.
    const flushAck = (await flushRes.promise) as {
      readonly ok: boolean;
      readonly synced: number;
      readonly remaining: number;
      readonly snapshot?: {
        readonly revision: number;
        readonly scopeKey: string | null;
        readonly items: readonly unknown[];
        readonly counts: { readonly total: number };
      };
    };
    expect(flushAck).toMatchObject({ ok: true, synced: 0, remaining: 0 });
    expect(flushAck.snapshot?.items).toEqual([]);
    expect(flushAck.snapshot?.counts.total).toBe(0);
    expect(typeof flushAck.snapshot?.revision).toBe("number");
    expect(flushAck.snapshot?.scopeKey).toBeString();
  });

  test("isSafeProxyFetchTarget fails closed on full IPv4/IPv6 CIDR matrix, trailing-dot localhost, NAT64, Teredo, and malformed URLs", () => {
    const blocked = [
      "http://.:80/",
      "https://user:pass@example.com/",
      "http://0.0.0.0/",
      "http://0.1.2.3/",
      "http://10.0.0.1/",
      "http://100.64.0.1/",
      "http://100.127.255.254/",
      "http://127.0.0.1/",
      "http://169.254.169.254/latest/meta-data",
      "http://172.16.0.1/",
      "http://172.31.255.254/",
      "http://192.0.0.1/",
      "http://192.0.2.1/",
      "http://192.88.99.1/",
      "http://192.168.1.1/",
      "http://198.18.0.1/",
      "http://198.19.255.254/",
      "http://198.51.100.1/",
      "http://203.0.113.1/",
      "http://224.0.0.1/",
      "http://240.0.0.1/",
      "http://localhost./",
      "http://localhost../",
      "http://metadata/",
      "http://metadata./",
      "http://instance-data/",
      "http://instance-data:80/",
      "http://127.0.0.1../",
      "http://sub.localhost./",
      "http://traefik.me/",
      "http://foo.traefik.me/",
      "http://foo.traefik.me../",
      "http://vcap.me/",
      "http://bar.vcap.me/",
      "http://localho.st/",
      "http://baz.localho.st/",
      "http://nas.local/",
      "http://db.internal/",
      "http://router.home.arpa/",
      "http://[::]/",
      "http://[::1]/",
      "http://[0:0:0:0:0:0:0:1]/",
      "http://[0:0:0:0:0:ffff:127.0.0.1]/",
      "http://[::ffff:0:127.0.0.1]/",
      "http://[::ffff:0:169.254.169.254]/latest/meta-data/",
      "http://[0:0:0:0:ffff:0:7f00:1]/",
      "http://[2001:db8::1]/",
      "http://[2002:0101:0101::1]/",
      "http://[3fff::1]/",
      "http://[5f00::1]/",
      "http://[fec0::1]/",
      "http://[64:ff9b::127.0.0.1]/",
      "http://[64:ff9b:1::1]/",
      "http://[100::1]/",
      "http://[2001::1]/",
      "http://[2001:2::1]/",
      "http://[2002:7f00:0001::]/",
      "http://[fc00::1]/",
      "http://[fd12:3456::1]/",
      "http://[fe80::1]/",
      "http://[fe80::1%25eth0]/",
      "http://[ff02::1]/",
    ];
    for (const url of blocked) {
      expect(isSafeProxyFetchTarget(url), `expected blocked: ${url}`).toBe(false);
    }

    expect(isSafeProxyFetchTarget("https://example.com/article")).toBe(true);
    expect(isSafeProxyFetchTarget("https://1.1.1.1/")).toBe(true);
    expect(isSafeProxyFetchTarget("https://192.88.98.1/")).toBe(true);
    expect(isSafeProxyFetchTarget("https://198.51.101.1/")).toBe(true);
    expect(isSafeProxyFetchTarget("https://203.0.114.1/")).toBe(true);
    expect(isSafeProxyFetchTarget("https://[2606:4700:4700::1111]/")).toBe(true);
  });

  test("INKADE_PROXY_FETCH blocks opaqueredirect responses and reports FETCH_TIMEOUT when aborted", async () => {
    globalThis.fetch = (() =>
      Promise.resolve({
        ok: false,
        status: 0,
        statusText: "",
        type: "opaqueredirect",
        headers: new Headers(),
        body: null,
      } as unknown as Response)) as unknown as typeof globalThis.fetch;

    const opaqueDeferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.proxyFetch, url: "https://example.com/opaque-redirect" },
        { tabId: 7 },
        opaqueDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await opaqueDeferred.promise).toMatchObject({
      ok: false,
      status: 403,
      statusText: "REDIRECT_BLOCKED",
      blocked: true,
    });

    // Deterministically trigger the 10s AbortController timeout without waiting wall-clock time
    const origSetTimeout = globalThis.setTimeout;
    globalThis.setTimeout = ((fn: (...args: unknown[]) => void, delay?: number, ...args: unknown[]) => {
      if (delay === 10_000) {
        queueMicrotask(() => fn(...args));
        return 0 as unknown as ReturnType<typeof setTimeout>;
      }
      return origSetTimeout(fn, delay, ...args);
    }) as typeof setTimeout;

    globalThis.fetch = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          return;
        }
        signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      })) as unknown as typeof globalThis.fetch;

    try {
      const timeoutDeferred = createDeferredResponse();
      expect(
        dispatchBackgroundMessage(
          { type: CLIPPER_MESSAGES.proxyFetch, url: "https://example.com/slow" },
          { tabId: 7 },
          timeoutDeferred.sendResponse,
        ),
      ).toBe(true);
      expect(await timeoutDeferred.promise).toEqual({
        ok: false,
        status: 0,
        statusText: "FETCH_TIMEOUT",
        contentType: "",
        bodyText: "",
      });
    } finally {
      globalThis.setTimeout = origSetTimeout;
    }
  });

  test("handlePageReady covers restricted URLs, highlight auto-restore, floating toolbar injection, and offline silence", async () => {
    let fetchCalls = 0;
    globalThis.fetch = (() => {
      fetchCalls += 1;
      return Promise.resolve(jsonResponse({ found: false, document: null, comments: [] }));
    }) as unknown as typeof globalThis.fetch;

    // Restricted URL & unconfigured settings exit early without fetching
    await handlePageReady(1, "chrome://extensions");
    await handlePageReady(1, "https://example.com/unconfigured");
    expect(fetchCalls).toBe(0);

    // Configured with comments + autoRestoreHighlights: true -> badge count & render highlights
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_ready",
      autoRestoreHighlights: true,
      showFloatingToolbar: true,
    });
    const comment = {
      id: "cmt_ready_1",
      workspaceId: "ws_1",
      spaceId: "spc_1",
      targetType: "document",
      targetId: "doc_ready_1",
      parentId: null,
      anchorKind: "text_quote",
      anchor: {
        quote: "Important quote",
        prefixContext: "",
        suffixContext: "",
      },
      color: "amber",
      bodyMarkdown: "",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      deletedAt: null,
    };
    globalThis.fetch = (() =>
      Promise.resolve(
        jsonResponse({
          found: true,
          document: { id: "doc_ready_1" },
          comments: [comment],
        }),
      )) as unknown as typeof globalThis.fetch;

    await handlePageReady(21, "https://example.com/with-hl");
    expect(webExt.badgeTexts).toContainEqual({ text: "1", tabId: 21 });
    expect(
      webExt.sentMessages.some(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          (m as { tabId?: number; msg?: { type?: string } }).tabId === 21 &&
          (m as { msg?: { type?: string } }).msg?.type === "INKADE_RENDER_HIGHLIGHTS",
      ),
    ).toBe(true);

    // Found clip with zero comments + showFloatingToolbar: true -> clears highlights and injects page UI
    webExt.executedScripts.length = 0;
    globalThis.fetch = (() =>
      Promise.resolve(
        jsonResponse({ found: true, document: { id: "doc_ready_2" }, comments: [] }),
      )) as unknown as typeof globalThis.fetch;

    await handlePageReady(22, "https://example.com/no-hl");
    expect(webExt.badgeTexts).toContainEqual({ text: "✓", tabId: 22 });
    expect(webExt.executedScripts).toContainEqual({
      target: { tabId: 22 },
      files: ["content-page-ui.js"],
    });

    // autoRestoreHighlights: false + showFloatingToolbar: true -> injects page UI without rendering highlights
    await saveClipperSettings({ autoRestoreHighlights: false, showFloatingToolbar: true });
    webExt.executedScripts.length = 0;
    webExt.sentMessages.length = 0;
    await handlePageReady(23, "https://example.com/toolbar-only");
    expect(webExt.executedScripts).toContainEqual({
      target: { tabId: 23 },
      files: ["content-page-ui.js"],
    });
    expect(
      webExt.sentMessages.some(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          (m as { msg?: { type?: string } }).msg?.type === "INKADE_RENDER_HIGHLIGHTS",
      ),
    ).toBe(false);

    // Offline server error is swallowed cleanly
    globalThis.fetch = (() =>
      Promise.reject(new TypeError("Network offline"))) as unknown as typeof globalThis.fetch;
    const offlineOutcome = await handlePageReady(24, "https://example.com/offline");
    expect(offlineOutcome).toBeUndefined();
  });

  test("normalizeServerUrl and INKADE_COMPLETE_PAIRING reject non-http(s) schemes without polluting storage", async () => {
    const dangerousUrls = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "file:///etc/passwd",
      "data:text/html,<script>alert(1)</script>",
      "vbscript:msgbox(1)",
      "ftp://files.example.com",
      "//evil.example.com",
    ];
    for (const bad of dangerousUrls) {
      expect(normalizeServerUrl(bad), `expected empty for ${bad}`).toBe("");
    }
    expect(normalizeServerUrl("  https://api.inkade.test/sub/// ")).toBe("https://api.inkade.test/sub");

    await savePendingPairingSession({
      nonce: "nonce_proto_guard",
      expectedOrigin: "https://app.inkade.test",
      createdAt: Date.now(),
    });

    let fetchCalls = 0;
    globalThis.fetch = (() => {
      fetchCalls += 1;
      return Promise.resolve(jsonResponse({}));
    }) as unknown as typeof globalThis.fetch;

    // Dangerous serverUrl rejected before any network call or storage mutation
    for (const badServer of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,hi"]) {
      const deferred = createDeferredResponse();
      expect(
        dispatchBackgroundMessage(
          {
            type: CLIPPER_MESSAGES.completePairing,
            nonce: "nonce_proto_guard",
            serverUrl: badServer,
            token: "tok_abc",
          },
          { tabId: 1, tabUrl: "https://app.inkade.test/clipper/pair" },
          deferred.sendResponse,
        ),
      ).toBe(true);
      expect(await deferred.promise).toEqual({
        ok: false,
        error: t("clipper.setupPromptTitle"),
      });
    }

    // Valid serverUrl paired with dangerous webAppUrl is also rejected cleanly
    const badWebDeferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.completePairing,
          nonce: "nonce_proto_guard",
          serverUrl: "https://api.inkade.test",
          webAppUrl: "javascript:alert(1)",
          token: "tok_abc",
        },
        { tabId: 1, tabUrl: "https://app.inkade.test/clipper/pair" },
        badWebDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await badWebDeferred.promise).toEqual({
      ok: false,
      error: t("clipper.setupPromptTitle"),
    });

    expect(fetchCalls).toBe(0);
    // Pending pairing session & settings remain untouched (no storage pollution)
    expect(await loadPendingPairingSession()).not.toBeNull();
    const stored = await loadClipperSettings();
    expect(stored.serverUrl).toBe(DEFAULT_CLIPPER_SETTINGS.serverUrl);
    expect(stored.webAppUrl).toBe("");
    expect(stored.token).toBe("");
  });

  test("uiDeleteHighlight preserves existing tab badge and warns when comments refresh fails", async () => {
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      webAppUrl: "https://app.inkade.test",
      token: "tok_badge_test",
    });

    const warnings: unknown[][] = [];
    const origWarn = console.warn;
    console.warn = (...args: unknown[]) => {
      warnings.push(args);
    };

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (init?.method === "DELETE" && url.includes("/comments/")) {
        return Promise.resolve(jsonResponse({ ok: true }));
      }
      if (url.includes("/comments")) {
        return Promise.resolve(new Response("Upstream error", { status: 500 }));
      }
      return Promise.resolve(new Response("Not found", { status: 404 }));
    }) as unknown as typeof globalThis.fetch;

    try {
      const deferred = createDeferredResponse();
      expect(
        dispatchBackgroundMessage(
          {
            type: CLIPPER_MESSAGES.uiDeleteHighlight,
            commentId: "cmt_keep_badge",
            documentId: "doc_keep_badge",
            tabId: 42,
          },
          { tabId: 42 },
          deferred.sendResponse,
        ),
      ).toBe(true);
      expect(await deferred.promise).toEqual({ ok: true });
      expect(webExt.badgeTexts).toEqual([]);
      expect(warnings.some((entry) => String(entry[0]).includes("keeping existing badge"))).toBe(
        true,
      );
    } finally {
      console.warn = origWarn;
    }
  });

  test("F-P2-32: 401 TOKEN_REVOKED queues with honest authRequired reply and error toast", async () => {
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_revoked",
      defaultSpaceId: asSpaceId("spc_1"),
    });

    globalThis.fetch = (() =>
      Promise.resolve(
        new Response(
          JSON.stringify({ error: { code: "TOKEN_REVOKED", message: "revoked" } }),
          { status: 401, headers: { "content-type": "application/json" } },
        ),
      )) as unknown as typeof globalThis.fetch;

    const deferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        { type: CLIPPER_MESSAGES.bgClipPage, article: SAMPLE_ARTICLE },
        { tabId: 7 },
        deferred.sendResponse,
      ),
    ).toBe(true);

    const reply = (await deferred.promise) as {
      readonly ok: boolean;
      readonly queued: boolean;
      readonly authRequired?: boolean;
      readonly message: string;
    };
    const expectedAuthMsg = t("clipper.clipQueuedAuthRequired", { title: SAMPLE_ARTICLE.title });
    const offlineMsg = t("clipper.clipQueuedOffline", { title: SAMPLE_ARTICLE.title });
    expect(reply).toMatchObject({
      ok: true,
      queued: true,
      authRequired: true,
      message: expectedAuthMsg,
    });
    expect(reply.message).not.toBe(offlineMsg);
    expect(reply.message).not.toContain("离线暂存");
    expect(reply.message).not.toContain("will retry when reconnected");

    const toasts: Array<{ readonly kind?: string | undefined; readonly text?: string | undefined }> = [];
    const { runBackgroundSyncAction } = await import("./utils.ts");
    const { InkadeApiError } = await import("@inkade/sdk");
    const tabs = (webExt.chromeMock as {
      tabs: { sendMessage: (tabId: number, msg: unknown) => Promise<unknown> };
    }).tabs;
    const origSend = tabs.sendMessage;
    tabs.sendMessage = (_tabId, msg) => {
      const m = msg as { readonly type?: string; readonly kind?: string; readonly text?: string };
      if (m.type === CLIPPER_MESSAGES.showToast) {
        toasts.push({ kind: m.kind, text: m.text });
      }
      return Promise.resolve({ ok: true });
    };
    try {
      await runBackgroundSyncAction({
        delivery: { mode: "toast", tabId: 7, errorKey: "clipper.clipFailed" },
        offlineAction: {
          kind: "clip-page",
          label: SAMPLE_ARTICLE.title,
          payload: {
            extracted: SAMPLE_ARTICLE,
            spaceId: asSpaceId("spc_1"),
            tags: [],
            mode: "client-dom",
            mirrorImages: false,
            saveHtmlSnapshot: false,
          },
        },
        run: () => Promise.reject(new InkadeApiError(401, "TOKEN_REVOKED", "revoked")),
      });
      expect(toasts).toContainEqual({ kind: "error", text: expectedAuthMsg });
    } finally {
      tabs.sendMessage = origSend;
    }
  });

  test("F-P3-19: handleCreateHighlightMessage prefers msg.url over senderTabUrl when anchor.url is empty", async () => {
    await saveClipperSettings({
      serverUrl: "https://api.inkade.test",
      token: "tok_hl",
      defaultSpaceId: asSpaceId("spc_1"),
    });

    globalThis.fetch = (() =>
      Promise.reject(new TypeError("Failed to fetch"))) as unknown as typeof globalThis.fetch;

    const deferred = createDeferredResponse();
    expect(
      dispatchBackgroundMessage(
        {
          type: CLIPPER_MESSAGES.bgSyncHighlight,
          url: "https://explicit.example/article",
          article: { ...SAMPLE_ARTICLE, url: "https://article.example/fallback" },
          anchor: {
            url: "",
            title: "Explicit URL Highlight",
            quote: "quoted text",
            prefixContext: "",
            suffixContext: "",
          },
        },
        { tabId: 9, tabUrl: "https://sender-tab.example/wrong" },
        deferred.sendResponse,
      ),
    ).toBe(true);

    expect(await deferred.promise).toMatchObject({ ok: true, queued: true });
    const queued = await loadOfflineQueueItems();
    const hlItem = queued.find((item) => item.kind === "save-highlight");
    expect(hlItem?.payload.url).toBe("https://explicit.example/article");
  });
});
