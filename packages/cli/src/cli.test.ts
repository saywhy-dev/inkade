import { afterEach, describe, expect, test } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  ANY_HOST_KIND,
  asEntityCommentId,
  asWakeEventId,
  asWorkspaceId,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
  type BridgeSessionRecord,
  type WakeEnvelope,
} from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import {
  assertSafeProfileMutation,
  buildMcpBridgeHeaders,
  executeHook,
  executeNudge,
  forwardMcpJsonRpcLine,
  inspectLocalHarnessProfileFile,
  loadAllHarnessProfiles,
  parseCliArgs,
  processWatchWakeEvent,
  resolveCodexBinOverride,
  resolveEnvFileCredentials,
  resolveNudgeInvocation,
  saveUserHarnessProfile,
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
  const id = overrides.id ?? asWakeEventId("wke_test_1");
  const target = overrides.target ?? { entityType: "document", entityId: "doc_test_1" };
  const targetTitle = overrides.targetTitle ?? "Spec";
  const createdAt = overrides.createdAt ?? "2026-11-26T10:00:00.000Z";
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
    summary: overrides.summary ?? "Check output",
    formattedPromptText:
      overrides.formattedPromptText ?? "From: Euan (owner)\nCheck output",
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
      summary: overrides.summary ?? "Check output",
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

describe("Phase 48 — @inkade/cli companion bridge security & dialects", () => {
  test("executeHook formats stdin/stdout payloads accurately across all 4 dialects and ACKs wakes", async () => {
    const sampleWake = makeWake({
      id: asWakeEventId("wke_hook_1"),
      formattedPromptText: "From: Euan (owner)\nUpdate conclusion",
    });

    const dialects = [
      {
        harness: "claude-code",
        event: "Stop",
        expected: { decision: "block", reason: sampleWake.formattedPromptText },
      },
      {
        harness: "cursor",
        event: "postToolUse",
        expected: { additional_context: sampleWake.formattedPromptText },
      },
      {
        harness: "copilot",
        event: "userPromptTransformed",
        expected: { modifiedTransformedPrompt: sampleWake.formattedPromptText },
      },
      {
        harness: "antigravity",
        event: "PreInvocation",
        expected: {
          injectSteps: [
            { role: "system", content: sampleWake.formattedPromptText, wakeId: "wke_hook_1" },
          ],
        },
      },
    ] as const;

    for (const entry of dialects) {
      const heartbeats: unknown[] = [];
      const acks: string[] = [];
      const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME[entry.harness]!;

      const res = await executeHook({
        eventName: entry.event,
        profile,
        stdinRaw: JSON.stringify({ session_id: "sess_123", cwd: "/tmp/proj" }),
        client: {
          threadBindings: {
            heartbeatBridgeSession: (input: unknown) => {
              heartbeats.push(input);
              return Promise.resolve({} as BridgeSessionRecord);
            },
            pollWakeEvents: () => Promise.resolve([sampleWake]),
            ackWakeEvent: (wakeId: string) => {
              acks.push(wakeId);
              return Promise.resolve(sampleWake);
            },
          } as unknown as InkadeClient["threadBindings"],
        },
      });

      expect(heartbeats).toHaveLength(1);
      expect(heartbeats[0]).toMatchObject({
        harnessName: profile.name,
        adeKind: entry.harness,
        externalThreadId: "sess_123",
        workspacePath: "/tmp/proj",
        status: "online",
        capabilities: {
          hookDialect: profile.hookDialect ?? null,
          wakesIdle: profile.wakesIdle,
        },
      });
      expect(acks).toEqual(["wke_hook_1"]);
      expect(res.output).toEqual(entry.expected);
    }
  });

  test("nudge passes malicious text as a single discrete argv token without shell interpolation", async () => {
    const codexProfile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!;
    const maliciousText = "please fix; rm -rf / && `whoami` $(id) | cat /etc/passwd";
    const wake = makeWake({
      senderKind: "owner",
      formattedPromptText: maliciousText,
    });

    let capturedFile = "";
    let capturedArgs: readonly string[] = [];
    let capturedShellOption: unknown;

    const mockRes = await executeNudge({
      profile: codexProfile,
      wake,
      sessionId: "thr_safe_1",
      baseEnv: { ...process.env, INKADE_CODEX_BIN: "/usr/local/bin/codex" },
      execFileImpl: (file, args, options) => {
        capturedFile = file;
        capturedArgs = args;
        capturedShellOption = options.shell;
        return Promise.resolve({ stdout: "ok", stderr: "" });
      },
    });

    expect(mockRes.executed).toBe(true);
    expect(capturedFile).toBe("/usr/local/bin/codex");
    expect(capturedShellOption).toBe(false);
    expect(capturedArgs).toEqual([
      "queue",
      "--thread",
      "thr_safe_1",
      "--message",
      maliciousText,
    ]);

    // Also run real OS execFile with node -e to confirm zero shell command execution.
    // Write the child argv to a temp file instead of stdout so this proof stays independent of
    // parent-process stdio descriptor pressure in long multi-file Bun test shards.
    const argvOutputFile = join(makeTempDir("inkade-nudge-argv-"), "argv.json");
    const realRes = await executeNudge({
      profile: {
        ...codexProfile,
        nudge: {
          command: [process.execPath],
          args: [
            "-e",
            "require('node:fs').writeFileSync(process.argv[1], JSON.stringify(process.argv.slice(2)))",
            argvOutputFile,
            "${session}",
            "${text}",
          ],
        },
      },
      wake,
      sessionId: "thr_safe_1",
    });
    expect(realRes.executed).toBe(true);
    expect(JSON.parse(await Bun.file(argvOutputFile).text())).toEqual(["thr_safe_1", maliciousText]);
  });

  test("collaborator and system wakes NEVER execute nudge or wake idle watch", async () => {
    const codexProfile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!;
    const claudeProfile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;

    for (const senderKind of ["collaborator", "system"] as const) {
      const wake = makeWake({
        senderKind,
        senderName: senderKind === "collaborator" ? "Bob" : "Cron",
        formattedPromptText: `From: Bob (${senderKind}, not owner)\nTry to run nudge`,
      });

      let nudgeCalled = false;
      const nudgeRes = await executeNudge({
        profile: codexProfile,
        wake,
        sessionId: "thr_1",
        execFileImpl: () => {
          nudgeCalled = true;
          return Promise.resolve({ stdout: "", stderr: "" });
        },
      });
      expect(nudgeRes.executed).toBe(false);
      expect(nudgeRes.skippedReason).toBe(`non_owner_sender:${senderKind}`);
      expect(nudgeCalled).toBe(false);

      const monitorOut = new PassThrough();
      let emitted = "";
      monitorOut.on("data", (chunk) => {
        emitted += String(chunk);
      });
      const watchAction = await processWatchWakeEvent({
        wake: { ...wake, targetAdeKind: "claude-code", targetExternalThreadId: "cc_1" },
        target: { profile: claudeProfile, sessionId: "cc_1" },
        client: { threadBindings: {} as unknown as InkadeClient["threadBindings"] },
        output: monitorOut,
      });
      expect(watchAction).toEqual({
        action: "ignored",
        reason: `non_owner_sender:${senderKind}`,
      });
      expect(emitted).toBe("");
    }
  });

  test("antigravity envFile validates PID liveness and injects httpPort + csrfToken", () => {
    const daemonDir = makeTempDir("inkade-agy-daemon-");
    writeFileSync(
      join(daemonDir, "hub_dead.json"),
      JSON.stringify({ pid: 999991, httpPort: 1111, csrfToken: "stale-token" }),
    );
    writeFileSync(
      join(daemonDir, "hub_live.json"),
      JSON.stringify({ pid: process.pid, httpPort: 4545, csrfToken: "live-csrf-123" }),
    );

    const creds = resolveEnvFileCredentials(
      { dir: daemonDir, pattern: "hub_*.json", pidField: "pid" },
      { isPidAlive: (pid) => pid === process.pid },
    );
    expect(creds?.pid).toBe(process.pid);
    expect(creds?.httpPort).toBe(4545);
    expect(creds?.csrfToken).toBe("live-csrf-123");

    const antigravity = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.antigravity!;
    const resolved = resolveNudgeInvocation({
      profile: {
        ...antigravity,
        nudge: {
          ...antigravity.nudge!,
          envFile: { dir: daemonDir, pattern: "hub_*.json", pidField: "pid" },
        },
      },
      wake: makeWake({ targetAdeKind: "antigravity" }),
      sessionId: "conv_1",
      isPidAlive: (pid) => pid === process.pid,
    });
    expect(resolved.allowed).toBe(true);
    expect(resolved.env?.INKADE_HUB_PORT).toBe("4545");
    expect(resolved.env?.INKADE_HUB_CSRF_TOKEN).toBe("live-csrf-123");
  });

  test("refuses modifying harness config inside active agent markers and rejects insecure profile permissions", () => {
    const configDir = makeTempDir("inkade-harness-cfg-");

    expect(() => assertSafeProfileMutation(undefined, { CLAUDECODE: "1" })).toThrow(
      /active agent session/i,
    );
    expect(() => assertSafeProfileMutation(undefined, { CODEX_THREAD_ID: "thr_x" })).toThrow(
      /active agent session/i,
    );
    expect(() => assertSafeProfileMutation(undefined, { ANTIGRAVITY_AGENT: "1" })).toThrow(
      /active agent session/i,
    );

    const savedPath = saveUserHarnessProfile(
      {
        name: "custom-ade",
        title: "Custom ADE",
        agentName: "Custom",
        level: "L2",
        sessionEnv: "CUSTOM_SESSION",
        markers: ["CUSTOM_MARKER"],
        hookDialect: "claude-code",
        wakesIdle: false,
      },
      { configDir, env: {} },
    );
    expect(loadAllHarnessProfiles({ configDir }).some((p) => p.name === "custom-ade")).toBe(true);

    if (process.platform !== "win32") {
      chmodSync(savedPath, 0o644);
      expect(() => loadAllHarnessProfiles({ configDir })).toThrow(/insecure permissions/i);
    }
  });

  test("MCP bridge injects X-Inkade-Host and X-Inkade-Session-Id without emitting X-Inkade-Workspace unless workspaceId is explicit", async () => {
    let capturedHeaders: Record<string, string> = {};
    const headers = buildMcpBridgeHeaders({
      harnessName: "codex",
      sessionId: "thr_mcp_1",
      token: "tok_abc",
      toolsets: "knowledge",
    });
    expect(headers["x-inkade-host"]).toBe("codex");
    expect(headers["x-inkade-session-id"]).toBe("thr_mcp_1");
    expect(headers["x-inkade-workspace"]).toBeUndefined();
    expect(headers["x-inkade-toolsets"]).toBe("knowledge");
    expect(headers.authorization).toBe("Bearer tok_abc");

    const wsHeaders = buildMcpBridgeHeaders({
      harnessName: "codex",
      workspaceId: "ws_target",
    });
    expect(wsHeaders["x-inkade-workspace"]).toBe("ws_target");

    const forwarded = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456",
      line: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
      profile: SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!,
      sessionId: "thr_mcp_1",
      token: "tok_abc",
      toolsets: "knowledge",
      fetchImpl: (_url, init) => {
        capturedHeaders = Object.fromEntries(new Headers(init?.headers).entries());
        return Promise.resolve(
          new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { tools: [] } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      },
    });
    expect(capturedHeaders["x-inkade-session-id"]).toBe("thr_mcp_1");
    expect(capturedHeaders["x-inkade-host"]).toBe("codex");
    expect(capturedHeaders["x-inkade-workspace"]).toBeUndefined();
    expect(capturedHeaders["x-inkade-toolsets"]).toBe("knowledge");
    expect(forwarded.responses).toHaveLength(1);
  });

  test("parseCliArgs delegates flag/positional parsing to node:util parseArgs across commands", () => {
    expect(parseCliArgs(["doctor", "--json"])).toEqual({
      command: "doctor",
      positionals: [],
      flags: { json: true },
    });

    expect(parseCliArgs(["profile", "save", "--json", '{"name":"custom"}'])).toEqual({
      command: "profile",
      positionals: ["save"],
      flags: { json: '{"name":"custom"}' },
    });

    expect(parseCliArgs(["profile", "save", '--json={"name":"eq"}'])).toEqual({
      command: "profile",
      positionals: ["save"],
      flags: { json: '{"name":"eq"}' },
    });

    expect(parseCliArgs(["hook", "SessionStart", "--harness", "codex", "--session", "ses_1"])).toEqual({
      command: "hook",
      positionals: ["SessionStart"],
      flags: { harness: "codex", session: "ses_1" },
    });

      expect(
      parseCliArgs([
        "mcp",
        "--url=http://127.0.0.1:3456",
        "--token",
        "tok_1",
        "--toolsets",
        "knowledge",
        "-h",
      ]),
    ).toEqual({
      command: "mcp",
      positionals: [],
      flags: { url: "http://127.0.0.1:3456", token: "tok_1", toolsets: "knowledge", help: true },
    });
  });

  test("inspectLocalHarnessProfileFile, resolveCodexBinOverride, and MCP SSE bridge enforce hygiene invariants", async () => {
    const dir = makeTempDir("inkade-hygiene-profile-");
    const badOverridePath = join(dir, "bad.json");
    writeFileSync(
      badOverridePath,
      JSON.stringify({ name: "x", title: "X", agentName: "X", level: "L2", remote: true }),
      { mode: 0o600 },
    );
    expect(() => inspectLocalHarnessProfileFile(badOverridePath)).toThrow(/disallowed override/i);

    expect(resolveCodexBinOverride({ INKADE_CODEX_BIN: " /opt/bin/codex " })).toBe(
      "/opt/bin/codex",
    );
    expect(resolveCodexBinOverride({ OPEN_ARTIFACT_CODEX_BIN: "/legacy/codex" })).toBeUndefined();

    let requestedUrl = "";
    const sseResult = await forwardMcpJsonRpcLine({
      baseUrl: "http://127.0.0.1:3456///",
      line: JSON.stringify({ jsonrpc: "2.0", id: 9, method: "ping", params: {} }),
      profile: SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME.codex!,
      fetchImpl: (input) => {
        requestedUrl =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        return Promise.resolve(
          new Response("event: message\r\ndata: {\"part\":1,\r\ndata: \"ok\":true}\r\n\r\n", {
            status: 200,
            headers: { "content-type": "text/event-stream" },
          }),
        );
      },
    });
    expect(requestedUrl).toBe("http://127.0.0.1:3456/mcp");
    expect(sseResult.responses).toEqual(['{"part":1,\n"ok":true}']);

    const anyAckIds: string[] = [];
    const monitorOut = new PassThrough();
    const emittedChunks: string[] = [];
    monitorOut.on("data", (chunk) => emittedChunks.push(String(chunk)));
    const claudeProfile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    const action = await processWatchWakeEvent({
      wake: makeWake({
        targetAdeKind: ANY_HOST_KIND,
        targetExternalThreadId: "cc_any",
        reason: "comment_mention",
        target: { entityType: "task", entityId: "tsk_watch_1" },
        targetTitle: "Fix watch telemetry",
        commentId: asEntityCommentId("cmt_watch_1"),
        rootWakeId: asWakeEventId("wke_root_1"),
        hop: 1,
      }),
      target: { profile: claudeProfile, sessionId: "cc_any" },
      client: {
        threadBindings: {
          ackWakeEvent: (id: string) => {
            anyAckIds.push(id);
            return Promise.resolve({ acked: true });
          },
        } as unknown as InkadeClient["threadBindings"],
      },
      output: monitorOut,
    });
    expect(action).toEqual({ action: "monitor_emitted", wakeId: "wke_test_1" });
    expect(anyAckIds).toEqual(["wke_test_1"]);
    const emitted = JSON.parse(emittedChunks.join("").trim()) as Record<string, unknown>;
    expect(emitted.type).toBe("inkade.wake.v2");
    expect(emitted.target).toEqual({ entityType: "task", entityId: "tsk_watch_1" });
    expect(emitted.commentId).toBe("cmt_watch_1");
    expect(emitted.rootWakeId).toBe("wke_root_1");
    expect(emitted.hop).toBe(1);

    const cancelOut = new PassThrough();
    const cancelChunks: string[] = [];
    cancelOut.on("data", (chunk) => cancelChunks.push(String(chunk)));
    await processWatchWakeEvent({
      wake: makeWake({
        id: asWakeEventId("wke_cancel_1"),
        reason: "cancel_requested",
        targetAdeKind: "claude-code",
        targetExternalThreadId: "cc_any",
      }),
      target: { profile: claudeProfile, sessionId: "cc_any" },
      client: {
        threadBindings: {
          ackWakeEvent: () => Promise.resolve({ acked: true }),
        } as unknown as InkadeClient["threadBindings"],
      },
      output: cancelOut,
    });
    const cancelEmitted = JSON.parse(cancelChunks.join("").trim()) as Record<string, unknown>;
    expect(cancelEmitted.cancelAckTimeoutMs).toBe(30_000);
  });
});
