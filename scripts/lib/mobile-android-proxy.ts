import { spawn, type ChildProcess } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

export interface SseStatsSnapshot {
  readonly activeConnections: number;
  readonly peakActiveConnections: number;
  readonly totalConnections: number;
  readonly totalClosed: number;
  readonly sawMultipleConcurrent: boolean;
}

export interface SseObservingProxy {
  readonly port: number;
  readonly baseUrl: string;
  readonly upstreamBaseUrl: string;
  getStats(): SseStatsSnapshot;
  resetStats(): void;
  close(): Promise<void>;
}

export interface SeededVerifyFixtures {
  readonly spaceId: string;
  readonly docId: string;
  readonly initialTitle: string;
}

export interface IsolatedServerSession {
  readonly port: number;
  readonly baseUrl: string;
  readonly upstreamBaseUrl: string;
  readonly proxy: SseObservingProxy;
  readonly seeded: SeededVerifyFixtures;
  stop(): Promise<void>;
}

function isSseEventsPath(pathname: string): boolean {
  return pathname === "/api/v1/events" || pathname.endsWith("/api/v1/events");
}

function buildForwardHeaders(incoming: Headers, upstreamHost: string): Headers {
  const next = new Headers(incoming);
  next.delete("connection");
  next.delete("keep-alive");
  next.delete("transfer-encoding");
  next.delete("upgrade");
  next.set("accept-encoding", "identity");
  next.set("host", upstreamHost);
  return next;
}

function buildResponseHeaders(upstreamHeaders: Headers): Headers {
  const next = new Headers(upstreamHeaders);
  next.delete("content-encoding");
  next.delete("content-length");
  next.delete("transfer-encoding");
  next.delete("connection");
  return next;
}

/**
 * HTTP reverse proxy on `127.0.0.1:0` built with `Bun.serve` + streaming `ReadableStream`.
 * Observes live `/api/v1/events` SSE lifecycles cleanly without modifying `apps/server`,
 * propagating client disconnects directly upstream and exposing `/__mobile_verify/sse-stats`.
 */
function createSseObservingProxy(upstreamBaseUrl: string): SseObservingProxy {
  const upstream = new URL(upstreamBaseUrl);

  let activeConnections = 0;
  let peakActiveConnections = 0;
  let totalConnections = 0;
  let totalClosed = 0;
  let sawMultipleConcurrent = false;
  const openControllers = new Set<AbortController>();

  const snapshot = (): SseStatsSnapshot => ({
    activeConnections,
    peakActiveConnections,
    totalConnections,
    totalClosed,
    sawMultipleConcurrent,
  });

  const resetStats = (): void => {
    peakActiveConnections = activeConnections;
    totalConnections = activeConnections;
    totalClosed = 0;
    sawMultipleConcurrent = activeConnections > 1;
  };

  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    idleTimeout: 120,
    async fetch(req) {
      const incomingUrl = new URL(req.url);
      if (incomingUrl.pathname === "/__mobile_verify/sse-stats") {
        if (req.method === "POST") resetStats();
        return Response.json(snapshot());
      }

      const targetUrl = `${upstream.origin}${incomingUrl.pathname}${incomingUrl.search}`;
      const sseRequest = isSseEventsPath(incomingUrl.pathname);
      const upstreamCtrl = new AbortController();
      openControllers.add(upstreamCtrl);

      const onClientAbort = (): void => {
        upstreamCtrl.abort();
      };
      req.signal.addEventListener("abort", onClientAbort, { once: true });

      const hasBody = req.method !== "GET" && req.method !== "HEAD";
      let counted = false;
      let released = false;

      const releaseStream = (): void => {
        req.signal.removeEventListener("abort", onClientAbort);
        openControllers.delete(upstreamCtrl);
        if (!counted || released) return;
        released = true;
        activeConnections = Math.max(0, activeConnections - 1);
        totalClosed += 1;
      };

      try {
        const upRes = await fetch(targetUrl, {
          method: req.method,
          headers: buildForwardHeaders(req.headers, upstream.host),
          ...(hasBody ? { body: req.body } : {}),
          signal: upstreamCtrl.signal,
        });

        if (!sseRequest || !upRes.ok || !upRes.body) {
          releaseStream();
          return new Response(upRes.body, {
            status: upRes.status,
            statusText: upRes.statusText,
            headers: buildResponseHeaders(upRes.headers),
          });
        }

        counted = true;
        activeConnections += 1;
        totalConnections += 1;
        peakActiveConnections = Math.max(peakActiveConnections, activeConnections);
        if (activeConnections > 1) sawMultipleConcurrent = true;

        const reader = upRes.body.getReader();
        const stream = new ReadableStream<Uint8Array>({
          async pull(controller) {
            try {
              const { done, value } = await reader.read();
              if (done) {
                releaseStream();
                controller.close();
                return;
              }
              controller.enqueue(value);
            } catch (err) {
              releaseStream();
              if (upstreamCtrl.signal.aborted) {
                try {
                  controller.close();
                } catch (closeErr) {
                  if (!(closeErr instanceof Error)) throw closeErr;
                }
                return;
              }
              controller.error(err);
            }
          },
          async cancel() {
            releaseStream();
            upstreamCtrl.abort();
            try {
              await reader.cancel();
            } catch (cancelErr) {
              if (!(cancelErr instanceof Error)) throw cancelErr;
            }
          },
        });

        return new Response(stream, {
          status: upRes.status,
          statusText: upRes.statusText,
          headers: buildResponseHeaders(upRes.headers),
        });
      } catch (err) {
        releaseStream();
        return Response.json(
          { ok: false, error: err instanceof Error ? err.message : String(err) },
          { status: 502 },
        );
      }
    },
  });

  const port = server.port;
  if (typeof port !== "number" || port <= 0) {
    void server.stop(true);
    throw new Error("Failed to bind SSE observing proxy port");
  }

  let closed = false;
  const close = async (): Promise<void> => {
    if (closed) return;
    closed = true;
    for (const ctrl of openControllers) ctrl.abort();
    await server.stop(true);
  };

  return {
    port,
    baseUrl: `http://127.0.0.1:${port}`,
    upstreamBaseUrl,
    getStats: snapshot,
    resetStats,
    close,
  };
}

async function allocateFreeLoopbackPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolveListen, rejectListen) => {
    probe.once("error", rejectListen);
    probe.listen(0, "127.0.0.1", () => resolveListen());
  });
  const addr = probe.address();
  await new Promise<void>((resolveClose) => probe.close(() => resolveClose()));
  if (!addr || typeof addr === "string" || addr.port <= 0) {
    throw new Error("Failed to allocate free loopback TCP port");
  }
  return addr.port;
}

async function apiJson(
  baseUrl: string,
  method: "GET" | "POST" | "PATCH",
  path: string,
  payload?: unknown,
): Promise<unknown> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    ...(payload !== undefined
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }
      : {}),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Verify server ${method} ${path} failed (${res.status}): ${text.slice(0, 240)}`);
  }
  return JSON.parse(text) as unknown;
}

function readNestedEntityId(payload: unknown, key: "space" | "document", path: string): string {
  if (
    typeof payload !== "object" ||
    payload === null ||
    !(key in payload)
  ) {
    throw new Error(`Verify server ${path} response missing "${key}" object`);
  }
  const entity = (payload as Record<string, unknown>)[key];
  if (
    typeof entity !== "object" ||
    entity === null ||
    !("id" in entity) ||
    typeof entity.id !== "string" ||
    entity.id.length === 0
  ) {
    throw new Error(`Verify server ${path} response missing "${key}.id"`);
  }
  return entity.id;
}

async function waitForHealth(baseUrl: string, child: ChildProcess, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let exitedCode: number | null = null;
  const readExitedCode = (): number | null => exitedCode;
  const onExit = (code: number | null): void => {
    exitedCode = code;
  };
  child.once("exit", onExit);
  try {
    while (Date.now() < deadline) {
      const code = readExitedCode();
      if (code !== null) {
        throw new Error(`Isolated Inkade server exited early with code ${code}`);
      }
      try {
        const res = await fetch(`${baseUrl}/api/v1/health`);
        if (res.ok) return;
      } catch (err) {
        if (!(err instanceof Error)) throw err;
      }
      await new Promise((r) => setTimeout(r, 200));
    }
    throw new Error(`Timed out after ${timeoutMs}ms waiting for ${baseUrl}/api/v1/health`);
  } finally {
    child.removeListener("exit", onExit);
  }
}

async function seedIsolatedVerifyServer(
  baseUrl: string,
  runId: string,
): Promise<SeededVerifyFixtures> {
  const spaceRes = await apiJson(
    baseUrl,
    "POST",
    "/api/v1/spaces",
    {
      name: "Mobile Verify Lab",
      slug: `mobile-verify-${runId.toLowerCase().replace(/[^a-z0-9]/g, "")}`,
      icon: "flask",
      color: "#6366f1",
    },
  );
  const spaceId = readNestedEntityId(spaceRes, "space", "/api/v1/spaces");
  const initialTitle = `VerifyDoc-${runId}`;
  const docRes = await apiJson(
    baseUrl,
    "POST",
    "/api/v1/documents",
    {
      spaceId,
      kind: "article",
      title: initialTitle,
      contentMarkdown: `# ${initialTitle}\n\nIsolated Android verification fixture body.`,
      tags: ["mobile-verify"],
      pinned: true,
    },
  );
  const docId = readNestedEntityId(docRes, "document", "/api/v1/documents");
  return {
    spaceId,
    docId,
    initialTitle,
  };
}

export async function updateRemoteVerifyDocument(
  baseUrl: string,
  docId: string,
  patch: { readonly title: string; readonly contentMarkdown: string },
): Promise<void> {
  await apiJson(baseUrl, "PATCH", `/api/v1/documents/${encodeURIComponent(docId)}`, {
    title: patch.title,
    contentMarkdown: patch.contentMarkdown,
  });
}

function terminateChildProcess(child: ChildProcess | null): void {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill("SIGTERM");
  } catch (err) {
    if (err instanceof Error && err.message.includes("ESRCH")) return;
  }
  const timer = setTimeout(() => {
    if (child.exitCode === null) {
      try {
        child.kill("SIGKILL");
      } catch (err) {
        if (err instanceof Error && err.message.includes("ESRCH")) return;
      }
    }
  }, 5_000);
  timer.unref();
}

async function waitForEntryPort(child: ChildProcess, timeoutMs = 15_000): Promise<number> {
  return new Promise<number>((resolvePort, rejectPort) => {
    const timer = setTimeout(
      () => rejectPort(new Error("Timed out waiting for isolated server port")),
      timeoutMs,
    );
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (chunk: string) => {
      const match = /PORT=(\d+)/.exec(chunk);
      if (match?.[1]) {
        clearTimeout(timer);
        resolvePort(Number.parseInt(match[1], 10));
      }
    });
    child.once("exit", (code) => {
      clearTimeout(timer);
      rejectPort(new Error(`Isolated server exited prematurely with code ${code ?? "null"}`));
    });
  });
}

/**
 * Starts an isolated Inkade server (or wraps a supplied `--server-entry` / `upstreamUrl`),
 * places the SSE-observing proxy in front of it, and seeds verification fixtures via REST.
 */
export async function startIsolatedServerSession(options: {
  readonly repoRoot: string;
  readonly runId: string;
  readonly serverEntryPath?: string | undefined;
  readonly upstreamUrl?: string | undefined;
  readonly skipSeed?: boolean | undefined;
  readonly seededOverride?: SeededVerifyFixtures | undefined;
}): Promise<IsolatedServerSession> {
  let child: ChildProcess | null = null;
  let tempDir: string | null = null;
  let proxy: SseObservingProxy | null = null;

  const cleanup = async (): Promise<void> => {
    if (proxy) {
      await proxy.close();
      proxy = null;
    }
    terminateChildProcess(child);
    child = null;
    if (tempDir) {
      rmSync(tempDir, { recursive: true, force: true });
      tempDir = null;
    }
  };

  try {
    let upstreamBaseUrl: string;
    if (options.upstreamUrl) {
      upstreamBaseUrl = options.upstreamUrl;
    } else if (options.serverEntryPath) {
      const entryAbs = resolve(options.serverEntryPath);
      child = spawn(process.execPath, ["run", entryAbs], {
        cwd: options.repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
      });
      const innerPort = await waitForEntryPort(child);
      upstreamBaseUrl = `http://127.0.0.1:${innerPort}`;
    } else {
      tempDir = mkdtempSync(join(tmpdir(), "inkade-mobile-verify-"));
      const innerPort = await allocateFreeLoopbackPort();
      const authSecret = randomBytes(24).toString("hex");
      child = spawn(process.execPath, ["run", join(options.repoRoot, "apps/server/src/index.ts")], {
        cwd: options.repoRoot,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          ...process.env,
          HOST: "127.0.0.1",
          PORT: String(innerPort),
          INKADE_DB_PATH: join(tempDir, "inkade.db"),
          INKADE_DATA_DIR: tempDir,
          INKADE_LOCAL_AUTO_AUTH: "true",
          INKADE_ALLOW_SIGNUP: "false",
          INKADE_AUTH_SECRET: authSecret,
        },
      });
      upstreamBaseUrl = `http://127.0.0.1:${innerPort}`;
      await waitForHealth(upstreamBaseUrl, child, 25_000);
    }

    proxy = createSseObservingProxy(upstreamBaseUrl);
    let seeded: SeededVerifyFixtures;
    if (options.seededOverride) {
      seeded = options.seededOverride;
    } else if (options.skipSeed) {
      seeded = { spaceId: "spc_inbox", docId: "doc_verify_1", initialTitle: `VerifyDoc-${options.runId}` };
    } else {
      seeded = await seedIsolatedVerifyServer(proxy.baseUrl, options.runId);
    }

    return {
      port: proxy.port,
      baseUrl: proxy.baseUrl,
      upstreamBaseUrl,
      proxy,
      seeded,
      stop: cleanup,
    };
  } catch (err) {
    await cleanup();
    throw err;
  }
}
