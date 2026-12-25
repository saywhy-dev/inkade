import { afterEach, describe, expect, test } from "bun:test";
import { createReadStream } from "node:fs";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PassThrough } from "node:stream";
import {
  discoverLocalSidecarServer,
  parseLocalServerDiscoveryPayload,
  resolveDefaultLocalServerDiscoveryPath,
  resolveHarnessProfile,
  resolveMcpTargetBaseUrl,
  runCli,
  runDoctor,
  runMcpBridge,
  startWatchBridge,
  watchStdinLifetime,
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
      return Promise.resolve(new Response("Not Found", { status: 404 }));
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

describe("CLI generic harness auto-discovery (P1-07) & MCP unreachable diagnostics (OBS-2)", () => {
  function captureStream(): { readonly text: () => string; readonly write: (chunk: string) => boolean } {
    let buffer = "";
    return {
      write: (chunk: string) => {
        buffer += chunk;
        return true;
      },
      text: () => buffer,
    };
  }

  function endedStdin(): PassThrough {
    const stdin = new PassThrough();
    stdin.end();
    return stdin;
  }

  test("omitted / neutral --harness resolves the generic profile while unknown names still fail", () => {
    const generic = resolveHarnessProfile("any");
    expect(generic.name).toBe("any");
    expect(generic.wakesIdle).toBe(false);
    expect(generic.markers).toEqual([]);
    expect(resolveHarnessProfile("  ANY ").name).toBe("any");
    expect(resolveHarnessProfile("generic").name).toBe("any");
    expect(resolveHarnessProfile("claude-code").name).toBe("claude-code");

    expect(() => resolveHarnessProfile("bogus")).toThrow(/Unknown harness "bogus"/);
    expect(() => resolveHarnessProfile("bogus")).toThrow(/Omit --harness/);
    // Not a valid host slug and not a known harness: must never silently become "any".
    expect(() => resolveHarnessProfile("invalid host!")).toThrow(/Unknown harness/);
  });

  test("inkade mcp / hook without --harness (and with --harness any) auto-discover the sidecar", async () => {
    const dir = makeTempDir("inkade-cli-generic-");
    const xdgDir = join(dir, "xdg");
    mkdirSync(join(xdgDir, "inkade"), { recursive: true });
    const sidecar = startLiveSidecarMock();
    writeFileSync(
      join(xdgDir, "inkade", "local-server.json"),
      JSON.stringify({
        url: sidecar.url,
        port: sidecar.port,
        pid: process.pid,
        serverInstanceId: "srv_generic_any",
        dataDir: join(dir, "data"),
        updatedAt: "2026-12-07T02:00:00.000Z",
      }),
    );

    const mcpIn = new PassThrough();
    let mcpOut = "";
    mcpIn.end(`${JSON.stringify({ jsonrpc: "2.0", id: 11, method: "initialize" })}\n`);
    const mcpExit = await runCli(["mcp"], {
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
      id: 11,
      result: { sidecar: true },
    });
    expect(sidecar.seenHeaders.at(-1)?.["x-inkade-host"]).toBe("any");

    // Explicit `--harness any` is identical to omitting the flag.
    const anyIn = new PassThrough();
    let anyOut = "";
    anyIn.end(`${JSON.stringify({ jsonrpc: "2.0", id: 12, method: "initialize" })}\n`);
    const anyExit = await runCli(["mcp", "--harness", "any"], {
      env: { XDG_CONFIG_HOME: xdgDir },
      stdin: anyIn,
      stdout: {
        write: (chunk) => {
          anyOut += chunk;
        },
      },
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(anyExit).toBe(0);
    expect(JSON.parse(anyOut.trim())).toEqual({
      jsonrpc: "2.0",
      id: 12,
      result: { sidecar: true },
    });
    expect(sidecar.seenHeaders.at(-1)?.["x-inkade-host"]).toBe("any");

    const hookIn = new PassThrough();
    let hookOut = "";
    hookIn.end("{}");
    const hookExit = await runCli(["hook", "SessionStart"], {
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

    // Unknown harness names still surface a hard failure with the known list.
    let unknownHarnessError: unknown;
    try {
      await runCli(["mcp", "--harness", "bogus", "--url", sidecar.url], {
        stdin: endedStdin(),
      });
    } catch (err) {
      unknownHarnessError = err;
    }
    expect(unknownHarnessError).toBeInstanceOf(Error);
    expect((unknownHarnessError as Error).message).toContain(
      'Unknown harness "bogus". Known harnesses: claude-code',
    );
    expect((unknownHarnessError as Error).message).toContain("Omit --harness");
  });

  test("inkade watch without --harness exits 0 when a supervised stdin reaches EOF", async () => {
    const dir = makeTempDir("inkade-cli-watch-");
    const sidecar = startLiveSidecarMock();
    const stderr = captureStream();

    const exitCode = await runCli(["watch", "--url", sidecar.url], {
      env: { XDG_CONFIG_HOME: join(dir, "xdg") },
      stdin: endedStdin(),
      stderr,
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(exitCode).toBe(0);
    expect(stderr.text()).toBe("");
  });

  test("watchStdinLifetime never binds to an interactive TTY stdin", async () => {
    const tty = new PassThrough();
    Object.defineProperty(tty, "isTTY", { value: true, configurable: true });
    let closed = 0;
    const detach = watchStdinLifetime(tty, () => {
      closed += 1;
    });
    tty.resume();
    tty.end();
    await Bun.sleep(10);
    expect(closed).toBe(0);
    detach();
  });

  test("inkade mcp prints one stderr diagnostic (stdout stays clean) when the server is unreachable", async () => {
    const stderr = captureStream();
    let stdoutText = "";
    const fetchCalls: string[] = [];
    const exitCode = await runCli(["mcp", "--url", "http://127.0.0.1:1", "--token", "ink_secret"], {
      stdin: endedStdin(),
      stdout: {
        write: (chunk) => {
          stdoutText += chunk;
        },
      },
      stderr,
      fetchImpl: (input) => {
        fetchCalls.push(
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        );
        return Promise.reject(new Error("ECONNREFUSED"));
      },
    });

    expect(exitCode).toBe(0);
    expect(stdoutText).toBe("");
    const warning = stderr.text();
    expect(warning.split("\n").filter(Boolean)).toHaveLength(1);
    expect(warning).toContain("inkade mcp: warning:");
    expect(warning).toContain("http://127.0.0.1:1 is unreachable");
    expect(warning).toContain("no MCP handshake completed");
    expect(warning).not.toContain("ink_secret");
    expect(fetchCalls).toEqual(["http://127.0.0.1:1/api/v1/health"]);
  });

  test("inkade mcp stays silent on stderr when the resolved server is reachable", async () => {
    const dir = makeTempDir("inkade-cli-quiet-");
    const sidecar = startLiveSidecarMock();
    const stderr = captureStream();
    const exitCode = await runCli(["mcp", "--url", sidecar.url], {
      env: { XDG_CONFIG_HOME: join(dir, "xdg") },
      stdin: endedStdin(),
      stderr,
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(exitCode).toBe(0);
    expect(stderr.text()).toBe("");
  });
});

describe("CLI doctor generic harness scope", () => {
  test("--harness any reports a generic pass instead of an unknown harness", async () => {
    const dir = makeTempDir("inkade-cli-doctor-any-");
    const sidecar = startLiveSidecarMock();
    const report = await runDoctor({
      harness: "any",
      url: sidecar.url,
      configDir: join(dir, "harnesses"),
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    });
    const harnessCheck = report.checks.find((check) => check.id === "harness_profile");
    expect(harnessCheck?.status).toBe("pass");
    expect(report.targetHarness).toBeNull();

    const unknown = await runDoctor({
      harness: "bogus",
      url: sidecar.url,
      configDir: join(dir, "harnesses"),
      fetchImpl: (input, init) => globalThis.fetch(input, init),
    });
    expect(unknown.checks.find((check) => check.id === "harness_profile")?.status).toBe("fail");
  });
});

describe("watch daemon stdin lifetime (no EOF exit for /dev/null)", () => {
  function daemonFetch(events: string[]): (input: string | URL | Request) => Promise<Response> {
    return (input) => {
      const href = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const pathname = new URL(href).pathname;
      if (pathname === "/api/v1/health") {
        return Promise.resolve(Response.json({ ok: true, service: "inkade-server", dialect: "sqlite" }));
      }
      if (pathname === "/api/v1/events") {
        events.push(pathname);
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode(": connected\n\n"));
          },
          cancel() {},
        });
        return Promise.resolve(
          new Response(body, {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      }
      return Promise.resolve(new Response("Not Found", { status: 404 }));
    };
  }

  test("createReadStream('/dev/null') never triggers the EOF lifetime, but SIGINT still stops the bridge", async () => {
    const stdin = createReadStream("/dev/null");
    let eofCalls = 0;
    const detach = watchStdinLifetime(stdin, () => {
      eofCalls += 1;
    });
    await Bun.sleep(30);
    expect(eofCalls).toBe(0);
    detach();
    stdin.destroy();

    const events: string[] = [];
    const run = runCli(["watch", "--url", "http://127.0.0.1:1"], {
      stdin: createReadStream("/dev/null"),
      stderr: { write: () => true },
      fetchImpl: daemonFetch(events),
    });
    const settled = await Promise.race([run.then(() => "settled"), Bun.sleep(60).then(() => "alive")]);
    expect(settled).toBe("alive");
    expect(events).toContain("/api/v1/events");
    process.emit("SIGINT");
    expect(await run).toBe(0);
  });

  test("an active PassThrough pipe exits gracefully only after it ends", async () => {
    const stdin = new PassThrough();
    const events: string[] = [];
    const run = runCli(["watch", "--url", "http://127.0.0.1:1"], {
      stdin,
      stderr: { write: () => true },
      fetchImpl: daemonFetch(events),
    });
    const settled = await Promise.race([run.then(() => "settled"), Bun.sleep(30).then(() => "alive")]);
    expect(settled).toBe("alive");
    expect(events).toContain("/api/v1/events");
    stdin.end();
    expect(await run).toBe(0);
  });

  test("--exit-on-stdin-eof explicitly opts a character device back into EOF lifetime", async () => {
    const stdin = createReadStream("/dev/null");
    let eofCalls = 0;
    const detach = watchStdinLifetime(stdin, () => {
      eofCalls += 1;
    }, true);
    await Bun.sleep(30);
    expect(eofCalls).toBe(1);
    detach();
    stdin.destroy();
  });
});

describe("CLI inkade mcp real server handshake (no mock fetch)", () => {
  test("runCli mcp completes initialize and tools/list with HTTP 200 from a non-ws_* cwd and --workspace path", async () => {
    const repoRoot = resolve(import.meta.dir, "../../..");
    const dir = makeTempDir("inkade-cli-real-srv-");
    const serverDataDir = join(dir, "server-data");
    const syncStagingDir = join(dir, "sync-staging");
    const xdgDir = join(dir, "xdg");
    const nonWsWorkspaceDir = join(dir, "plain-project");
    mkdirSync(serverDataDir, { recursive: true });
    mkdirSync(syncStagingDir, { recursive: true });
    mkdirSync(xdgDir, { recursive: true });
    mkdirSync(nonWsWorkspaceDir, { recursive: true });

    const portProbe = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response("ok") });
    const port = portProbe.port!;
    await portProbe.stop(true);
    const baseUrl = `http://127.0.0.1:${port}`;

    const proc = Bun.spawn(["bun", join(repoRoot, "apps/server/src/index.ts")], {
      cwd: repoRoot,
      stdout: "ignore",
      stderr: "pipe",
      env: {
        ...process.env,
        HOST: "127.0.0.1",
        PORT: String(port),
        TMPDIR: dir,
        INKADE_DATA_DIR: serverDataDir,
        INKADE_DB_PATH: join(serverDataDir, "inkade.db"),
        INKADE_SYNC_STAGING_DIR: syncStagingDir,
        INKADE_WEB_DIST_DIR: join(repoRoot, "apps/web/dist"),
        INKADE_LOCAL_AUTO_AUTH: "true",
        INKADE_LOG_LEVEL: "error",
      },
    });

    try {
      let healthy = false;
      for (let i = 0; i < 100; i += 1) {
        try {
          const res = await fetch(`${baseUrl}/api/v1/health`, { signal: AbortSignal.timeout(1000) });
          if (res.ok) {
            healthy = true;
            break;
          }
        } catch {
          // Wait for startup.
        }
        await Bun.sleep(150);
      }
      expect(healthy).toBe(true);

      const tokRes = await fetch(`${baseUrl}/api/v1/tokens`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: "cli-real-mcp-handshake",
          scope: { permission: "read", spaceIds: "*", denyHardDelete: true },
        }),
      });
      expect(tokRes.ok).toBe(true);
      const tokJson = (await tokRes.json()) as { readonly rawToken?: string };
      expect(typeof tokJson.rawToken).toBe("string");

      const stdin = new PassThrough();
      const lines: string[] = [];
      let stdoutBuf = "";
      stdin.end(
        [
          JSON.stringify({
            jsonrpc: "2.0",
            id: 1,
            method: "initialize",
            params: {
              protocolVersion: "2025-03-26",
              capabilities: {},
              clientInfo: { name: "cli-test", version: "1.0" },
            },
          }),
          JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} }),
          JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }),
        ].join("\n") + "\n",
      );

      const exitCode = await runCli(
        ["mcp", "--url", baseUrl, "--token", tokJson.rawToken!, "--workspace", nonWsWorkspaceDir],
        {
          env: { XDG_CONFIG_HOME: xdgDir },
          stdin,
          stdout: {
            write: (chunk) => {
              stdoutBuf += chunk;
              let idx = stdoutBuf.indexOf("\n");
              while (idx >= 0) {
                const line = stdoutBuf.slice(0, idx).trim();
                stdoutBuf = stdoutBuf.slice(idx + 1);
                if (line) lines.push(line);
                idx = stdoutBuf.indexOf("\n");
              }
            },
          },
        },
      );
      expect(exitCode).toBe(0);
      expect(lines.length).toBeGreaterThanOrEqual(2);
      const parsed = lines.map((l) => JSON.parse(l) as { id?: number; error?: unknown; result?: Record<string, unknown> });
      const initResp = parsed.find((m) => m.id === 1);
      const listResp = parsed.find((m) => m.id === 2);
      expect(initResp?.error).toBeUndefined();
      expect(initResp?.result).toBeDefined();
      expect(listResp?.error).toBeUndefined();
      expect(Array.isArray(listResp?.result?.tools)).toBe(true);
    } finally {
      proc.kill("SIGTERM");
      await Promise.race([proc.exited, Bun.sleep(2000)]);
      if (proc.exitCode === null) proc.kill("SIGKILL");
      await proc.exited;
    }
  });
});
