import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import {
  discoverLocalSidecarServer,
  parseLocalServerDiscoveryPayload,
  resolveDefaultLocalServerDiscoveryPath,
  resolveMcpTargetBaseUrl,
  runCli,
  runMcpBridge,
  startWatchBridge,
} from "./index.ts";
import { SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME } from "@inkade/core";

const tempDirs: string[] = [];
const activeServers: ReturnType<typeof Bun.serve>[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (activeServers.length > 0) {
    const srv = activeServers.pop();
    if (srv) await srv.stop(true);
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function startLiveSidecarMock(options?: {
  readonly healthy?: boolean | undefined;
  readonly requiredSecret?: string | undefined;
}): {
  readonly port: number;
  readonly url: string;
  readonly mcpRequests: string[];
  readonly seenHeaders: Record<string, string>[];
} {
  const mcpRequests: string[] = [];
  const seenHeaders: Record<string, string>[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    async fetch(req) {
      const reqUrl = new URL(req.url);
      if (reqUrl.pathname === "/api/v1/health") {
        if (options?.healthy === false) {
          return Response.json({ ok: false }, { status: 503 });
        }
        return Response.json({
          ok: true,
          service: "inkade-server",
          dialect: "sqlite",
          timestamp: "2026-12-07T00:00:00.000Z",
        });
      }
      if (options?.requiredSecret) {
        const provided = req.headers.get("x-inkade-sidecar-secret");
        if (provided !== options.requiredSecret) {
          return Response.json(
            {
              error: {
                code: "FORBIDDEN",
                message: "Missing or invalid X-Inkade-Sidecar-Secret",
              },
            },
            { status: 403 },
          );
        }
      }
      seenHeaders.push(Object.fromEntries(req.headers.entries()));
      if (reqUrl.pathname === "/mcp") {
        const bodyText = await req.text();
        mcpRequests.push(bodyText);
        const parsed = JSON.parse(bodyText) as { readonly id?: unknown };
        return Response.json({
          jsonrpc: "2.0",
          id: parsed.id ?? 1,
          result: { sidecar: true },
        });
      }
      if (reqUrl.pathname === "/api/v1/wake/sessions/heartbeat") {
        return Response.json({ session: { id: "ses_mock_1" } });
      }
      if (reqUrl.pathname === "/api/v1/wake/poll") {
        return Response.json({ wakes: [] });
      }
      if (reqUrl.pathname === "/api/v1/events") {
        const stream = new ReadableStream({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": connected\n\n"));
            controller.close();
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  });
  activeServers.push(server);
  return {
    port: server.port!,
    url: `http://127.0.0.1:${server.port}`,
    mcpRequests,
    seenHeaders,
  };
}

describe("CLI inkade mcp local sidecar auto-discovery", () => {
  test("resolves default discovery path respecting XDG_CONFIG_HOME and homedir fallback", () => {
    expect(resolveDefaultLocalServerDiscoveryPath({}, "/Users/alice")).toBe(
      join(resolve("/Users/alice"), ".config", "inkade", "local-server.json"),
    );

    expect(
      resolveDefaultLocalServerDiscoveryPath(
        { XDG_CONFIG_HOME: "/tmp/custom-xdg-config", HOME: "/Users/alice" },
        "/Users/alice",
      ),
    ).toBe(join(resolve("/tmp/custom-xdg-config"), "inkade", "local-server.json"));

    expect(
      resolveDefaultLocalServerDiscoveryPath({ XDG_CONFIG_HOME: "   " }, "/Users/bob"),
    ).toBe(join(resolve("/Users/bob"), ".config", "inkade", "local-server.json"));
  });

  test("discovers a live local sidecar and validates loopback URL, PID, and health endpoint", async () => {
    const dir = makeTempDir("inkade-cli-discover-");
    const discoveryPath = join(dir, "local-server.json");
    const server = startLiveSidecarMock();

    writeFileSync(
      discoveryPath,
      JSON.stringify({
        url: server.url,
        port: server.port,
        pid: process.pid,
        serverInstanceId: "srv_01JDISCOVER000000000001",
        dataDir: join(dir, "data"),
        updatedAt: "2026-12-07T02:00:00.000Z",
      }),
      "utf8",
    );

    const discovered = await discoverLocalSidecarServer({
      discoveryPath,
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(discovered).toEqual({
      url: server.url,
      port: server.port,
      pid: process.pid,
      serverInstanceId: "srv_01JDISCOVER000000000001",
      dataDir: join(dir, "data"),
    });
  });

  test("rejects stale dead PIDs, non-loopback URLs, port mismatches, and unreachable health endpoints", async () => {
    const dir = makeTempDir("inkade-cli-reject-");
    const liveServer = startLiveSidecarMock();

    // 1. Missing discovery file
    expect(
      await discoverLocalSidecarServer({ discoveryPath: join(dir, "missing.json") }),
    ).toBeNull();

    // 2. Dead PID
    const deadPidPath = join(dir, "dead-pid.json");
    writeFileSync(
      deadPidPath,
      JSON.stringify({
        url: liveServer.url,
        port: liveServer.port,
        pid: 999_999_123,
        serverInstanceId: "srv_dead",
        dataDir: "/tmp/inkade-data",
        updatedAt: "2026-12-07T02:00:00.000Z",
      }),
    );
    expect(
      await discoverLocalSidecarServer({
        discoveryPath: deadPidPath,
        isPidAlive: () => false,
      }),
    ).toBeNull();

    // 3. Non-loopback / spoofed URLs & mismatched port
    const badUrls = [
      { url: `https://127.0.0.1:${liveServer.port}`, port: liveServer.port },
      { url: `http://localhost:${liveServer.port}`, port: liveServer.port },
      { url: `http://evil.example.com:${liveServer.port}`, port: liveServer.port },
      { url: `http://[::1]:${liveServer.port}`, port: liveServer.port },
      { url: `http://127.0.0.1:${liveServer.port + 1}`, port: liveServer.port },
      { url: `${liveServer.url}/steal`, port: liveServer.port },
    ];
    for (const bad of badUrls) {
      expect(
        parseLocalServerDiscoveryPayload({
          url: bad.url,
          port: bad.port,
          pid: process.pid,
          serverInstanceId: "srv_bad",
          dataDir: "/tmp/data",
          updatedAt: "2026-12-07T02:00:00.000Z",
        }),
      ).toBeNull();
    }

    // 4. Unhealthy / unreachable server
    const unhealthyServer = startLiveSidecarMock({ healthy: false });
    const unhealthyPath = join(dir, "unhealthy.json");
    writeFileSync(
      unhealthyPath,
      JSON.stringify({
        url: unhealthyServer.url,
        port: unhealthyServer.port,
        pid: process.pid,
        serverInstanceId: "srv_unhealthy",
        dataDir: "/tmp/inkade-data",
        updatedAt: "2026-12-07T02:00:00.000Z",
      }),
    );
    expect(
      await discoverLocalSidecarServer({
        discoveryPath: unhealthyPath,
        isPidAlive: () => true,
      }),
    ).toBeNull();

    // 5. Timeout / network error
    const deadPortPath = join(dir, "dead-port.json");
    writeFileSync(
      deadPortPath,
      JSON.stringify({
        url: "http://127.0.0.1:65432",
        port: 65432,
        pid: process.pid,
        serverInstanceId: "srv_dead_port",
        dataDir: "/tmp/inkade-data",
        updatedAt: "2026-12-07T02:00:00.000Z",
      }),
    );
    expect(
      await discoverLocalSidecarServer({
        discoveryPath: deadPortPath,
        isPidAlive: () => true,
        fetchImpl: () => Promise.reject(new Error("ECONNREFUSED")),
      }),
    ).toBeNull();
  });

  test("inkade mcp CLI and runMcpBridge auto-discover local sidecar when no explicit URL is passed, while respecting explicit overrides", async () => {
    const dir = makeTempDir("inkade-cli-mcp-wire-");
    const xdgDir = join(dir, "xdg");
    const inkadeConfigDir = join(xdgDir, "inkade");
    mkdirSync(inkadeConfigDir, { recursive: true });
    const sidecar = startLiveSidecarMock();

    writeFileSync(
      join(inkadeConfigDir, "local-server.json"),
      JSON.stringify({
        url: sidecar.url,
        port: sidecar.port,
        pid: process.pid,
        serverInstanceId: "srv_live_mcp",
        dataDir: join(dir, "data"),
        updatedAt: "2026-12-07T02:00:00.000Z",
      }),
    );

    // Explicit --url / INKADE_URL / profile serverUrl take precedence over discovery
    expect(
      await resolveMcpTargetBaseUrl({
        explicitUrl: "https://remote.example.com/",
        env: { XDG_CONFIG_HOME: xdgDir },
      }),
    ).toBe("https://remote.example.com");
    expect(
      await resolveMcpTargetBaseUrl({
        env: { XDG_CONFIG_HOME: xdgDir, INKADE_URL: "http://127.0.0.1:4999" },
      }),
    ).toBe("http://127.0.0.1:4999");
    expect(
      await resolveMcpTargetBaseUrl({
        profileServerUrl: "https://profile.example.com",
        env: { XDG_CONFIG_HOME: xdgDir },
      }),
    ).toBe("https://profile.example.com");

    // Without overrides, runCli(["mcp"]) connects straight to the discovered sidecar
    const stdin = new PassThrough();
    let stdoutText = "";
    stdin.end(`${JSON.stringify({ jsonrpc: "2.0", id: 42, method: "tools/list", params: {} })}\n`);

    const exitCode = await runCli(["mcp", "--harness", "codex"], {
      env: { XDG_CONFIG_HOME: xdgDir },
      stdin,
      stdout: {
        write: (chunk) => {
          stdoutText += chunk;
        },
      },
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(exitCode).toBe(0);
    expect(sidecar.mcpRequests).toHaveLength(1);
    expect(JSON.parse(stdoutText.trim())).toEqual({
      jsonrpc: "2.0",
      id: 42,
      result: { sidecar: true },
    });

    // Direct runMcpBridge without baseUrl also discovers the sidecar
    const bridgeIn = new PassThrough();
    let bridgeOut = "";
    bridgeIn.end(`${JSON.stringify({ jsonrpc: "2.0", id: 99, method: "ping" })}\n`);
    await runMcpBridge({
      profile: { name: "codex" },
      env: { XDG_CONFIG_HOME: xdgDir },
      input: bridgeIn,
      output: {
        write: (chunk) => {
          bridgeOut += chunk;
        },
      },
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(sidecar.mcpRequests).toHaveLength(2);
    expect(JSON.parse(bridgeOut.trim())).toEqual({
      jsonrpc: "2.0",
      id: 99,
      result: { sidecar: true },
    });
  });

  test("local discovery propagates secret to mcp/hook, rejects injected secrets & symlinks, and never leaks secrets to explicit URLs", async () => {
    const dir = makeTempDir("inkade-cli-secret-");
    const xdgDir = join(dir, "xdg");
    const inkadeConfigDir = join(xdgDir, "inkade");
    mkdirSync(inkadeConfigDir, { recursive: true });
    const secret = "s".repeat(64);
    const sidecar = startLiveSidecarMock({ requiredSecret: secret });

    // Malformed secret with CR/LF header injection must be rejected
    expect(
      parseLocalServerDiscoveryPayload({
        url: sidecar.url,
        port: sidecar.port,
        pid: process.pid,
        serverInstanceId: "srv_bad_secret",
        dataDir: join(dir, "data"),
        updatedAt: "2026-12-07T02:00:00.000Z",
        secret: "bad\r\nx-evil: 1",
      }),
    ).toBeNull();

    // Symlinked local-server.json must be rejected
    const realFile = join(dir, "real-local-server.json");
    const linkFile = join(dir, "symlink-local-server.json");
    writeFileSync(
      realFile,
      JSON.stringify({
        url: sidecar.url,
        port: sidecar.port,
        pid: process.pid,
        serverInstanceId: "srv_sym",
        dataDir: join(dir, "data"),
        updatedAt: "2026-12-07T02:00:00.000Z",
        secret,
      }),
    );
    symlinkSync(realFile, linkFile);
    expect(
      await discoverLocalSidecarServer({
        discoveryPath: linkFile,
        isPidAlive: (pid) => pid === process.pid,
      }),
    ).toBeNull();

    // Write valid discovery file with secret
    writeFileSync(
      join(inkadeConfigDir, "local-server.json"),
      JSON.stringify({
        url: sidecar.url,
        port: sidecar.port,
        pid: process.pid,
        serverInstanceId: "srv_secret_ok",
        dataDir: join(dir, "data"),
        updatedAt: "2026-12-07T02:00:00.000Z",
        secret,
      }),
    );

    // `inkade mcp` attaches X-Inkade-Sidecar-Secret from local-server.json
    const mcpIn = new PassThrough();
    let mcpOut = "";
    mcpIn.end(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "initialize" })}\n`);
    const mcpExit = await runCli(["mcp", "--harness", "claude-code"], {
      env: { XDG_CONFIG_HOME: xdgDir },
      stdin: mcpIn,
      stdout: {
        write: (chunk) => {
          mcpOut += chunk;
        },
      },
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(mcpExit).toBe(0);
    expect(JSON.parse(mcpOut.trim())).toEqual({
      jsonrpc: "2.0",
      id: 7,
      result: { sidecar: true },
    });

    // `inkade hook` auto-discovers sidecar and sends X-Inkade-Sidecar-Secret
    const hookIn = new PassThrough();
    let hookOut = "";
    hookIn.end(JSON.stringify({ session_id: "sess_hook_1", cwd: dir }));
    const hookExit = await runCli(["hook", "Stop", "--harness", "claude-code"], {
      env: { XDG_CONFIG_HOME: xdgDir },
      stdin: hookIn,
      stdout: {
        write: (chunk) => {
          hookOut += chunk;
        },
      },
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(hookExit).toBe(0);
    expect(JSON.parse(hookOut.trim())).toEqual({});

    // `startWatchBridge` with sidecarSecret attaches X-Inkade-Sidecar-Secret on both HTTP heartbeat & SSE /events
    const watchController = new AbortController();
    const watcher = startWatchBridge({
      baseUrl: sidecar.url,
      sidecarSecret: secret,
      profile: SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!,
      sessionId: "sess_watch_1",
      workspacePath: dir,
      signal: watchController.signal,
      heartbeatIntervalMs: 60_000,
    });
    await Bun.sleep(50);
    watchController.abort();
    await watcher.done;
    expect(sidecar.seenHeaders.length).toBeGreaterThanOrEqual(4);
    expect(sidecar.seenHeaders.every((h) => h["x-inkade-sidecar-secret"] === secret)).toBe(true);

    // Explicit --url target must NEVER receive the discovered local sidecar secret
    let explicitServerSawSecret: string | null = null;
    const explicitServer = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        explicitServerSawSecret = req.headers.get("x-inkade-sidecar-secret");
        return Response.json({ jsonrpc: "2.0", id: 8, result: { remote: true } });
      },
    });
    activeServers.push(explicitServer);

    const explicitIn = new PassThrough();
    let explicitOut = "";
    explicitIn.end(`${JSON.stringify({ jsonrpc: "2.0", id: 8, method: "ping" })}\n`);
    await runCli(["mcp", "--harness", "claude-code", "--url", `http://127.0.0.1:${explicitServer.port}`], {
      env: { XDG_CONFIG_HOME: xdgDir },
      stdin: explicitIn,
      stdout: {
        write: (chunk) => {
          explicitOut += chunk;
        },
      },
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(explicitServerSawSecret).toBeNull();
    expect(JSON.parse(explicitOut.trim())).toEqual({
      jsonrpc: "2.0",
      id: 8,
      result: { remote: true },
    });
  });
});
