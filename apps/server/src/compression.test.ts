import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brotliCompressSync, brotliDecompressSync, gunzipSync, gzipSync } from "node:zlib";
import { createInkadeApp, type InkadeAppInstance } from "./app.ts";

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
});
