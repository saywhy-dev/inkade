import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync, inflateSync } from "node:zlib";
import { Hono } from "hono";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";
import { createBunCompressMiddleware } from "./lib/compress-middleware.ts";

describe("HTTP response compression middleware", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      await fn?.();
    }
  });

  function setupAppWithStaticAssets(): { readonly instance: InkadeAppInstance; readonly webDir: string } {
    const dir = mkdtempSync(join(tmpdir(), "inkade-compress-test-"));
    const webDir = join(dir, "web-dist");
    const assetsDir = join(webDir, "assets");
    mkdirSync(assetsDir, { recursive: true });
    writeFileSync(
      join(webDir, "index.html"),
      `<!doctype html><html><head><title>Inkade</title></head><body><div id="root"></div></body></html>`,
    );
    writeFileSync(
      join(assetsDir, "bundle-test.js"),
      `export const payload = ${JSON.stringify("inkade-compressible-chunk-".repeat(200))};\n`,
    );
    writeFileSync(join(webDir, "tiny.json"), `{"ok":true}`);
    const pngPayload = new Uint8Array(2056);
    pngPayload.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    writeFileSync(join(assetsDir, "icon.png"), pngPayload);

    const instance = createInkadeApp({
      dbPath: join(dir, "test.db"),
      dataDir: dir,
      localAutoAuth: true,
      webDistDir: webDir,
      enableBriefingScheduler: false,
      enableCalendarRefreshScheduler: false,
    });
    cleanups.push(async () => {
      await instance.shutdown();
      rmSync(dir, { recursive: true, force: true });
    });
    return { instance, webDir };
  }

  test("gzips compressible static assets and JSON API responses while preserving Vary and skipping small/binary/SSE responses", async () => {
    const { instance } = setupAppWithStaticAssets();
    await instance.ready;

    // 1. Large JS asset with Accept-Encoding: gzip -> compressed
    const jsRes = await instance.fetch(
      new Request("http://127.0.0.1:3456/assets/bundle-test.js", {
        headers: { "accept-encoding": "gzip, deflate" },
      }),
    );
    expect(jsRes.status).toBe(200);
    expect(jsRes.headers.get("content-encoding")).toBe("gzip");
    expect(jsRes.headers.get("vary")?.toLowerCase()).toContain("accept-encoding");
    const jsBytes = new Uint8Array(await jsRes.arrayBuffer());
    const jsDecoded = gunzipSync(jsBytes).toString("utf8");
    expect(jsDecoded).toContain("inkade-compressible-chunk-");
    expect(jsBytes.byteLength).toBeLessThan(jsDecoded.length / 4);

    // 2. Without Accept-Encoding -> uncompressed
    const rawJsRes = await instance.fetch(new Request("http://127.0.0.1:3456/assets/bundle-test.js"));
    expect(rawJsRes.status).toBe(200);
    expect(rawJsRes.headers.get("content-encoding")).toBeNull();
    expect(await rawJsRes.text()).toBe(jsDecoded);

    // 3. Static asset under 1024B threshold -> uncompressed
    const tinyRes = await instance.fetch(
      new Request("http://127.0.0.1:3456/tiny.json", {
        headers: { "accept-encoding": "gzip" },
      }),
    );
    expect(tinyRes.status).toBe(200);
    expect(tinyRes.headers.get("content-encoding")).toBeNull();
    expect(await tinyRes.text()).toBe(`{"ok":true}`);

    // 4. Non-compressible binary PNG -> uncompressed
    const pngRes = await instance.fetch(
      new Request("http://127.0.0.1:3456/assets/icon.png", {
        headers: { "accept-encoding": "gzip" },
      }),
    );
    expect(pngRes.status).toBe(200);
    expect(pngRes.headers.get("content-encoding")).toBeNull();

    // 5. JSON API response with Accept-Encoding: gzip -> compressed
    const apiRes = await instance.fetch(
      new Request("http://127.0.0.1:3456/api/v1/spaces", {
        headers: { "accept-encoding": "gzip" },
      }),
    );
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get("content-encoding")).toBe("gzip");
    const apiDecoded = JSON.parse(gunzipSync(new Uint8Array(await apiRes.arrayBuffer())).toString("utf8")) as {
      readonly spaces?: unknown[];
    };
    expect(Array.isArray(apiDecoded.spaces)).toBe(true);

    // 6. SSE text/event-stream must NEVER be compressed
    const controller = new AbortController();
    const sseRes = await instance.fetch(
      new Request("http://127.0.0.1:3456/api/v1/events", {
        headers: { "accept-encoding": "gzip" },
        signal: controller.signal,
      }),
    );
    expect(sseRes.status).toBe(200);
    expect(sseRes.headers.get("content-type")).toContain("text/event-stream");
    expect(sseRes.headers.get("content-encoding")).toBeNull();
    controller.abort();
    await sseRes.body?.cancel().catch(() => undefined);
  });

  test("serves precompressed .br/.gz siblings without Hono double-compression and enforces encoding-distinct ETag 304", async () => {
    const { instance, webDir } = setupAppWithStaticAssets();
    await instance.ready;

    const jsSource = `export const pre = ${JSON.stringify("precompressed-static-asset-".repeat(60))};\n`;
    const assetPath = join(webDir, "assets", "precompressed.js");
    writeFileSync(assetPath, jsSource);
    writeFileSync(`${assetPath}.br`, brotliCompressSync(Buffer.from(jsSource, "utf8")));
    writeFileSync(`${assetPath}.gz`, gzipSync(Buffer.from(jsSource, "utf8")));

    const brRes = await instance.fetch(
      new Request("http://127.0.0.1:3456/assets/precompressed.js", {
        headers: { "accept-encoding": "gzip, br" },
      }),
    );
    expect(brRes.status).toBe(200);
    expect(brRes.headers.get("content-encoding")).toBe("br");
    expect(brRes.headers.get("vary")).toContain("Accept-Encoding");
    const brEtag = brRes.headers.get("etag")!;
    expect(brEtag).toContain("-br");
    expect(brotliDecompressSync(new Uint8Array(await brRes.arrayBuffer())).toString("utf8")).toBe(jsSource);

    const gzRes = await instance.fetch(
      new Request("http://127.0.0.1:3456/assets/precompressed.js", {
        headers: { "accept-encoding": "gzip" },
      }),
    );
    expect(gzRes.status).toBe(200);
    expect(gzRes.headers.get("content-encoding")).toBe("gzip");
    const gzEtag = gzRes.headers.get("etag")!;
    expect(gzEtag).toContain("-gz");
    expect(gzEtag).not.toBe(brEtag);
    expect(gunzipSync(new Uint8Array(await gzRes.arrayBuffer())).toString("utf8")).toBe(jsSource);

    const cached304 = await instance.fetch(
      new Request("http://127.0.0.1:3456/assets/precompressed.js", {
        headers: { "accept-encoding": "br", "if-none-match": brEtag },
      }),
    );
    expect(cached304.status).toBe(304);
  });

  test("handles q=0 rejection, deflate, 4.2 MiB JSON round-trip, no-transform, HEAD, binary types, and SSE", async () => {
    const app = new Hono();
    app.use("*", createBunCompressMiddleware());

    const largeJsonPayload = JSON.stringify({
      items: Array.from({ length: 32_000 }, (_, i) => ({
        id: `doc_${i}`,
        title: `Inkade compression roundtrip entry number ${i} with repeated searchable text payload`,
        tags: ["alpha", "beta", "gamma"],
      })),
    });
    expect(Buffer.byteLength(largeJsonPayload, "utf8")).toBeGreaterThan(4.2 * 1024 * 1024);

    app.get("/large.json", (c) => {
      c.header("ETag", '"large-v1"');
      return c.body(largeJsonPayload, 200, { "content-type": "application/json; charset=utf-8" });
    });
    app.get("/medium.txt", (c) =>
      c.body("compressible-text-".repeat(120), 200, { "content-type": "text/plain; charset=utf-8" }),
    );
    app.get("/no-transform.txt", (c) =>
      c.body("no-transform-text-".repeat(120), 200, {
        "content-type": "text/plain; charset=utf-8",
        "cache-control": "public, max-age=60, no-transform",
      }),
    );
    app.get("/svg", (c) =>
      c.body(`<svg xmlns="http://www.w3.org/2000/svg">${"<path d='M0 0'/>".repeat(120)}</svg>`, 200, {
        "content-type": "image/svg+xml",
      }),
    );
    app.get("/problem", (c) =>
      c.body(JSON.stringify({ detail: "problem-json-".repeat(120) }), 200, {
        "content-type": "application/problem+json",
      }),
    );
    app.get("/binary.wasm", (c) =>
      c.body(new Uint8Array(2048).fill(0x41), 200, { "content-type": "application/wasm" }),
    );
    app.get("/doc.pdf", (c) =>
      c.body(new Uint8Array(2048).fill(0x25), 200, { "content-type": "application/pdf" }),
    );
    app.get("/sse", (c) =>
      c.body(`data: ${"event-".repeat(300)}\n\n`, 200, {
        "content-type": "text/event-stream; charset=utf-8",
      }),
    );
    app.get("/empty", (c) => c.body(null, 204));
    app.get("/small-dynamic", (c) =>
      c.body("tiny", 200, { "content-type": "text/plain; charset=utf-8" }),
    );

    // q=0 rejects gzip and falls back to deflate when permitted
    const qZeroAll = await app.request("http://127.0.0.1/medium.txt", {
      headers: { "accept-encoding": "gzip;q=0, deflate;q=0" },
    });
    expect(qZeroAll.status).toBe(200);
    expect(qZeroAll.headers.get("content-encoding")).toBeNull();
    expect(qZeroAll.headers.get("vary")?.toLowerCase()).toContain("accept-encoding");
    expect(await qZeroAll.text()).toBe("compressible-text-".repeat(120));

    const deflateFallback = await app.request("http://127.0.0.1/medium.txt", {
      headers: { "accept-encoding": "gzip;q=0, deflate;q=0.5" },
    });
    expect(deflateFallback.status).toBe(200);
    expect(deflateFallback.headers.get("content-encoding")).toBe("deflate");
    expect(inflateSync(new Uint8Array(await deflateFallback.arrayBuffer())).toString("utf8")).toBe(
      "compressible-text-".repeat(120),
    );

    // Explicit higher q for deflate beats lower q for gzip
    const deflateHigherQ = await app.request("http://127.0.0.1/medium.txt", {
      headers: { "accept-encoding": "gzip;q=0.2, deflate;q=0.9" },
    });
    expect(deflateHigherQ.headers.get("content-encoding")).toBe("deflate");

    // 4.2 MiB JSON round-trip via Bun.gzipSync + strong ETag weakened
    const bigRes = await app.request("http://127.0.0.1/large.json", {
      headers: { "accept-encoding": "gzip, deflate" },
    });
    expect(bigRes.status).toBe(200);
    expect(bigRes.headers.get("content-encoding")).toBe("gzip");
    expect(bigRes.headers.get("etag")).toBe('W/"large-v1"');
    expect(bigRes.headers.get("vary")?.toLowerCase()).toContain("accept-encoding");
    const bigCompressed = new Uint8Array(await bigRes.arrayBuffer());
    expect(Number(bigRes.headers.get("content-length"))).toBe(bigCompressed.byteLength);
    expect(gunzipSync(bigCompressed).toString("utf8")).toBe(largeJsonPayload);

    // no-transform skips compression
    const noTransform = await app.request("http://127.0.0.1/no-transform.txt", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(noTransform.headers.get("content-encoding")).toBeNull();
    expect(await noTransform.text()).toBe("no-transform-text-".repeat(120));

    // HEAD skips compression
    const headRes = await app.request("http://127.0.0.1/large.json", {
      method: "HEAD",
      headers: { "accept-encoding": "gzip" },
    });
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get("content-encoding")).toBeNull();

    // SVG and *+json are compressible; wasm, pdf, SSE, and 204 are skipped
    const svgRes = await app.request("http://127.0.0.1/svg", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(svgRes.headers.get("content-encoding")).toBe("gzip");

    const problemRes = await app.request("http://127.0.0.1/problem", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(problemRes.headers.get("content-encoding")).toBe("gzip");

    const wasmRes = await app.request("http://127.0.0.1/binary.wasm", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(wasmRes.headers.get("content-encoding")).toBeNull();

    const pdfRes = await app.request("http://127.0.0.1/doc.pdf", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(pdfRes.headers.get("content-encoding")).toBeNull();

    const sseRes = await app.request("http://127.0.0.1/sse", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(sseRes.headers.get("content-encoding")).toBeNull();

    const emptyRes = await app.request("http://127.0.0.1/empty", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(emptyRes.status).toBe(204);
    expect(emptyRes.headers.get("content-encoding")).toBeNull();

    const smallDynRes = await app.request("http://127.0.0.1/small-dynamic", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(smallDynRes.headers.get("content-encoding")).toBeNull();
    expect(await smallDynRes.text()).toBe("tiny");
  });

  test("skips buffering and compression for Content-Disposition: attachment streams and responses exceeding maxBytes", async () => {
    const app = new Hono();
    app.use("*", createBunCompressMiddleware({ maxBytes: 4096 }));

    const attachmentBody = "attachment-line-payload-".repeat(200);
    let attachmentPullCount = 0;
    app.get("/attachment.txt", () => {
      const encoded = new TextEncoder().encode(attachmentBody);
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            attachmentPullCount += 1;
            controller.enqueue(encoded);
            controller.close();
          },
        },
        new CountQueuingStrategy({ highWaterMark: 0 }),
      );
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-disposition": 'attachment; filename="export.txt"',
          "content-length": String(encoded.byteLength),
        },
      });
    });

    const oversizeBody = "oversize-stream-chunk-".repeat(400);
    let oversizePullCount = 0;
    app.get("/oversize-declared.txt", () => {
      const encoded = new TextEncoder().encode(oversizeBody);
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            oversizePullCount += 1;
            controller.enqueue(encoded);
            controller.close();
          },
        },
        new CountQueuingStrategy({ highWaterMark: 0 }),
      );
      return new Response(stream, {
        status: 200,
        headers: {
          "content-type": "text/plain; charset=utf-8",
          "content-length": String(encoded.byteLength),
        },
      });
    });

    app.get("/oversize-undeclared.txt", () => {
      const encoded = new TextEncoder().encode(oversizeBody);
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(encoded);
            controller.close();
          },
        }),
        {
          status: 200,
          headers: { "content-type": "text/plain; charset=utf-8" },
        },
      );
    });

    const attRes = await app.request("http://127.0.0.1/attachment.txt", {
      headers: { "accept-encoding": "gzip, deflate" },
    });
    expect(attRes.status).toBe(200);
    expect(attRes.headers.get("content-encoding")).toBeNull();
    expect(attRes.headers.get("content-disposition")).toContain("attachment");
    expect(attachmentPullCount).toBe(0);
    expect(await attRes.text()).toBe(attachmentBody);
    expect(attachmentPullCount).toBe(1);

    const declaredOverRes = await app.request("http://127.0.0.1/oversize-declared.txt", {
      headers: { "accept-encoding": "gzip, deflate" },
    });
    expect(declaredOverRes.status).toBe(200);
    expect(declaredOverRes.headers.get("content-encoding")).toBeNull();
    expect(oversizePullCount).toBe(0);
    expect(await declaredOverRes.text()).toBe(oversizeBody);
    expect(oversizePullCount).toBe(1);

    const undeclaredOverRes = await app.request("http://127.0.0.1/oversize-undeclared.txt", {
      headers: { "accept-encoding": "gzip, deflate" },
    });
    expect(undeclaredOverRes.status).toBe(200);
    expect(undeclaredOverRes.headers.get("content-encoding")).toBeNull();
    expect(await undeclaredOverRes.text()).toBe(oversizeBody);
  });

  test("stops buffering undeclared streams past maxBytes and propagates downstream cancel()", async () => {
    const app = new Hono();
    app.use("*", createBunCompressMiddleware({ maxBytes: 1024, threshold: 64 }));

    const chunkCount = 10;
    const chunkSize = 512;
    const chunks = Array.from({ length: chunkCount }, (_, i) =>
      new Uint8Array(chunkSize).fill(0x41 + i),
    );
    const expected = new TextDecoder().decode(
      chunks.reduce((acc, chunk, i) => {
        acc.set(chunk, i * chunkSize);
        return acc;
      }, new Uint8Array(chunkCount * chunkSize)),
    );

    let pulledFull = 0;
    app.get("/multi-chunk", () => {
      let idx = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (idx >= chunkCount) {
              controller.close();
              return;
            }
            const nextChunk = chunks[idx++];
            if (nextChunk === undefined) {
              controller.close();
              return;
            }
            pulledFull += 1;
            controller.enqueue(nextChunk);
          },
        },
        new CountQueuingStrategy({ highWaterMark: 0 }),
      );
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    });

    let cancelReason: unknown;
    let cancelled = false;
    app.get("/cancel-prop", () => {
      let idx = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            const nextChunk = chunks[idx++ % chunkCount];
            if (nextChunk !== undefined) {
              controller.enqueue(nextChunk);
            }
          },
          cancel(reason) {
            cancelled = true;
            cancelReason = reason;
          },
        },
        new CountQueuingStrategy({ highWaterMark: 0 }),
      );
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    });

    let abortedUpstreamCancelled = false;
    const abortController = new AbortController();
    app.get("/abort-mid-buffer", () => {
      let idx = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          async pull(controller) {
            idx += 1;
            if (idx === 1) {
              controller.enqueue(new Uint8Array(256).fill(0x41));
              return;
            }
            await new Promise<void>(() => undefined);
          },
          cancel() {
            abortedUpstreamCancelled = true;
          },
        },
        new CountQueuingStrategy({ highWaterMark: 0 }),
      );
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    });

    const fullRes = await app.request("http://127.0.0.1/multi-chunk", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(fullRes.status).toBe(200);
    expect(fullRes.headers.get("content-encoding")).toBeNull();
    expect(fullRes.headers.get("content-length")).toBeNull();
    expect(fullRes.headers.get("vary")?.toLowerCase()).toContain("accept-encoding");
    // Stopped buffering on chunk 3 (1536 > 1024) instead of draining all 10 chunks.
    expect(pulledFull).toBe(3);
    expect(await fullRes.text()).toBe(expected);
    expect(pulledFull).toBe(chunkCount);

    const cancelRes = await app.request("http://127.0.0.1/cancel-prop", {
      headers: { "accept-encoding": "gzip" },
    });
    expect(cancelRes.status).toBe(200);
    expect(cancelRes.headers.get("content-encoding")).toBeNull();
    await cancelRes.body?.cancel("downstream-aborted");
    expect(cancelled).toBe(true);
    expect(cancelReason).toBe("downstream-aborted");

    setTimeout(() => abortController.abort("client-gone"), 20);
    const abortedRes = await app.request("http://127.0.0.1/abort-mid-buffer", {
      headers: { "accept-encoding": "gzip" },
      signal: abortController.signal,
    });
    expect(abortedRes.status).toBe(499);
    expect(abortedRes.body?.locked).not.toBe(true);
    await abortedRes.body?.cancel();
    expect(abortedUpstreamCancelled).toBe(true);
  });

  test("handles interleaved empty 0-byte chunks in overflow passthrough stream without hanging", async () => {
    const app = new Hono();
    app.use("*", createBunCompressMiddleware({ maxBytes: 1024, threshold: 64 }));

    const sequence = [
      new Uint8Array(600).fill(0x41),
      new Uint8Array(0),
      new Uint8Array(600).fill(0x42),
      new Uint8Array(0),
      new Uint8Array(0),
      new Uint8Array(300).fill(0x43),
      new Uint8Array(0),
      new Uint8Array(200).fill(0x44),
    ];
    const expected = new TextDecoder().decode(
      sequence.reduce((acc, c) => {
        const next = new Uint8Array(acc.byteLength + c.byteLength);
        next.set(acc, 0);
        next.set(c, acc.byteLength);
        return next;
      }, new Uint8Array(0)),
    );

    app.get("/empty-chunks", () => {
      let idx = 0;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            if (idx >= sequence.length) {
              controller.close();
              return;
            }
            const chunk = sequence[idx++];
            if (chunk !== undefined) controller.enqueue(chunk);
          },
        },
        new CountQueuingStrategy({ highWaterMark: 0 }),
      );
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/plain; charset=utf-8" },
      });
    });

    const outcome = await Promise.race([
      (async () => {
        const res = await app.request("http://127.0.0.1/empty-chunks", {
          headers: { "accept-encoding": "gzip" },
        });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-encoding")).toBeNull();
        return await res.text();
      })(),
      new Promise<never>((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error("Overflow stream hung on 0-byte chunk")), 1500);
        timer.unref?.();
      }),
    ]);
    expect(outcome).toBe(expected);
  });
});
