import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  cleanupAllTestServers,
  createTestApp,
  registerAutoCleanup,
} from "./test/harness.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

const SERVER_DIR = resolve(import.meta.dir, "..");
const MCP_HANDLER_PATH = resolve(import.meta.dir, "mcp/http-handler.ts");
const APP_ROUTES_PATH = resolve(import.meta.dir, "app-routes.ts");

describe("lazy /mcp handler initialization", () => {
  test("does not import or initialize ./mcp/http-handler.ts until first request and deduplicates concurrent first requests", async () => {
    const script = `
      import { Hono } from "hono";
      import { mock } from "bun:test";
      let moduleEvaluated = 0;
      let factoryCalls = 0;
      const seenPrincipals = [];

      mock.module(${JSON.stringify(MCP_HANDLER_PATH)}, () => {
        moduleEvaluated += 1;
        return {
          createInkadeMcpHttpHandler: () => {
            factoryCalls += 1;
            return (c) => {
              const principal = c.get("principal");
              seenPrincipals.push(principal?.kind ?? "none");
              return c.json({ ok: true, path: c.req.path, factoryCalls });
            };
          },
        };
      });

      const { registerAppRoutes } = await import(${JSON.stringify(APP_ROUTES_PATH)});
      const app = new Hono();
      registerAppRoutes(app, {
        kernel: {},
        auth: { handler: () => new Response("auth") },
        embedTickets: {},
        sseHub: {},
        services: { bootstrap: { runSerializedRegistration: (fn) => fn() } },
        principalDeps: {},
        principalMiddleware: async (c, next) => {
          if (c.req.header("x-reject") === "1") {
            return c.json({ error: "unauthorized" }, 401);
          }
          c.set("principal", { kind: "user", workspaceId: "ws_test" });
          await next();
        },
        logger: { info() {}, warn() {}, error() {}, debug() {} },
        runtimeConfig: {},
        blobStore: {},
        workerRuntime: { mode: "embedded", secret: undefined },
        shutdownSignal: new AbortController().signal,
        configuredBasePath: "/sub",
        allowSignup: false,
        trustProxy: false,
        trustedProxyHops: 0,
        webDistDir: undefined,
        now: () => Date.now(),
      });

      const beforeFirstRequest = { moduleEvaluated, factoryCalls };
      const unauthorized = await app.fetch(new Request("http://localhost/mcp", { headers: { "x-reject": "1" } }));
      const afterUnauthorized = { status: unauthorized.status, moduleEvaluated, factoryCalls };

      const [r1, r2, r3] = await Promise.all([
        app.fetch(new Request("http://localhost/mcp", { method: "POST" })),
        app.fetch(new Request("http://localhost/sub/mcp", { method: "POST" })),
        app.fetch(new Request("http://localhost/mcp", { method: "POST" })),
      ]);
      const bodies = await Promise.all([r1.json(), r2.json(), r3.json()]);
      console.log(JSON.stringify({
        beforeFirstRequest,
        afterUnauthorized,
        moduleEvaluated,
        factoryCalls,
        statuses: [r1.status, r2.status, r3.status],
        bodies,
        seenPrincipals,
      }));
    `;

    const tempDir = mkdtempSync(join(tmpdir(), "inkade-mcp-lazy-test-"));
    const stdoutPath = join(tempDir, "stdout.txt");
    const stderrPath = join(tempDir, "stderr.txt");
    let rawStdout = "";
    try {
      // Redirect stdio to files: Bun 1.3.14 can return 0 bytes from `stdout: "pipe"` after JSDOM tests in the same worker.
      const proc = Bun.spawnSync([process.execPath, "-e", script], {
        cwd: SERVER_DIR,
        env: { ...process.env, INKADE_LOG_LEVEL: "silent" },
        stdout: Bun.file(stdoutPath),
        stderr: Bun.file(stderrPath),
      });
      const stderr = await Bun.file(stderrPath).text();
      expect(proc.exitCode, `subprocess failed (exit=${proc.exitCode}): ${stderr}`).toBe(0);
      rawStdout = await Bun.file(stdoutPath).text();
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
    const payload = JSON.parse(rawStdout) as {
      beforeFirstRequest: { moduleEvaluated: number; factoryCalls: number };
      afterUnauthorized: { status: number; moduleEvaluated: number; factoryCalls: number };
      moduleEvaluated: number;
      factoryCalls: number;
      statuses: number[];
      bodies: Array<{ ok: boolean; path: string; factoryCalls: number }>;
      seenPrincipals: string[];
    };

    expect(payload.beforeFirstRequest).toEqual({ moduleEvaluated: 0, factoryCalls: 0 });
    expect(payload.afterUnauthorized).toEqual({ status: 401, moduleEvaluated: 0, factoryCalls: 0 });
    expect(payload.moduleEvaluated).toBe(1);
    expect(payload.factoryCalls).toBe(1);
    expect(payload.statuses).toEqual([200, 200, 200]);
    expect(payload.bodies.map((b) => b.path)).toEqual(["/mcp", "/sub/mcp", "/mcp"]);
    expect(payload.seenPrincipals).toEqual(["user", "user", "user"]);
  });

  test("serves concurrent real /mcp initialize requests cleanly under configured basePath", async () => {
    const { instance } = await createTestApp({
      prefix: "inkade-mcp-lazy-",
      inMemory: true,
      localAutoAuth: true,
      basePath: "/kb",
    });
    const makeInitReq = (path: string) =>
      new Request(`http://127.0.0.1${path}`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json, text/event-stream",
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "initialize",
          params: {
            protocolVersion: "2025-03-26",
            capabilities: {},
            clientInfo: { name: "lazy-test", version: "1.0.0" },
          },
        }),
      });

    const [rootRes, prefixedRes] = await Promise.all([
      instance.fetch(makeInitReq("/mcp")),
      instance.fetch(makeInitReq("/kb/mcp")),
    ]);
    expect(rootRes.status).toBe(200);
    expect(prefixedRes.status).toBe(200);
    const rootBody = (await rootRes.json()) as { result?: { serverInfo?: { name?: string } } };
    const prefixedBody = (await prefixedRes.json()) as {
      result?: { serverInfo?: { name?: string } };
    };
    expect(rootBody.result?.serverInfo?.name).toBeTruthy();
    expect(prefixedBody.result?.serverInfo?.name).toBeTruthy();
  });
});
