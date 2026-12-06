import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
} from "./index.ts";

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

function startLiveSidecarMock(options?: { readonly healthy?: boolean | undefined }): {
  readonly port: number;
  readonly url: string;
  readonly mcpRequests: string[];
} {
  const mcpRequests: string[] = [];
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
      return new Response("Not Found", { status: 404 });
    },
  });
  activeServers.push(server);
  return {
    port: server.port!,
    url: `http://127.0.0.1:${server.port}`,
    mcpRequests,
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
});
