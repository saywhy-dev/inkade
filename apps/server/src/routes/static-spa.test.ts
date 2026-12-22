import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Hono } from "hono";
import { createServerLogger } from "../logger.ts";
import type { InkadeAppEnv } from "../types.ts";
import { registerStaticSpaRoutes } from "./static-spa.ts";

const IMMUTABLE_ASSET_CACHE = "public, max-age=31536000, immutable";
const MUTABLE_SHELL_CACHE = "no-cache";
const REVALIDATED_STATIC_CACHE = "public, max-age=3600";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const INDEX_HTML =
  '<!doctype html><html><head><title>Inkade</title></head><body><div id="root"></div></body></html>';

function createWebDist(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-static-spa-"));
  tempDirs.push(dir);
  const assetsDir = join(dir, "assets");
  mkdirSync(assetsDir, { recursive: true });
  writeFileSync(join(dir, "index.html"), INDEX_HTML);
  writeFileSync(join(assetsDir, "entry.js"), 'export const v = "edge-cacheable";\n');
  writeFileSync(join(assetsDir, "entry.css"), ".root{display:grid}\n");
  writeFileSync(join(dir, "sw.js"), "self.addEventListener('install', () => {});\n");
  writeFileSync(join(dir, "registerSW.js"), "navigator.serviceWorker?.register('./sw.js');\n");
  writeFileSync(join(dir, "manifest.webmanifest"), JSON.stringify({ name: "Inkade" }));
  writeFileSync(join(dir, "prewarm-manifest.json"), JSON.stringify({ urls: ["./assets/entry.js"] }));
  writeFileSync(join(dir, "favicon.ico"), Buffer.from([0, 0, 1, 0]));
  return dir;
}

function createSpaApp(webDistDir: string, trustedProxy: boolean): Hono<InkadeAppEnv> {
  const app = new Hono<InkadeAppEnv>();
  registerStaticSpaRoutes(app, {
    webDistDir,
    configuredBasePath: "/",
    trustProxy: trustedProxy,
    logger: createServerLogger({ level: "silent" }),
  });
  return app;
}

describe("registerStaticSpaRoutes cache headers", () => {
  test("fingerprinted /assets/* stay edge-immutable while the HTML shell revalidates", async () => {
    const app = createSpaApp(createWebDist(), true);

    const asset = await app.request("http://127.0.0.1/assets/entry.js");
    expect(asset.status).toBe(200);
    expect(asset.headers.get("cache-control")).toBe(IMMUTABLE_ASSET_CACHE);
    expect(asset.headers.get("content-type")).toContain("application/javascript");
    expect(await asset.text()).toContain("edge-cacheable");

    const stylesheet = await app.request("http://127.0.0.1/assets/entry.css");
    expect(stylesheet.status).toBe(200);
    expect(stylesheet.headers.get("cache-control")).toBe(IMMUTABLE_ASSET_CACHE);

    const shell = await app.request("http://127.0.0.1/");
    expect(shell.status).toBe(200);
    expect(shell.headers.get("cache-control")).toBe(MUTABLE_SHELL_CACHE);
    expect(await shell.text()).toContain('<base href="/" />');
  });

  test("index.html, Workbox shell files, and prewarm manifest stay no-cache", async () => {
    const app = createSpaApp(createWebDist(), true);

    for (const path of [
      "/index.html",
      "/sw.js",
      "/registerSW.js",
      "/manifest.webmanifest",
      "/prewarm-manifest.json",
    ]) {
      const res = await app.request(`http://127.0.0.1${path}`);
      expect(res.status).toBe(200);
      expect({ path, cacheControl: res.headers.get("cache-control") }).toEqual({
        path,
        cacheControl: MUTABLE_SHELL_CACHE,
      });
    }

    // A deep link is answered by the same rewritten HTML shell and must never be cached either.
    const deepLink = await app.request("http://127.0.0.1/docs/doc_123");
    expect(deepLink.status).toBe(200);
    expect(deepLink.headers.get("cache-control")).toBe(MUTABLE_SHELL_CACHE);

    // Unfingerprinted root-level files are safe to cache, but only for an hour.
    const favicon = await app.request("http://127.0.0.1/favicon.ico");
    expect(favicon.status).toBe(200);
    expect(favicon.headers.get("cache-control")).toBe(REVALIDATED_STATIC_CACHE);
  });

  test("dynamic <base href> injection via X-Forwarded-Prefix never changes shell cacheability", async () => {
    const app = createSpaApp(createWebDist(), true);

    const prefixed = await app.request("http://127.0.0.1/notes/docs/doc_123", {
      headers: { "x-forwarded-prefix": "/notes" },
    });
    expect(prefixed.status).toBe(200);
    expect(prefixed.headers.get("cache-control")).toBe(MUTABLE_SHELL_CACHE);
    expect(prefixed.headers.get("vary")).toContain("X-Forwarded-Prefix");
    const prefixedHtml = await prefixed.text();
    expect(prefixedHtml).toContain('<base href="/notes/" />');
    expect(prefixedHtml).toContain('<meta name="inkade-base-path" content="/notes" />');

    const prefixedSw = await app.request("http://127.0.0.1/notes/sw.js", {
      headers: { "x-forwarded-prefix": "/notes" },
    });
    expect(prefixedSw.status).toBe(200);
    expect(prefixedSw.headers.get("cache-control")).toBe(MUTABLE_SHELL_CACHE);

    const prefixedAsset = await app.request("http://127.0.0.1/notes/assets/entry.js", {
      headers: { "x-forwarded-prefix": "/notes" },
    });
    expect(prefixedAsset.status).toBe(200);
    expect(prefixedAsset.headers.get("cache-control")).toBe(IMMUTABLE_ASSET_CACHE);

    // Untrusted forwarded prefixes are ignored, and an old ETag must not survive a prefix change.
    const untrusted = createSpaApp(createWebDist(), false);
    const spoofed = await untrusted.request("http://127.0.0.1/", {
      headers: { "x-forwarded-prefix": "/evil" },
    });
    expect(spoofed.headers.get("cache-control")).toBe(MUTABLE_SHELL_CACHE);
    const spoofedHtml = await spoofed.text();
    expect(spoofedHtml).toContain('<base href="/" />');
    expect(spoofedHtml).not.toContain("/evil");
  });

  test("same-origin serving never rewrites assets to a cross-origin base URL", async () => {
    const previous = process.env.INKADE_ASSET_BASE_URL;
    process.env.INKADE_ASSET_BASE_URL = "https://cdn.example.com";
    try {
      const app = createSpaApp(createWebDist(), true);
      const shell = await app.request("http://127.0.0.1/");
      const html = await shell.text();
      expect(html).toContain('<base href="/" />');
      expect(html).not.toContain("cdn.example.com");
      expect(html).not.toContain("INKADE_ASSET_BASE_URL");

      const asset = await app.request("http://127.0.0.1/assets/entry.js");
      expect(asset.status).toBe(200);
      expect(asset.headers.get("cache-control")).toBe(IMMUTABLE_ASSET_CACHE);
    } finally {
      if (previous === undefined) {
        delete process.env.INKADE_ASSET_BASE_URL;
      } else {
        process.env.INKADE_ASSET_BASE_URL = previous;
      }
    }
  });

  test("API, MCP, SSE, and /internal routes are never answered by the SPA fallback", async () => {
    const app = createSpaApp(createWebDist(), true);

    for (const path of [
      "/api/v1/health",
      "/mcp",
      "/events",
      "/internal/worker/jobs",
      "/assets/missing-chunk.js",
    ]) {
      const res = await app.request(`http://127.0.0.1${path}`);
      expect({ path, status: res.status }).toEqual({ path, status: 404 });
    }
  });
});
