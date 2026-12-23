import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import {
  asWakeEventId,
  asWorkspaceId,
  SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME,
  type WakeEnvelope,
} from "@inkade/core";
import { createTimeoutError, isUnknownWriteOutcome, type InkadeClient } from "@inkade/sdk";
import {
  clampHookTimeoutMs,
  DEFAULT_HOOK_TIMEOUT_MS,
  executeHook,
  HOOK_STDIN_TIMEOUT_MS,
  runHookCommand,
} from "./hook.ts";
import { runCli } from "./index.ts";
import { discoverLocalSidecarServer } from "./local-discovery.ts";

const serverClosers: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (serverClosers.length > 0) {
    const close = serverClosers.pop()!;
    await close();
  }
});

async function startHangingServer(mode: "headers" | "body"): Promise<string> {
  const sockets = new Set<Socket>();
  const server = http.createServer((_req, res) => {
    if (mode === "headers") {
      // Intentionally never respond.
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.write("{");
    // Intentionally stall the body forever.
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  serverClosers.push(async () => {
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
      server.closeAllConnections?.();
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("hanging server failed to bind");
  return `http://127.0.0.1:${addr.port}`;
}

function makeWake(id = "wke_hook_timeout_1"): WakeEnvelope {
  const wakeId = asWakeEventId(id);
  const createdAt = "2026-12-20T00:00:00.000Z";
  return {
    id: wakeId,
    workspaceId: asWorkspaceId("ws_default"),
    bindingId: null,
    target: { entityType: "document", entityId: "doc_1" },
    targetTitle: "Spec",
    commentId: null,
    rootWakeId: null,
    hop: 0,
    senderPrincipalId: null,
    targetTrashedAt: null,
    targetAdeKind: "claude-code",
    targetExternalThreadId: "sess_1",
    targetWorkspacePath: "/repo",
    targetTokenId: null,
    senderKind: "owner",
    senderName: "Owner",
    reason: "steering",
    summary: "Check",
    formattedPromptText: "Check status",
    sourcePayload: {
      kind: "inkade.wake.v2",
      wakeId,
      reason: "steering",
      senderKind: "owner",
      senderName: "Owner",
      senderPrincipalId: null,
      target: { entityType: "document", entityId: "doc_1" },
      targetTitle: "Spec",
      nodeId: null,
      commentId: null,
      bindingId: null,
      rootWakeId: null,
      hop: 0,
      summary: "Check",
      createdAt,
    },
    deliveryStatus: "pending",
    attemptCount: 0,
    lastError: null,
    createdAt,
    deliveredAt: null,
    ackedAt: null,
  };
}

describe("@inkade/cli hook timeout, stdin cleanup, and unknown write outcomes", () => {
  test("clampHookTimeoutMs defaults to 3000ms and clamps to [200, 30000]", () => {
    expect(DEFAULT_HOOK_TIMEOUT_MS).toBe(3_000);
    expect(HOOK_STDIN_TIMEOUT_MS).toBe(500);
    expect(clampHookTimeoutMs(undefined)).toBe(3_000);
    expect(clampHookTimeoutMs("not-a-number")).toBe(3_000);
    expect(clampHookTimeoutMs(50)).toBe(200);
    expect(clampHookTimeoutMs("100")).toBe(200);
    expect(clampHookTimeoutMs(99_999)).toBe(30_000);
    expect(clampHookTimeoutMs("1234.9")).toBe(1_234);
  });

  test("runHookCommand times out on hanging headers and hanging body in <1500ms and exits 0 non-critical / 124 critical", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    for (const mode of ["headers", "body"] as const) {
      const baseUrl = await startHangingServer(mode);
      const stdoutChunks: string[] = [];
      const stderrChunks: string[] = [];
      const input = new PassThrough();
      input.end(JSON.stringify({ session_id: "sess_hang", cwd: "/repo" }));

      const startedAt = Date.now();
      const nonCritical = await runHookCommand({
        eventName: "Stop",
        profile,
        baseUrl,
        input,
        output: { write: (chunk: string) => { stdoutChunks.push(chunk); return true; } } as unknown as NodeJS.WritableStream,
        stderr: { write: (chunk: string) => { stderrChunks.push(chunk); return true; } },
        timeoutMs: 300,
        critical: false,
      });
      const elapsedMs = Date.now() - startedAt;

      expect(elapsedMs).toBeLessThan(1_500);
      expect(nonCritical.status).toBe("degraded");
      expect(nonCritical.degradedReason).toBe("timeout");
      expect(nonCritical.heartbeatStatus).toBe("timeout_unknown");
      expect(nonCritical.exitCode).toBe(0);
      expect(JSON.parse(stdoutChunks.join("").trim())).toEqual({});
      const diag = JSON.parse(stderrChunks.join("").trim()) as Record<string, unknown>;
      expect(diag).toMatchObject({
        event: "inkade.hook.degraded",
        reason: "timeout",
        critical: false,
        heartbeatStatus: "timeout_unknown",
      });

      const critOut: string[] = [];
      const critErr: string[] = [];
      const critInput = new PassThrough();
      critInput.end(JSON.stringify({ session_id: "sess_crit" }));
      const critCode = await runCli(
        ["hook", "Stop", "--harness", "claude-code", "--url", baseUrl, "--timeout", "250", "--critical"],
        {
          stdin: critInput,
          stdout: { write: (chunk) => critOut.push(chunk) },
          stderr: { write: (chunk) => critErr.push(chunk) },
          env: {},
        },
      );
      expect(critCode).toBe(124);
      expect(critOut.join("")).toBe("");
      expect(JSON.parse(critErr.join("").trim())).toMatchObject({
        event: "inkade.hook.degraded",
        reason: "timeout",
        critical: true,
      });
    }
  });

  test("runHookCommand releases all listeners on a never-EOF PassThrough stdin with zero unhandled rejections", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    const baseUrl = await startHangingServer("headers");
    const stdin = new PassThrough();
    const stdoutChunks: string[] = [];
    const stderrChunks: string[] = [];
    const unhandled: unknown[] = [];
    const onUnhandled = (err: unknown) => unhandled.push(err);
    process.on("unhandledRejection", onUnhandled);
    try {
      const startedAt = Date.now();
      const res = await runHookCommand({
        eventName: "SessionStart",
        profile,
        baseUrl,
        input: stdin,
        output: { write: (chunk: string) => { stdoutChunks.push(chunk); return true; } } as unknown as NodeJS.WritableStream,
        stderr: { write: (chunk: string) => { stderrChunks.push(chunk); return true; } },
        timeoutMs: 250,
      });
      await Bun.sleep(30);
      expect(Date.now() - startedAt).toBeLessThan(1_500);
      expect(res.exitCode).toBe(0);
      expect(res.status).toBe("degraded");
      expect(stdin.listenerCount("data")).toBe(0);
      expect(stdin.listenerCount("end")).toBe(0);
      expect(stdin.listenerCount("close")).toBe(0);
      expect(stdin.listenerCount("error")).toBe(0);
      expect(unhandled).toEqual([]);
      expect(JSON.parse(stdoutChunks.join("").trim())).toEqual({});
    } finally {
      process.off("unhandledRejection", onUnhandled);
      stdin.destroy();
    }
  });

  test("executeHook reports heartbeat and ack timeouts as timeout_unknown and never retries or reports acked", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    const wake = makeWake("wke_ack_hang");
    let heartbeatCalls = 0;
    let ackCalls = 0;

    const timeoutErr = createTimeoutError("ack timed out", { outcomeMayBeUnknown: true });
    expect(isUnknownWriteOutcome(timeoutErr)).toBe(true);

    const res = await executeHook({
      eventName: "Stop",
      profile,
      stdinRaw: JSON.stringify({ session_id: "sess_1" }),
      timeoutMs: 250,
      client: {
        threadBindings: {
          heartbeatBridgeSession: () => {
            heartbeatCalls += 1;
            return Promise.reject(createTimeoutError("heartbeat timed out", { outcomeMayBeUnknown: true }));
          },
          pollWakeEvents: () => Promise.resolve([wake]),
          ackWakeEvent: () => {
            ackCalls += 1;
            return new Promise<WakeEnvelope>(() => {
              // Hang forever to verify executeHook bounds the ack and marks timeout_unknown.
            });
          },
        } as unknown as InkadeClient["threadBindings"],
      },
    });

    expect(heartbeatCalls).toBe(1);
    expect(ackCalls).toBe(1);
    expect(res.status).toBe("degraded");
    expect(res.heartbeatStatus).toBe("timeout_unknown");
    expect(res.ackOutcomes).toEqual([{ wakeId: "wke_ack_hang", status: "timeout_unknown" }]);
  });

  test("short internal budgets do not re-clamp upward to 200ms and discovery health probe aborts immediately on deadline", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    const baseUrl = await startHangingServer("headers");

    const execStart = Date.now();
    const execRes = await executeHook({
      eventName: "Stop",
      profile,
      stdinRaw: JSON.stringify({ session_id: "sess_short" }),
      timeoutMs: 60,
      client: {
        threadBindings: {
          heartbeatBridgeSession: () => new Promise<never>(() => {}),
          pollWakeEvents: () => Promise.resolve([]),
          ackWakeEvent: () => Promise.resolve(makeWake("unused")),
        } as unknown as InkadeClient["threadBindings"],
      },
    });
    expect(execRes.status).toBe("degraded");
    expect(execRes.degradedReason).toBe("timeout");
    expect(Date.now() - execStart).toBeLessThan(180);

    const shortInput = new PassThrough();
    shortInput.end(JSON.stringify({ session_id: "sess_short_cmd" }));
    const cmdStart = Date.now();
    const cmdRes = await runHookCommand({
      eventName: "Stop",
      profile,
      baseUrl,
      input: shortInput,
      output: { write: () => true } as unknown as NodeJS.WritableStream,
      stderr: { write: () => true },
      timeoutMs: 60,
    });
    expect(cmdRes.status).toBe("degraded");
    expect(cmdRes.degradedReason).toBe("timeout");
    expect(Date.now() - cmdStart).toBeLessThan(180);

    // Total wall-clock stays bounded when stdin consumes most of a 220ms budget (no re-clamp back to 200ms).
    const slowStdin = new PassThrough();
    const stdinTimer = setTimeout(() => {
      slowStdin.write(JSON.stringify({ session_id: "sess_budget" }));
      slowStdin.end();
    }, 150);
    try {
      const budgetStart = Date.now();
      const budgetRes = await runHookCommand({
        eventName: "Stop",
        profile,
        baseUrl,
        input: slowStdin,
        output: { write: () => true } as unknown as NodeJS.WritableStream,
        stderr: { write: () => true },
        timeoutMs: 220,
      });
      const budgetElapsed = Date.now() - budgetStart;
      expect(budgetRes.status).toBe("degraded");
      expect(budgetRes.degradedReason).toBe("timeout");
      expect(budgetElapsed).toBeLessThan(360);
    } finally {
      clearTimeout(stdinTimer);
      slowStdin.destroy();
    }

    // Discovery health probe receives and respects the hook total deadline AbortSignal immediately.
    const xdgDir = mkdtempSync(join(tmpdir(), "inkade-hook-disc-"));
    try {
      mkdirSync(join(xdgDir, "inkade"), { recursive: true });
      const discoveryPath = join(xdgDir, "inkade", "local-server.json");
      writeFileSync(
        discoveryPath,
        JSON.stringify({
          url: "http://127.0.0.1:43999",
          port: 43999,
          pid: process.pid,
          serverInstanceId: "srv_hang_disc",
          dataDir: join(xdgDir, "data"),
          updatedAt: "2026-12-20T00:00:00.000Z",
        }),
      );

      const seenSignals: AbortSignal[] = [];
      let abortedCount = 0;
      const hangFetch = (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
        const activeSignal = init?.signal ?? undefined;
        if (activeSignal) seenSignals.push(activeSignal);
        return new Promise<Response>((_resolve, reject) => {
          activeSignal?.addEventListener(
            "abort",
            () => {
              abortedCount += 1;
              reject(new Error("aborted"));
            },
            { once: true },
          );
        });
      };

      const directController = new AbortController();
      setTimeout(() => directController.abort(), 30);
      const directRes = await discoverLocalSidecarServer({
        discoveryPath,
        isPidAlive: () => true,
        fetchImpl: hangFetch,
        timeoutMs: 5_000,
        signal: directController.signal,
      });
      expect(directRes).toBeNull();
      expect(abortedCount).toBe(1);

      const discErr: string[] = [];
      const discOut: string[] = [];
      const discIn = new PassThrough();
      discIn.end("{}");
      const discStart = Date.now();
      const discCode = await runCli(["hook", "Stop", "--timeout", "200", "--critical"], {
        stdin: discIn,
        stdout: { write: (chunk) => discOut.push(chunk) },
        stderr: { write: (chunk) => discErr.push(chunk) },
        env: { XDG_CONFIG_HOME: xdgDir },
        discoveryPath,
        isPidAlive: () => true,
        fetchImpl: hangFetch,
      });
      expect(discCode).toBe(124);
      expect(Date.now() - discStart).toBeLessThan(600);
      expect(abortedCount).toBe(2);
      expect(seenSignals.at(-1)?.aborted).toBe(true);
      expect(discOut.join("")).toBe("");
      expect(JSON.parse(discErr.join("").trim())).toMatchObject({
        event: "inkade.hook.degraded",
        reason: "timeout",
        stage: "discovery",
        critical: true,
      });
    } finally {
      rmSync(xdgDir, { recursive: true, force: true });
    }
  });

  test("executeHook sends offline heartbeat and skips wake polling on SessionEnd", async () => {
    const profile = SHIPPED_HARNESS_WAKE_PROFILES_BY_NAME["claude-code"]!;
    const reportedStatuses: Array<string | undefined> = [];
    let pollCalls = 0;

    const res = await executeHook({
      eventName: "SessionEnd",
      profile,
      stdinRaw: JSON.stringify({ session_id: "sess_end_1" }),
      timeoutMs: 500,
      client: {
        threadBindings: {
          heartbeatBridgeSession: (input: { readonly status?: string }) => {
            reportedStatuses.push(input.status);
            return Promise.resolve({ status: input.status ?? "offline" });
          },
          pollWakeEvents: () => {
            pollCalls += 1;
            return Promise.resolve([]);
          },
          ackWakeEvent: () => Promise.resolve(makeWake("unused")),
        } as unknown as InkadeClient["threadBindings"],
      },
    });

    expect(res.status).toBe("ok");
    expect(res.heartbeatStatus).toBe("ok");
    expect(reportedStatuses).toEqual(["offline"]);
    expect(pollCalls).toBe(0);
  });
});
