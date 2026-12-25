import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { JSDOM } from "jsdom";
import { CLIPPER_MESSAGES } from "../shared/runtime-protocol.ts";
import { createDeferredResponse } from "../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../test-helpers/mock-webext.ts";

type RuntimeMessageListener = (
  message: unknown,
  sender: { readonly tab?: { readonly id?: number; readonly url?: string } },
  sendResponse: (response?: unknown) => void,
) => boolean | Promise<unknown> | void;

const YOUTUBE_PAGE_HTML = `<!doctype html>
<html>
  <head>
    <title>Extractor Entry Proxy Test</title>
    <meta property="og:image" content="https://i.ytimg.com/vi/proxy1/maxresdefault.jpg" />
  </head>
  <body>
    <script>
      var ytInitialPlayerResponse = {
        "videoDetails": {
          "title": "Proxy Guard Video",
          "author": "Inkade Channel",
          "shortDescription": "Verifies background proxy fetch security."
        },
        "captions": {
          "playerCaptionsTracklistRenderer": {
            "captionTracks": [
              { "baseUrl": "https://www.youtube.com/api/timedtext?v=proxy1&lang=en", "languageCode": "en" }
            ]
          }
        }
      };
    </script>
  </body>
</html>`;

function extractFetchUrl(input: Parameters<typeof globalThis.fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

function isTargetYouTubeFetch(input: Parameters<typeof globalThis.fetch>[0]): boolean {
  const url = extractFetchUrl(input);
  return url.includes("youtube.com") || url.includes("youtu.be") || url.includes("timedtext");
}

describe("@inkade/clipper content/extractor-entry", () => {
  let prevWindow: PropertyDescriptor | undefined;
  let prevDocument: PropertyDescriptor | undefined;
  let prevFetch: typeof globalThis.fetch;
  let webExt: InstalledWebExtMock | null = null;
  let registeredListener: RuntimeMessageListener | null = null;
  let dom: JSDOM | null = null;
  let captureCurrentPageBundleAsync: typeof import("./extractor-entry.ts").captureCurrentPageBundleAsync;

  function mountDom(html: string, url: string): void {
    dom?.window.close();
    dom = new JSDOM(html, { url });
    Object.defineProperty(globalThis, "window", {
      value: dom.window,
      configurable: true,
      writable: true,
    });
    Object.defineProperty(globalThis, "document", {
      value: dom.window.document,
      configurable: true,
      writable: true,
    });
  }

  beforeEach(() => {
    prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
    prevFetch = globalThis.fetch;
    registeredListener = null;
  });

  afterEach(() => {
    webExt?.restore();
    webExt = null;
    dom?.window.close();
    dom = null;
    globalThis.fetch = prevFetch;
    if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
    else Reflect.deleteProperty(globalThis, "window");
    if (prevDocument) Object.defineProperty(globalThis, "document", prevDocument);
    else Reflect.deleteProperty(globalThis, "document");
  });

  test("createBackgroundProxyFetch stops on blocked: true without falling back to page globalThis.fetch", async () => {
    mountDom(YOUTUBE_PAGE_HTML, "https://www.youtube.com/watch?v=proxy1");

    let pageFetchCalls = 0;
    globalThis.fetch = ((input: Parameters<typeof globalThis.fetch>[0]) => {
      if (isTargetYouTubeFetch(input)) {
        pageFetchCalls += 1;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            events: [{ tStartMs: 0, segs: [{ utf8: "Should never be fetched from page" }] }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }) as unknown as typeof globalThis.fetch;

    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.resolve({
          ok: false,
          status: 403,
          statusText: "BLOCKED_URL",
          contentType: "",
          bodyText: "",
          blocked: true,
        }),
    });
    const runtime = webExt.chromeMock["runtime"] as {
      onMessage: { addListener: (fn: RuntimeMessageListener) => void };
    };
    runtime.onMessage.addListener = (fn) => {
      registeredListener = fn;
    };

    const mod = (await import(
      `./extractor-entry.ts?blocked-test=${Date.now()}`
    )) as typeof import("./extractor-entry.ts");
    captureCurrentPageBundleAsync = mod.captureCurrentPageBundleAsync;

    const bundle = await captureCurrentPageBundleAsync();
    expect(bundle.article.title).toBe("Proxy Guard Video");
    expect(bundle.article.markdown).not.toContain("Should never be fetched from page");
    expect(
      webExt.sentMessages.some(
        (m) =>
          typeof m === "object" &&
          m !== null &&
          (m as { type?: string }).type === CLIPPER_MESSAGES.proxyFetch,
      ),
    ).toBe(true);
    expect(pageFetchCalls).toBe(0);
    expect(registeredListener).not.toBeNull();
  });

  test("createBackgroundProxyFetch uses proxy 200 payload directly and fails closed with 0 page fetches on sendMessage rejection or malformed response", async () => {
    mountDom(YOUTUBE_PAGE_HTML, "https://www.youtube.com/watch?v=proxy1");

    let pageFetchCalls = 0;
    globalThis.fetch = ((input: Parameters<typeof globalThis.fetch>[0]) => {
      if (isTargetYouTubeFetch(input)) {
        pageFetchCalls += 1;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            events: [{ tStartMs: 65000, segs: [{ utf8: "Fallback page transcript" }] }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }) as unknown as typeof globalThis.fetch;

    let mode: "ok" | "reject" | "malformed" = "ok";
    webExt = installWebExtMock({
      runtimeSendMessage: () => {
        if (mode === "reject") {
          return Promise.reject(new Error("Service worker disconnected"));
        }
        if (mode === "malformed") {
          return Promise.resolve({ ok: false });
        }
        return Promise.resolve({
          ok: true,
          status: 200,
          statusText: "OK",
          contentType: "application/json",
          bodyText: JSON.stringify({
            events: [{ tStartMs: 5000, segs: [{ utf8: "Proxied caption line" }] }],
          }),
        });
      },
    });

    const mod = await import("./extractor-entry.ts");
    const proxiedBundle = await mod.captureCurrentPageBundleAsync();
    expect(proxiedBundle.article.markdown).toContain("Proxied caption line");
    expect(pageFetchCalls).toBe(0);

    mode = "reject";
    const rejectedBundle = await mod.captureCurrentPageBundleAsync();
    expect(rejectedBundle.article.markdown).not.toContain("Fallback page transcript");
    expect(pageFetchCalls).toBe(0);

    mode = "malformed";
    const malformedBundle = await mod.captureCurrentPageBundleAsync();
    expect(malformedBundle.article.markdown).not.toContain("Fallback page transcript");
    expect(pageFetchCalls).toBe(0);
  });

  test("createBackgroundProxyFetch fails closed with 0 page fetches when runtime.sendMessage is unavailable", async () => {
    mountDom(YOUTUBE_PAGE_HTML, "https://www.youtube.com/watch?v=proxy1");

    let pageFetchCalls = 0;
    globalThis.fetch = ((input: Parameters<typeof globalThis.fetch>[0]) => {
      if (isTargetYouTubeFetch(input)) {
        pageFetchCalls += 1;
      }
      return Promise.resolve(
        new Response(
          JSON.stringify({
            events: [{ tStartMs: 65000, segs: [{ utf8: "No-bridge page transcript" }] }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        ),
      );
    }) as unknown as typeof globalThis.fetch;

    webExt = installWebExtMock();
    const runtime = webExt.chromeMock["runtime"] as {
      sendMessage?: unknown;
    };
    delete runtime.sendMessage;

    const mod = (await import(
      `./extractor-entry.ts?no-send-message=${Date.now()}`
    )) as typeof import("./extractor-entry.ts");
    const bundle = await mod.captureCurrentPageBundleAsync();
    expect(bundle.article.title).toBe("Proxy Guard Video");
    expect(bundle.article.markdown).not.toContain("No-bridge page transcript");
    expect(pageFetchCalls).toBe(0);
  });

  test("INKADE_EXTRACT_BUNDLE message listener degrades cleanly to null on extraction error and handles selection extraction", async () => {
    mountDom(
      `<!doctype html><html><head><title>Listener Doc</title></head><body><article><h1>Listener Doc</h1><p>Body paragraph.</p></article></body></html>`,
      "https://example.com/listener",
    );

    webExt = installWebExtMock();
    const runtime = webExt.chromeMock["runtime"] as {
      onMessage: { addListener: (fn: RuntimeMessageListener) => void };
    };
    runtime.onMessage.addListener = (fn) => {
      registeredListener = fn;
    };

    await import(`./extractor-entry.ts?listener-test=${Date.now()}`);
    expect(registeredListener).not.toBeNull();

    // Unrelated message returns false
    expect(registeredListener!({ type: "UNRELATED" }, {}, () => {})).toBe(false);

    // Selection extraction responds synchronously with anchor/markdown
    const selDeferred = createDeferredResponse();
    expect(
      registeredListener!(
        { type: CLIPPER_MESSAGES.extractSelection },
        {},
        selDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await selDeferred.promise).toEqual({ anchor: null, markdown: "" });

    // Force an extraction error during INKADE_EXTRACT_BUNDLE and verify null degradation
    Object.defineProperty(globalThis, "document", {
      value: {
        get documentElement() {
          throw new Error("Simulated DOM failure");
        },
        cloneNode() {
          throw new Error("Simulated DOM failure");
        },
      },
      configurable: true,
      writable: true,
    });

    const errDeferred = createDeferredResponse();
    expect(
      registeredListener!(
        { type: CLIPPER_MESSAGES.extractBundle },
        {},
        errDeferred.sendResponse,
      ),
    ).toBe(true);
    expect(await errDeferred.promise).toBeNull();
  });
});
