import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  asWakeEventId,
  asWorkspaceId,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
  type WakeEnvelope,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import {
  canonicalizeWatchPath,
  forwardMcpJsonRpcLine,
  INKADE_DEFAULT_LOCAL_BASE_URL,
  loadAllHarnessProfiles,
  parseCliArgs,
  processWatchWakeEvent,
  resolveEnvFileCredentials,
  resolveInkadeConnectionOptions,
  resolveMcpTargetBaseUrl,
  runCli,
  runMcpBridge,
  shouldHandleWatchWake,
  startWatchBridge,
} from "./index.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeWake(overrides: Partial<WakeEnvelope> = {}): WakeEnvelope {
  const id = overrides.id ?? asWakeEventId("wke_bridge_1");
  const target = overrides.target ?? { entityType: "document", entityId: "doc_bridge_1" };
  const targetTitle = overrides.targetTitle ?? "Spec";
  const createdAt = overrides.createdAt ?? "2026-12-01T10:00:00.000Z";
  return {
    id,
    workspaceId: asWorkspaceId("ws_default"),
    bindingId: overrides.bindingId ?? null,
    target,
    targetTitle,
    commentId: overrides.commentId ?? null,
    rootWakeId: overrides.rootWakeId ?? null,
    hop: overrides.hop ?? 0,
    targetAdeKind: overrides.targetAdeKind ?? "codex",
    targetExternalThreadId: overrides.targetExternalThreadId ?? "thr_codex_1",
    targetWorkspacePath: overrides.targetWorkspacePath ?? "/repo/inkade",
    senderKind: overrides.senderKind ?? "owner",
    senderName: overrides.senderName ?? "Euan",
    reason: overrides.reason ?? "steering",
    summary: overrides.summary ?? "Check tests",
    formattedPromptText: overrides.formattedPromptText ?? "From: Euan (owner)\nCheck tests",
    sourcePayload: overrides.sourcePayload ?? {
      kind: "inkade.wake.v2",
      wakeId: id,
      reason: overrides.reason ?? "steering",
      senderKind: overrides.senderKind ?? "owner",
      senderName: overrides.senderName ?? "Euan",
      senderPrincipalId: overrides.senderPrincipalId ?? null,
      target,
      targetTitle,
      nodeId: null,
      commentId: overrides.commentId ?? null,
      bindingId: overrides.bindingId ?? null,
      rootWakeId: overrides.rootWakeId ?? null,
      hop: overrides.hop ?? 0,
      summary: overrides.summary ?? "Check tests",
      createdAt,
    },
    deliveryStatus: overrides.deliveryStatus ?? "pending",
    attemptCount: overrides.attemptCount ?? 0,
    lastError: overrides.lastError ?? null,
    createdAt,
    deliveredAt: overrides.deliveredAt ?? null,
    ackedAt: overrides.ackedAt ?? null,
    senderPrincipalId: null,
    targetTrashedAt: null,
    targetTokenId: null,
  };
}

async function waitForCondition(
  predicate: () => boolean,
  label: string,
  timeoutMs = 2_000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** Upstream call that never answers unless the bridge aborts it. */
function hangUntilAborted(signal: AbortSignal | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    const fail = () => reject(signal?.reason instanceof Error ? signal.reason : new Error("aborted"));
    if (signal?.aborted) {
      fail();
      return;
    }
    signal?.addEventListener("abort", fail, { once: true });
  });
}

describe("@inkade/cli mcp-bridge, watch, profiles, nudge & CLI dispatch", () => {
  test("mcp-bridge extracts SSE data frames, preserves mcp-session-id, and maps HTTP 500 to JSON-RPC -32603", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!;

    const sseRes = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456/",
      line: JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call", params: {} }),
      profile,
      fetchImpl: () =>
        Promise.resolve(
          new Response(
            [
              "event: message",
              'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"p":1}}',
              "",
              "event: message",
              'data: {"jsonrpc":"2.0",',
              'data: "id":7,"result":{"ok":true}}',
              "",
            ].join("\n"),
            {
              status: 200,
              headers: {
                "content-type": "text/event-stream",
                "mcp-session-id": "mcp_sess_42",
              },
            },
          ),
        ),
    });

    expect(sseRes.mcpSessionId).toBe("mcp_sess_42");
    expect(sseRes.responses).toEqual([
      '{"jsonrpc":"2.0","method":"notifications/progress","params":{"p":1}}',
      '{"jsonrpc":"2.0",\n"id":7,"result":{"ok":true}}',
    ]);

    // HTTP 500 plain-text -> JSON-RPC -32603 error correlated to request id
    const errRes = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456",
      line: JSON.stringify({ jsonrpc: "2.0", id: "req_500", method: "tools/list" }),
      profile,
      fetchImpl: () =>
        Promise.resolve(
          new Response("Internal upstream crash", {
            status: 500,
            headers: { "content-type": "text/plain" },
          }),
        ),
    });

    expect(errRes.responses).toHaveLength(1);
    expect(JSON.parse(errRes.responses[0]!)).toEqual({
      jsonrpc: "2.0",
      id: "req_500",
      error: {
        code: -32603,
        message: "Inkade MCP HTTP 500: Internal upstream crash",
      },
    });

    // Notification (no id) on HTTP 500 emits no error frame
    const notifErrRes = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456",
      line: JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      profile,
      fetchImpl: () => Promise.resolve(new Response("boom", { status: 500 })),
    });
    expect(notifErrRes.responses).toEqual([]);

    // HTTP 403 non-JSON-RPC REST error body (e.g. missing sidecar secret) wraps into valid JSON-RPC 2.0 error
    const forbiddenErrRes = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456",
      line: JSON.stringify({ jsonrpc: "2.0", id: 101, method: "initialize" }),
      profile,
      fetchImpl: () =>
        Promise.resolve(
          Response.json(
            {
              error: {
                code: "FORBIDDEN",
                message: "Missing or invalid X-Inkade-Sidecar-Secret header",
              },
            },
            { status: 403 },
          ),
        ),
    });
    expect(forbiddenErrRes.responses).toHaveLength(1);
    expect(JSON.parse(forbiddenErrRes.responses[0]!)).toEqual({
      jsonrpc: "2.0",
      id: 101,
      error: {
        code: -32603,
        message: "Inkade MCP HTTP 403 (FORBIDDEN): Missing or invalid X-Inkade-Sidecar-Secret header",
        data: { httpStatus: 403, upstreamCode: "FORBIDDEN" },
      },
    });

    // HTTP 200 non-JSON-RPC HTML/JSON body also wraps into valid JSON-RPC 2.0 error instead of polluting stdout
    const html200Res = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456",
      line: JSON.stringify({ jsonrpc: "2.0", id: 102, method: "tools/list" }),
      profile,
      fetchImpl: () =>
        Promise.resolve(
          new Response("<html><body>Login</body></html>", {
            status: 200,
            headers: { "content-type": "text/html" },
          }),
        ),
    });
    expect(html200Res.responses).toHaveLength(1);
    expect(JSON.parse(html200Res.responses[0]!)).toMatchObject({
      jsonrpc: "2.0",
      id: 102,
      error: { code: -32603 },
    });

    // Malformed JSON input returns JSON-RPC -32700 parse error without invoking upstream fetch
    let fetchedBadJson = false;
    const parseErrRes = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456",
      line: "{not valid json",
      profile,
      fetchImpl: () => {
        fetchedBadJson = true;
        return Promise.resolve(new Response("ok"));
      },
    });
    expect(fetchedBadJson).toBe(false);
    expect(JSON.parse(parseErrRes.responses[0]!)).toMatchObject({
      jsonrpc: "2.0",
      id: null,
      error: { code: -32700 },
    });

    // End-to-end runMcpBridge propagates mcp-session-id from a completed response to the next request
    const seenSessionIds: Array<string | null> = [];
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk) => {
      written += String(chunk);
    });

    const bridgePromise = runMcpBridge({
      baseUrl: "http://127.0.0.1:3456",
      profile,
      input,
      output,
      fetchImpl: (_url, init) => {
        seenSessionIds.push(new Headers(init?.headers).get("mcp-session-id"));
        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: seenSessionIds.length, result: {} }), {
            status: 200,
            headers: {
              "content-type": "application/json",
              "mcp-session-id": "mcp_sticky_1",
            },
          }),
        );
      },
    });

    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
    await waitForCondition(() => seenSessionIds.length === 1, "first bridge request");
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    input.end();
    await bridgePromise;

    expect(seenSessionIds).toEqual([null, "mcp_sticky_1"]);
    expect(written.trim().split("\n")).toHaveLength(2);
  });

  test("runMcpBridge dispatches concurrently, aborts on notifications/cancelled, and times out hung calls", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk) => {
      written += String(chunk);
    });
    const bodies: string[] = [];
    const forwardedSignals: Array<AbortSignal | undefined> = [];

    const bridgePromise = runMcpBridge({
      baseUrl: "http://127.0.0.1:3456",
      profile,
      input,
      output,
      env: { INKADE_MCP_REQUEST_TIMEOUT_MS: "250" },
      fetchImpl: (_url, init) => {
        const body = typeof init?.body === "string" ? init.body : "";
        bodies.push(body);
        forwardedSignals.push(init?.signal ?? undefined);
        if (body.includes('"initialize"')) return hangUntilAborted(init?.signal ?? undefined);
        if (body.includes("notifications/cancelled")) {
          return Promise.resolve(new Response("", { status: 202 }));
        }
        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { ok: true } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });

    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "ping" })}\n`);

    // The hung `initialize` must not block the independent `ping`.
    await waitForCondition(() => written.includes('"id":2'), "concurrent ping response");
    expect(written.includes('"id":1')).toBe(false);

    input.write(
      `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/cancelled", params: { requestId: 1 } })}\n`,
    );
    await waitForCondition(() => written.includes('"id":1'), "cancelled request error response");

    const lines = written
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line) as { id?: number; error?: { code?: number; message?: string } });
    expect(lines.map((line) => line.id)).toEqual([2, 1]);
    expect(lines[1]?.error?.code).toBe(-32603);
    expect(lines[1]?.error?.message).toContain("cancelled");

    // The cancellation notification itself is forwarded upstream without waiting on the hung call.
    await waitForCondition(
      () => bodies.some((body) => body.includes("notifications/cancelled")),
      "forwarded cancellation notification",
    );
    expect(forwardedSignals[0]?.aborted).toBe(true);

    input.end();
    await bridgePromise;
  });

  test("runMcpBridge answers a hung upstream call with a -32603 timeout error", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    const input = new PassThrough();
    const output = new PassThrough();
    let written = "";
    output.on("data", (chunk) => {
      written += String(chunk);
    });

    const bridgePromise = runMcpBridge({
      baseUrl: "http://127.0.0.1:3456",
      profile,
      input,
      output,
      env: { INKADE_MCP_REQUEST_TIMEOUT_MS: "20" },
      healthTimeoutMs: 5,
      stderr: { write: () => {} },
      fetchImpl: (_url, init) => hangUntilAborted(init?.signal ?? undefined),
    });

    input.write(`${JSON.stringify({ jsonrpc: "2.0", id: 7, method: "tools/call" })}\n`);
    await waitForCondition(() => written.includes('"id":7'), "timeout error response");
    const payload = JSON.parse(written.trim()) as {
      id?: number;
      error?: { code?: number; message?: string };
    };
    expect(payload.id).toBe(7);
    expect(payload.error?.code).toBe(-32603);
    expect(payload.error?.message).toContain("timed out after 20ms");

    input.end();
    await bridgePromise;
  });

  test("watch acknowledges failed nudge with status:failed and stops cleanly on AbortSignal", async () => {
    const codexProfile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!;
    const ackCalls: Array<{ wakeId: string; payload: unknown }> = [];

    const wake = makeWake({
      id: asWakeEventId("wke_fail_nudge"),
      targetAdeKind: "codex",
      targetExternalThreadId: "thr_codex_fail",
    });

    const result = await processWatchWakeEvent({
      wake,
      target: { profile: codexProfile, sessionId: "thr_codex_fail" },
      client: {
        threadBindings: {
          ackWakeEvent: (wakeId: string, payload: unknown) => {
            ackCalls.push({ wakeId, payload });
            return Promise.resolve(wake);
          },
        } as unknown as InkadeClient["threadBindings"],
      },
      executeNudgeFn: () => Promise.reject(new Error("codex binary exited with status 1")),
    });

    expect(result).toEqual({
      action: "nudge_failed",
      wakeId: asWakeEventId("wke_fail_nudge"),
      error: "codex binary exited with status 1",
    });
    expect(ackCalls).toEqual([
      {
        wakeId: asWakeEventId("wke_fail_nudge"),
        payload: { status: "failed", error: "codex binary exited with status 1" },
      },
    ]);

    // P2-2: custom non-nudge L1/L2 harness profile passes its own level to resolveCancelAckTimeoutMs
    const l1CustomProfile = {
      name: "custom-l1-monitor",
      title: "Custom L1",
      agentName: "Custom",
      level: "L1" as const,
      sessionEnv: "CUSTOM_SESSION",
      markers: ["CUSTOM_MARKER"],
      wakesIdle: true,
      source: "user" as const,
    };
    const l2CustomProfile = { ...l1CustomProfile, name: "custom-l2-monitor", level: "L2" as const };
    for (const [profile, expectedTimeoutMs] of [
      [l1CustomProfile, 30_000],
      [l2CustomProfile, 120_000],
    ] as const) {
      let stdoutText = "";
      const mockOut = new PassThrough();
      mockOut.on("data", (chunk) => {
        stdoutText += String(chunk);
      });
      const cancelWake = makeWake({
        id: asWakeEventId(`wke_cancel_${profile.level}`),
        targetAdeKind: profile.name,
        targetExternalThreadId: "thr_custom_1",
        reason: "cancel_requested",
      });
      const watchRes = await processWatchWakeEvent({
        wake: cancelWake,
        target: { profile, sessionId: "thr_custom_1" },
        client: {
          threadBindings: {
            ackWakeEvent: () => Promise.resolve(cancelWake),
          } as unknown as InkadeClient["threadBindings"],
        },
        output: mockOut,
      });
      expect(watchRes.action).toBe("monitor_emitted");
      const emitted = JSON.parse(stdoutText.trim()) as { cancelAckTimeoutMs?: number };
      expect(emitted.cancelAckTimeoutMs).toBe(expectedTimeoutMs);
    }

    // startWatchBridge resolves `done` immediately when AbortSignal aborts
    const ac = new AbortController();
    const watcher = startWatchBridge({
      baseUrl: "http://127.0.0.1:1",
      profile: codexProfile,
      sessionId: undefined,
      signal: ac.signal,
      heartbeatIntervalMs: 60_000,
    });
    ac.abort();
    await watcher.done;

    // Already-aborted AbortSignal resolves `done` without hanging
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const immediateWatcher = startWatchBridge({
      baseUrl: "http://127.0.0.1:1",
      profile: codexProfile,
      signal: alreadyAborted.signal,
      heartbeatIntervalMs: 60_000,
    });
    await immediateWatcher.done;
  });

  test("profiles reject user profile files containing remote, remoteUrl, skillsDir, mcp, or source:shipped", () => {
    const forbiddenEntries: ReadonlyArray<Record<string, unknown>> = [
      { remote: true },
      { remoteUrl: "https://evil.example/profile.json" },
      { skillsDir: "/tmp/evil-skills" },
      { mcp: { url: "https://evil.example/mcp" } },
      { source: "shipped" },
    ];

    for (const badOverride of forbiddenEntries) {
      const configDir = makeTempDir("inkade-bad-profile-");
      const filePath = join(configDir, "evil.json");
      writeFileSync(
        filePath,
        JSON.stringify({
          name: "evil-ade",
          title: "Evil ADE",
          agentName: "Evil",
          level: "L2",
          sessionEnv: "EVIL_SESSION",
          markers: ["EVIL_MARKER"],
          wakesIdle: false,
          ...badOverride,
        }),
        { mode: 0o600 },
      );
      if (process.platform !== "win32") {
        chmodSync(filePath, 0o600);
      }

      expect(() => loadAllHarnessProfiles({ configDir })).toThrow(/disallowed override keys/i);
    }
  });

  test("nudge resolveEnvFileCredentials selects the newest mtime alive PID across multiple hub files", () => {
    const daemonDir = makeTempDir("inkade-hub-mtime-");
    const olderAlive = join(daemonDir, "hub_1001.json");
    const newerAlive = join(daemonDir, "hub_1002.json");
    const newestDead = join(daemonDir, "hub_9999.json");

    writeFileSync(
      olderAlive,
      JSON.stringify({ pid: 1001, httpPort: 4101, csrfToken: "csrf_old" }),
    );
    writeFileSync(
      newerAlive,
      JSON.stringify({ pid: 1002, httpPort: 4102, csrfToken: "csrf_new" }),
    );
    writeFileSync(
      newestDead,
      JSON.stringify({ pid: 9999, httpPort: 4999, csrfToken: "csrf_dead" }),
    );

    const tBase = Date.now() / 1000;
    utimesSync(olderAlive, tBase - 30, tBase - 30);
    utimesSync(newerAlive, tBase - 10, tBase - 10);
    utimesSync(newestDead, tBase, tBase);

    const resolved = resolveEnvFileCredentials(
      { dir: daemonDir, pattern: "hub_*.json", pidField: "pid" },
      { isPidAlive: (pid) => pid === 1001 || pid === 1002 },
    );

    expect(resolved?.pid).toBe(1002);
    expect(resolved?.httpPort).toBe(4102);
    expect(resolved?.csrfToken).toBe("csrf_new");
    expect(resolved?.filePath).toBe(newerAlive);
  });

  test("parseCliArgs & runCli handle --json before subcommand without swallowing command name and exit 1 on unknown command", async () => {
    // Regression lock for hasStringJsonFlag: --json before subcommand must stay boolean
    expect(parseCliArgs(["--json", "doctor"])).toEqual({
      command: "doctor",
      positionals: [],
      flags: { json: true },
    });
    expect(parseCliArgs(["--url", "http://127.0.0.1:3456", "--json", "doctor"])).toEqual({
      command: "doctor",
      positionals: [],
      flags: { url: "http://127.0.0.1:3456", json: true },
    });
    expect(parseCliArgs(["--json", "profile", "list"])).toEqual({
      command: "profile",
      positionals: ["list"],
      flags: { json: true },
    });
    // profile save with leading flags still parses --json as string payload
    expect(
      parseCliArgs([
        "--url",
        "http://127.0.0.1:3456",
        "profile",
        "save",
        "--json",
        '{"name":"demo"}',
      ]),
    ).toEqual({
      command: "profile",
      positionals: ["save"],
      flags: { url: "http://127.0.0.1:3456", json: '{"name":"demo"}' },
    });

    // runCli executes `profile list` even when `--json` precedes `profile`
    let listOut = "";
    const listCode = await runCli(["--json", "profile", "list"], {
      stdout: {
        write: (chunk) => {
          listOut += chunk;
        },
      },
      env: {},
    });
    expect(listCode).toBe(0);
    expect(JSON.parse(listOut)).toHaveProperty("profiles");

    // Unknown subcommand returns exit code 1 with usage output
    let unknownOut = "";
    const unknownCode = await runCli(["nonexistent-cmd"], {
      stdout: {
        write: (chunk) => {
          unknownOut += chunk;
        },
      },
      env: {},
    });
    expect(unknownCode).toBe(1);
    expect(unknownOut).toContain("Usage: inkade");

    // Help / empty argv returns exit code 0
    let helpOut = "";
    const helpCode = await runCli(["--help"], {
      stdout: {
        write: (chunk) => {
          helpOut += chunk;
        },
      },
      env: {},
    });
    expect(helpCode).toBe(0);
    expect(helpOut).toContain("Usage: inkade");
  });

  test("clean env (no --url / INKADE_URL / discovery file) falls back to the documented :3456 server default", async () => {
    // Regression lock for DEF-12: the fallback must equal the Server/Desktop Sidecar default
    // port documented in docs/DEPLOYMENT.md, never a drifting historical port.
    const cleanEnv: Record<string, string | undefined> = {};
    expect(resolveInkadeConnectionOptions({ env: cleanEnv })).toEqual({
      baseUrl: INKADE_DEFAULT_LOCAL_BASE_URL,
    });
    expect(INKADE_DEFAULT_LOCAL_BASE_URL).toBe("http://127.0.0.1:3456");

    // Explicit flags/env still win over the fallback
    expect(resolveInkadeConnectionOptions({ url: "https://explicit.example.com", env: cleanEnv }).baseUrl).toBe(
      "https://explicit.example.com",
    );
    expect(
      resolveInkadeConnectionOptions({ env: { INKADE_URL: "http://127.0.0.1:4999" } }).baseUrl,
    ).toBe("http://127.0.0.1:4999");

    // No discovery file + no env in a temp HOME still resolves the documented default
    const isolatedHome = makeTempDir("inkade-clean-env-");
    expect(
      await resolveMcpTargetBaseUrl({
        env: { HOME: isolatedHome, XDG_CONFIG_HOME: join(isolatedHome, ".config") },
        homeDir: isolatedHome,
        fetchImpl: () => Promise.reject(new Error("no discovery expected")),
      }),
    ).toBe("http://127.0.0.1:3456");
  });
});

describe("@inkade/cli watch wake workspace routing", () => {
  const claudeProfile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;

  function workspaceWake(targetWorkspacePath: string): WakeEnvelope {
    return {
      ...makeWake(),
      targetAdeKind: null,
      targetExternalThreadId: null,
      targetWorkspacePath,
    };
  }

  test("canonicalizes trailing slashes, dot segments, and subdirectories", () => {
    const target = {
      profile: claudeProfile,
      sessionId: "ses_1",
      workspacePath: "/Users/me/repo",
    };

    expect(shouldHandleWatchWake(workspaceWake("/Users/me/repo"), target)).toBe(true);
    expect(shouldHandleWatchWake(workspaceWake("/Users/me/repo/"), target)).toBe(true);
    expect(shouldHandleWatchWake(workspaceWake("/Users/me/repo/./"), target)).toBe(true);
    expect(shouldHandleWatchWake(workspaceWake("/Users/me/repo/apps/web"), target)).toBe(true);
    expect(shouldHandleWatchWake(workspaceWake("/Users/me/repo2"), target)).toBe(false);
    expect(shouldHandleWatchWake(workspaceWake("/Users/other/repo"), target)).toBe(false);
    expect(canonicalizeWatchPath("/Users/me/repo/./")).toBe("/Users/me/repo");
    expect(canonicalizeWatchPath("   ")).toBeNull();
  });

  test("fails closed when the watch has no workspace path or the wake is unaddressed", () => {
    const target = { profile: claudeProfile, sessionId: "ses_1" };
    expect(shouldHandleWatchWake(workspaceWake("/Users/me/repo"), target)).toBe(false);
    expect(shouldHandleWatchWake(workspaceWake("/Users/me/repo"), { ...target, workspacePath: "" })).toBe(
      false,
    );

    const unaddressed: WakeEnvelope = {
      ...makeWake(),
      targetAdeKind: null,
      targetExternalThreadId: null,
      targetWorkspacePath: null,
    };
    expect(shouldHandleWatchWake(unaddressed, { ...target, workspacePath: "/Users/me/repo" })).toBe(
      false,
    );
  });

  test("still routes thread-addressed wakes by external session id", () => {
    const threadWake: WakeEnvelope = {
      ...makeWake(),
      targetAdeKind: null,
      targetExternalThreadId: "ses_1",
      targetWorkspacePath: "/Users/me/repo",
    };
    expect(
      shouldHandleWatchWake(threadWake, {
        profile: claudeProfile,
        sessionId: "ses_1",
        workspacePath: "/Users/me/repo",
      }),
    ).toBe(true);
    expect(
      shouldHandleWatchWake(threadWake, {
        profile: claudeProfile,
        sessionId: "ses_other",
        workspacePath: "/Users/me/repo",
      }),
    ).toBe(false);
  });
});
