import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, type DocumentRecord } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import { jsonResponse } from "../test-helpers/fixtures.ts";
import { readResponseBytesCapped } from "./response-body-cap.ts";
import { decodeInlineDataImage, saveImageClipToInkade } from "./sync.ts";

function fakeImageClient(uploads: Array<Record<string, unknown>>): InkadeClient {
  return {
    documents: {
      create: (input: Record<string, unknown>) =>
        Promise.resolve({
          id: asDocumentId("doc_saved_image"),
          workspaceId: "ws_1",
          ...input,
        } as unknown as DocumentRecord),
    },
    attachments: {
      upload: (input: Record<string, unknown>) => {
        uploads.push(input);
        return Promise.resolve({ attachment: { id: "att_uploaded" } });
      },
    },
  } as unknown as InkadeClient;
}

describe("@inkade/clipper right-click image clipping safety rails", () => {
  test("S11-F07: a page-supplied loopback image URL is never fetched by the service worker", async () => {
    const uploads: Array<Record<string, unknown>> = [];
    const requested: string[] = [];
    const res = await saveImageClipToInkade(fakeImageClient(uploads), {
      imageUrl: "http://127.0.0.1:3456/api/v1/health",
      pageUrl: "https://example.com/post",
      spaceId: asSpaceId("spc_inbox"),
      fetchFn: ((input: RequestInfo | URL): Promise<Response> => {
        requested.push(
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        );
        return Promise.resolve(jsonResponse({ ok: true }, 200, { "content-type": "image/png" }));
      }),
    });

    expect(requested).toHaveLength(0);
    expect(uploads).toHaveLength(0);
    expect(res.uploaded).toBe(false);
    expect(res.document.contentMarkdown).toContain("http://127.0.0.1:3456/api/v1/health");
  });

  test("S11-F07: an inline data:image payload is capped before it is decoded and uploaded", async () => {
    const uploads: Array<Record<string, unknown>> = [];
    const tinyPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).toString(
      "base64",
    );
    let fetchCalls = 0;
    const res = await saveImageClipToInkade(fakeImageClient(uploads), {
      imageUrl: `data:image/png;base64,${tinyPng}`,
      pageUrl: "https://example.com/post",
      spaceId: asSpaceId("spc_inbox"),
      fetchFn: () => {
        fetchCalls += 1;
        return Promise.resolve(jsonResponse({}, 200));
      },
    });

    expect(fetchCalls).toBe(0);
    expect(uploads).toHaveLength(1);
    expect(res.uploaded).toBe(true);
  });

  test("S11-F07: the response body reader cancels a stream that exceeds the byte cap", async () => {
    let cancelled = false;
    let produced = 0;
    const chunk = new Uint8Array(4);
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        produced += chunk.byteLength;
        controller.enqueue(chunk);
      },
      cancel() {
        cancelled = true;
      },
    });

    const bytes = await readResponseBytesCapped(stream, 16);
    expect(bytes).toBeNull();
    expect(cancelled).toBe(true);
    // Streamed only far enough to prove the overflow; it never buffered the whole body.
    expect(produced).toBeLessThanOrEqual(24);
  });

  test("abort signal cancels a stalled ReadableStream promptly via the locked reader without hanging", async () => {
    let bodyCancelled = false;
    let pullStarted = false;
    const stalledStream = new ReadableStream<Uint8Array>({
      pull() {
        pullStarted = true;
        return new Promise<void>(() => {
          /* intentionally never resolves */
        });
      },
      cancel() {
        bodyCancelled = true;
      },
    });

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20);
    const startedAt = Date.now();
    try {
      const bytes = await readResponseBytesCapped(stalledStream, 1024, controller.signal);
      expect(bytes).toBeNull();
    } finally {
      clearTimeout(timer);
    }
    expect(pullStarted).toBe(true);
    expect(bodyCancelled).toBe(true);
    expect(Date.now() - startedAt).toBeLessThan(1000);
    expect(stalledStream.locked).toBe(false);
  });

  test("S11-F07: inline data images respect the cap and refuse active SVG content", () => {
    const tiny = Buffer.from([1, 2, 3, 4]).toString("base64");
    expect(decodeInlineDataImage(`data:image/png;base64,${tiny}`, 1024)).toEqual({
      bytes: new Uint8Array([1, 2, 3, 4]),
      mimeType: "image/png",
    });
    expect(decodeInlineDataImage(`data:image/png;base64,${tiny}`, 2)).toBeNull();
    expect(decodeInlineDataImage(`data:image/svg+xml;base64,${tiny}`, 1024)).toBeNull();
    expect(decodeInlineDataImage(`data:text/html;base64,${tiny}`, 1024)).toBeNull();
  });
});

describe("@inkade/clipper SSRF guard wildcard DNS rejection", () => {
  test("S11-F15: public wildcard-DNS hosts that resolve to loopback are rejected", async () => {
    const { isSafeProxyFetchTarget } = await import("./proxy-fetch-guard.ts");
    for (const host of [
      "127-0-0-1.nip.io:4237",
      "127.0.0.1.sslip.io:4237",
      "app.lvh.me:4237",
      "app.localtest.me:4237",
      "127.0.0.1.xip.io:4237",
      "printer.localdomain:631",
    ]) {
      expect(isSafeProxyFetchTarget(`http://${host}/api/v1/docs`)).toBe(false);
    }
    // Ordinary public hosts and the wildcard providers' bare apex form still pass.
    expect(isSafeProxyFetchTarget("https://cdn.example.com/fig.png")).toBe(true);
    expect(isSafeProxyFetchTarget("http://127.0.0.1:4237/x")).toBe(false);
  });
});
