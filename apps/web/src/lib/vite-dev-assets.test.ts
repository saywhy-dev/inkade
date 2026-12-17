import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createServer as createNetServer } from "node:net";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createServer, type ViteDevServer } from "vite";

function allocateLoopbackPort(): Promise<number> {
  return new Promise((resolvePort, rejectPort) => {
    const probe = createNetServer();
    probe.unref();
    probe.once("error", rejectPort);
    probe.listen(0, "127.0.0.1", () => {
      const addr = probe.address();
      if (!addr || typeof addr === "string") {
        probe.close(() => rejectPort(new Error("Failed to allocate ephemeral loopback port")));
        return;
      }
      const { port } = addr;
      probe.close((err) => (err ? rejectPort(err) : resolvePort(port)));
    });
  });
}

describe("Vite dev middleware missing asset 404 boundaries", () => {
  let server: ViteDevServer;
  let baseUrl: string;

  beforeAll(async () => {
    const webRoot = resolve(import.meta.dir, "../..");
    const port = await allocateLoopbackPort();
    server = await createServer({
      root: webRoot,
      configFile: resolve(webRoot, "vite.config.ts"),
      logLevel: "silent",
      optimizeDeps: {
        noDiscovery: true,
        include: [],
      },
      server: {
        host: "127.0.0.1",
        port,
        strictPort: true,
        watch: null,
      },
    });
    await server.listen();
    const addr = server.httpServer?.address();
    if (!addr || typeof addr === "string") {
      throw new Error("Expected Vite dev server to bind an ephemeral TCP port");
    }
    baseUrl = `http://127.0.0.1:${addr.port}`;
  }, 20_000);

  afterAll(async () => {
    await server?.close();
  }, 20_000);

  test("returns 404 instead of index.html for missing .wasm and /prewarm-manifest.json while preserving SPA fallback", async () => {
    const missingWasmRes = await fetch(`${baseUrl}/node_modules/.vite/deps/wa-sqlite.wasm`, {
      headers: { Accept: "*/*" },
    });
    expect(missingWasmRes.status).toBe(404);
    const wasmBody = await missingWasmRes.text();
    expect(wasmBody.toLowerCase()).not.toContain("<!do");

    const prewarmRes = await fetch(`${baseUrl}/prewarm-manifest.json`, {
      headers: { Accept: "*/*" },
    });
    expect(prewarmRes.status).toBe(404);
    const prewarmBody = await prewarmRes.text();
    expect(prewarmBody.toLowerCase()).not.toContain("<!do");

    const realWasmPath = fileURLToPath(
      new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite.wasm")),
    );
    const realWasmRes = await fetch(`${baseUrl}/@fs${realWasmPath}`, {
      headers: { Accept: "*/*" },
    });
    expect(realWasmRes.status).toBe(200);
    expect(realWasmRes.headers.get("content-type")).toContain("application/wasm");

    const spaRes = await fetch(`${baseUrl}/daily`, {
      headers: { Accept: "text/html" },
    });
    expect(spaRes.status).toBe(200);
    expect(spaRes.headers.get("content-type")).toContain("text/html");
    const spaBody = await spaRes.text();
    expect(spaBody.toLowerCase()).toContain("<!doctype html>");

    const asyncWasmPath = fileURLToPath(
      new URL(import.meta.resolve("@journeyapps/wa-sqlite/dist/wa-sqlite-async.wasm")),
    );
    const asyncWasmRes = await fetch(`${baseUrl}/@fs${asyncWasmPath}`, {
      headers: { Accept: "*/*" },
    });
    expect(asyncWasmRes.status).toBe(200);
    expect(asyncWasmRes.headers.get("content-type")).toContain("application/wasm");
    const asyncWasmBytes = new Uint8Array(await asyncWasmRes.arrayBuffer());
    expect(Array.from(asyncWasmBytes.subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);

    const workerRes = await fetch(`${baseUrl}/src/lib/sync-sqlite.worker.ts`, {
      headers: { Accept: "application/javascript", Connection: "close" },
    });
    expect(workerRes.status).toBe(200);
    const workerSource = await workerRes.text();
    const urlModuleMatches = [...workerSource.matchAll(/from\s+"([^"]*wa-sqlite[^"]*\.wasm\?[^"]*url[^"]*)"/g)].map(
      (m) => m[1]!,
    );
    expect(urlModuleMatches.length).toBe(2);
    for (const urlModulePath of urlModuleMatches) {
      const modRes = await fetch(`${baseUrl}${urlModulePath}`, {
        headers: { Accept: "application/javascript", Connection: "close" },
      });
      expect(modRes.status).toBe(200);
      const modBody = await modRes.text();
      const exportedPath = /export default\s+"([^"]+)"/.exec(modBody)?.[1];
      expect(exportedPath).toBeDefined();
      const wasmRes = await fetch(`${baseUrl}${exportedPath!}`, {
        headers: { Accept: "*/*", Connection: "close" },
      });
      expect(wasmRes.status).toBe(200);
      expect(wasmRes.headers.get("content-type")).toContain("application/wasm");
      const wasmBytes = new Uint8Array(await wasmRes.arrayBuffer());
      expect(Array.from(wasmBytes.subarray(0, 4))).toEqual([0x00, 0x61, 0x73, 0x6d]);
    }
    // wa-sqlite-worker auto-attaches self.onmessage on import; sync-sqlite.worker must not skip on `self.onmessage === null`.
    expect(workerSource).not.toContain("self.onmessage === null");
  });
});
