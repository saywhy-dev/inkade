import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import type { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { asUserId, asWorkspaceId, resolveScopeForWorkspaceRole } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createInkadeClient,
  createTimeoutError,
  DEFAULT_SSE_CONNECT_TIMEOUT_MS,
  DEFAULT_SSE_IDLE_TIMEOUT_MS,
  isAbortError,
  isTimeoutError,
  isUnknownWriteOutcome,
  subscribeInkadeEvents,
} from "@inkade/sdk";
import { createInkadeEmbedHost } from "@inkade/sdk/embed";
import { Hono } from "hono";
import { createInkadeApp } from "../app.ts";
import { EmbedTicketManager } from "../auth/embed-ticket.ts";
import { createAiSseTerminalTracker, streamAiModelText } from "../lib/ai-stream.ts";
import { safeFetchExternal } from "../lib/ssrf-fetch.ts";
import { createInkadeMcpHttpHandler } from "../mcp/http-handler.ts";
import { SseHub } from "../realtime/sse-hub.ts";
import { registerRealtimeRoutes } from "../routes/v1/realtime.ts";
import { createChatLanguageModel } from "../services/ai-provider-factory.ts";
import type { InkadeAppEnv, Principal } from "../types.ts";

export const SERVER_MCP_CLI_4_PROBE_ID = "server-mcp-cli-4" as const;

interface CliHookProbeResult {
  readonly control: boolean;
  readonly checks: Readonly<Record<string, boolean>>;
}

interface HttpTestServer {
  readonly baseUrl: string;
  readonly close: () => Promise<void>;
}

const REPO_ROOT = resolve(import.meta.dirname, "../../../..");

async function startHttpServer(
  handler: http.RequestListener,
): Promise<HttpTestServer> {
  const sockets = new Set<Socket>();
  const server = http.createServer(handler);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  await new Promise<void>((resolveListen, rejectListen) => {
    server.once("error", rejectListen);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("probe server failed to bind TCP port");
  }
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () =>
      new Promise<void>((resolveClose) => {
        for (const socket of sockets) socket.destroy();
        sockets.clear();
        server.close(() => resolveClose());
        server.closeAllConnections?.();
      }),
  };
}

async function runCliHookSubprocess(args: readonly string[], options?: {
  readonly stdinText?: string | undefined;
  readonly keepStdinOpen?: boolean | undefined;
  readonly timeoutMs?: number | undefined;
}): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly elapsedMs: number;
}> {
  const startedAt = Date.now();
  const proc = Bun.spawn(
    [process.execPath, "packages/cli/src/index.ts", "hook", ...args],
    {
      cwd: REPO_ROOT,
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
      env: { ...process.env },
    },
  );
  const timer = setTimeout(() => {
    proc.kill();
  }, options?.timeoutMs ?? 5_000);
  try {
    if (options?.stdinText) {
      void proc.stdin.write(options.stdinText);
      await proc.stdin.flush();
    }
    if (!options?.keepStdinOpen) {
      await proc.stdin.end();
    }
    const [stdout, stderr, exitCode] = await Promise.all([
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
      proc.exited,
    ]);
    return {
      exitCode,
      stdout,
      stderr,
      elapsedMs: Date.now() - startedAt,
    };
  } finally {
    clearTimeout(timer);
    if (options?.keepStdinOpen) {
      try {
        await proc.stdin.end();
      } catch {
        // Pipe may already be closed by child exit.
      }
    }
  }
}

async function runSubprocessCheck(
  cmd: readonly string[],
  timeoutMs = 15_000,
): Promise<boolean> {
  const proc = Bun.spawn([...cmd], {
    cwd: REPO_ROOT,
    stdout: "ignore",
    stderr: "ignore",
    env: { ...process.env },
  });
  const timer = setTimeout(() => proc.kill(), timeoutMs);
  try {
    return (await proc.exited) === 0;
  } finally {
    clearTimeout(timer);
  }
}

function makeProbeWake(id: string) {
  const createdAt = "2026-12-20T00:00:00.000Z";
  return {
    id,
    workspaceId: "ws_default",
    bindingId: null,
    target: { entityType: "document", entityId: "doc_probe_1" },
    targetTitle: "Probe",
    commentId: null,
    rootWakeId: null,
    hop: 0,
    targetAdeKind: "claude-code",
    targetExternalThreadId: "sess_ctrl",
    targetWorkspacePath: "/repo",
    senderKind: "owner",
    senderName: "Owner",
    reason: "steering",
    summary: "Probe wake",
    formattedPromptText: "Probe wake prompt",
    sourcePayload: {
      kind: "inkade.wake.v2",
      wakeId: id,
      reason: "steering",
      senderKind: "owner",
      senderName: "Owner",
      target: { entityType: "document", entityId: "doc_probe_1" },
      targetTitle: "Probe",
      commentId: null,
      rootWakeId: null,
      hop: 0,
      summary: "Probe wake",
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

async function verifyHookControl(): Promise<boolean> {
  let heartbeatSeen = false;
  let ackSeen = false;
  const wake = makeProbeWake("wke_probe_ctrl");
  const server = await startHttpServer((req, res) => {
    const url = typeof req.url === "string" ? req.url : "";
    req.resume();
    req.on("end", () => {
      res.writeHead(200, { "content-type": "application/json" });
      if (url.includes("/sessions/heartbeat")) {
        heartbeatSeen = true;
        res.end(JSON.stringify({ session: { id: "bgs_1", status: "online" } }));
        return;
      }
      if (url.includes("/wake/poll")) {
        res.end(JSON.stringify({ wakes: [wake] }));
        return;
      }
      if (url.includes("/wake/wke_probe_ctrl/ack")) {
        ackSeen = true;
        res.end(JSON.stringify({ wake: { ...wake, deliveryStatus: "acked" } }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    });
  });
  try {
    const out = await runCliHookSubprocess(
      ["Stop", "--harness", "claude-code", "--url", server.baseUrl, "--session", "sess_ctrl"],
      { stdinText: JSON.stringify({ session_id: "sess_ctrl", cwd: "/repo" }) },
    );
    return (
      out.exitCode === 0 &&
      heartbeatSeen &&
      ackSeen &&
      out.stdout.includes("Probe wake prompt")
    );
  } finally {
    await server.close();
  }
}

async function verifyServerMcpCli4(): Promise<CliHookProbeResult> {
  const control = await verifyHookControl();
  if (!control) {
    return { control: false, checks: {} };
  }

  const headerHang = await startHttpServer(() => {
    // Intentionally never respond.
  });
  const bodyHang = await startHttpServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write("{");
  });
  try {
    const hangHeadersRun = await runCliHookSubprocess(
      ["Stop", "--harness", "claude-code", "--url", headerHang.baseUrl, "--session", "s1", "--timeout", "300"],
      { stdinText: JSON.stringify({ session_id: "s1" }) },
    );
    const hangBodyRun = await runCliHookSubprocess(
      ["Stop", "--harness", "claude-code", "--url", bodyHang.baseUrl, "--session", "s1", "--timeout", "300"],
      { stdinText: JSON.stringify({ session_id: "s1" }) },
    );
    const hookTimesOutOnHangingServer =
      hangHeadersRun.elapsedMs < 1_500 && hangBodyRun.elapsedMs < 1_500;

    const openStdinRun = await runCliHookSubprocess(
      ["SessionStart", "--harness", "claude-code", "--url", headerHang.baseUrl, "--timeout", "250"],
      { keepStdinOpen: true },
    );
    const stdinUnitOk = await runSubprocessCheck([
      process.execPath,
      "test",
      "packages/cli/src/hook.test.ts",
      "-t",
      "never-EOF PassThrough stdin",
    ]);
    const hookReleasesResourcesAndStdin =
      openStdinRun.exitCode === 0 && openStdinRun.elapsedMs < 1_500 && stdinUnitOk;

    let nonCritStdoutOk = false;
    try {
      const parsed: unknown = JSON.parse(hangHeadersRun.stdout.trim());
      nonCritStdoutOk = typeof parsed === "object" && parsed !== null && Object.keys(parsed).length === 0;
    } catch {
      nonCritStdoutOk = false;
    }
    let nonCritDiagOk = false;
    try {
      const parsedDiag: unknown = JSON.parse(hangHeadersRun.stderr.trim());
      const diag =
        parsedDiag && typeof parsedDiag === "object" && !Array.isArray(parsedDiag)
          ? (parsedDiag as Record<string, unknown>)
          : {};
      nonCritDiagOk = diag.event === "inkade.hook.degraded" && diag.critical === false;
    } catch {
      nonCritDiagOk = false;
    }
    const criticalRun = await runCliHookSubprocess(
      ["Stop", "--harness", "claude-code", "--url", headerHang.baseUrl, "--session", "s1", "--timeout", "250", "--critical"],
      { stdinText: JSON.stringify({ session_id: "s1" }) },
    );
    const hookNonCriticalExitsZeroWithEmptyOutput =
      hangHeadersRun.exitCode === 0 &&
      nonCritStdoutOk &&
      nonCritDiagOk &&
      criticalRun.exitCode === 124;

    const unknownErrOk = isUnknownWriteOutcome(createTimeoutError("write timeout", { outcomeMayBeUnknown: true }));
    const unknownUnitOk = await runSubprocessCheck([
      process.execPath,
      "test",
      "packages/cli/src/hook.test.ts",
      "-t",
      "timeout_unknown",
    ]);
    const writeTimeoutReportedUnknownNotSuccess = unknownErrOk && unknownUnitOk;

    return {
      control: true,
      checks: {
        hookTimesOutOnHangingServer,
        hookReleasesResourcesAndStdin,
        hookNonCriticalExitsZeroWithEmptyOutput,
        writeTimeoutReportedUnknownNotSuccess,
      },
    };
  } finally {
    await Promise.all([headerHang.close(), bodyHang.close()]);
  }
}

async function checkSdkRequestAndBodyDeadline(): Promise<boolean> {
  const headerHang = await startHttpServer(() => {});
  const bodyHang = await startHttpServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.write("{");
  });
  try {
    const headerClient = createInkadeClient({ baseUrl: headerHang.baseUrl, requestTimeoutMs: 60 });
    const headerErr = await headerClient.tasks
      .create({ spaceId: DEFAULT_SPACE_IDS.research, title: "Timeout" })
      .catch((e: unknown) => e);
    const bodyClient = createInkadeClient({ baseUrl: bodyHang.baseUrl, requestTimeoutMs: 60 });
    const bodyErr = await bodyClient.bootstrap.health().catch((e: unknown) => e);
    return (
      isTimeoutError(headerErr) &&
      isUnknownWriteOutcome(headerErr) &&
      isTimeoutError(bodyErr)
    );
  } finally {
    await Promise.all([headerHang.close(), bodyHang.close()]);
  }
}

async function checkSseConnectIdleAndAbortBounded(): Promise<boolean> {
  const defaultsOk =
    DEFAULT_SSE_CONNECT_TIMEOUT_MS === 15_000 && DEFAULT_SSE_IDLE_TIMEOUT_MS === 60_000;
  let connectErr: unknown;
  const connectSub = subscribeInkadeEvents(
    {
      baseUrl: "http://127.0.0.1:1",
      connectTimeoutMs: 30,
      initialRetryDelayMs: 500,
      fetch: (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            rej(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
    },
    { onEvent: () => {}, onError: (err) => { connectErr ??= err; } },
  );
  await Bun.sleep(90);
  connectSub.unsubscribe();

  const externalAc = new AbortController();
  let externalAborted = false;
  let externalErrored = false;
  const extSub = subscribeInkadeEvents(
    {
      baseUrl: "http://127.0.0.1:1",
      signal: externalAc.signal,
      fetch: (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_res, rej) => {
          init?.signal?.addEventListener("abort", () => {
            externalAborted = true;
            rej(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
    },
    { onEvent: () => {}, onError: () => { externalErrored = true; } },
  );
  await Bun.sleep(10);
  externalAc.abort();
  await Bun.sleep(15);
  extSub.unsubscribe();

  let relayAborted = false;
  const relayErrors: unknown[] = [];
  const host = createInkadeEmbedHost(null, {
    hostId: "probe-host",
    serverBaseUrl: "http://127.0.0.1:1",
    embedSessionId: "esid_probe",
    relayTimeoutMs: 5_000,
    fetch: (_input: string | URL | Request, init?: RequestInit) =>
      new Promise<Response>((_res, rej) => {
        init?.signal?.addEventListener("abort", () => {
          relayAborted = true;
          rej(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
        });
      }),
    onRelayError: (err) => relayErrors.push(err),
  });
  host.destroy();
  await Bun.sleep(15);

  return (
    defaultsOk &&
    isTimeoutError(connectErr) &&
    externalAborted &&
    !externalErrored &&
    relayAborted &&
    relayErrors.some((err) => isAbortError(err))
  );
}

async function checkSsrfAndAiStreamBounded(): Promise<boolean> {
  const dnsErr = await safeFetchExternal("https://hung-dns.example/feed", {
    timeoutMs: 40,
    resolveDns: () => new Promise<readonly string[]>(() => {}),
  }).catch((e: unknown) => e);

  let hops = 0;
  const redirErr = await safeFetchExternal("https://hop.example/0", {
    timeoutMs: 90,
    maxRedirects: 5,
    resolveDns: () => Promise.resolve(["93.184.216.34"]),
    fetchFn: (_url, init) => {
      hops += 1;
      return new Promise<Response>((res, rej) => {
        const t = setTimeout(() => {
          res(new Response(null, { status: 302, headers: { location: `https://hop.example/${hops}` } }));
        }, 45);
        init?.signal?.addEventListener("abort", () => {
          clearTimeout(t);
          rej(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
        });
      });
    },
  }).catch((e: unknown) => e);

  const ac = new AbortController();
  let added = 0;
  let removed = 0;
  const origAdd = ac.signal.addEventListener.bind(ac.signal);
  const origRemove = ac.signal.removeEventListener.bind(ac.signal);
  ac.signal.addEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) => {
    if (type === "abort") added += 1;
    origAdd(type, listener, options);
  };
  ac.signal.removeEventListener = (
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | EventListenerOptions,
  ) => {
    if (type === "abort") removed += 1;
    origRemove(type, listener, options);
  };
  const tracker = createAiSseTerminalTracker();
  const res = await tracker.wrapFetch(() =>
    Promise.resolve(
      new Response("data: ok\n\ndata: [DONE]\n\n", {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      }),
    ),
  )("https://ai.example.test/v1", { signal: ac.signal });
  await res.text();
  await Bun.sleep(10);

  const stallTracker = createAiSseTerminalTracker();
  const encoder = new TextEncoder();
  const model = createChatLanguageModel({
    provider: "openai",
    baseUrl: "https://ai.example.test/v1",
    model: "mock-model",
    apiKey: "sk-probe",
    fetchFn: stallTracker.wrapFetch(() =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(ctrl) {
              ctrl.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ id: "p1", choices: [{ index: 0, delta: { content: "hi" } }] })}\n\n`,
                ),
              );
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      ),
    ),
  });
  let sawIdleTimeout = false;
  for await (const item of streamAiModelText({
    model,
    system: "",
    prompt: "hi",
    temperature: 0.1,
    generationTimeoutMs: 5_000,
    idleTimeoutMs: 60,
    sseTerminalTracker: stallTracker,
  })) {
    if (item.type === "error" && item.timeoutKind === "idle") {
      sawIdleTimeout = true;
    }
  }

  return (
    isTimeoutError(dnsErr) &&
    isTimeoutError(redirErr) &&
    hops < 5 &&
    added === 1 &&
    removed === 1 &&
    sawIdleTimeout
  );
}

async function checkRealtimeAndMcpCleanup(): Promise<boolean> {
  const workspaceId = asWorkspaceId("ws_default");
  const hub = new SseHub({
    spaces: { listSpaces: () => Promise.resolve([]) },
    sendTimeoutMs: 40,
  });
  let slowRevoked = false;
  hub.subscribe({
    id: "sub_slow_probe",
    workspaceId,
    userId: asUserId("usr_slow"),
    resolveScope: () => Promise.resolve(resolveScopeForWorkspaceRole("owner")),
    send: () => new Promise<void>(() => {}),
    onRevoked: () => {
      slowRevoked = true;
    },
  });
  hub.publish({
    type: "sync.poke",
    workspaceId,
    spaceId: null,
    actorType: "human",
    payload: { syncSeq: 1, syncEpoch: "probe", reason: "sync_push" },
  });
  await Bun.sleep(90);

  const dir = mkdtempSync(join(tmpdir(), "inkade-probe-rt-"));
  try {
    const dataDir = join(dir, "app");
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    const instance = createInkadeApp({
      dbPath: join(dataDir, "probe.sqlite"),
      dataDir,
      localAutoAuth: true,
      seedMode: "structure_only",
      authSecret: randomUUID(),
      basePath: "",
    });
    try {
      await instance.ready;
      const owner: Principal = {
        kind: "user",
        userId: asUserId("usr_local_owner"),
        workspaceId,
        workspaceRole: "owner",
        scope: resolveScopeForWorkspaceRole("owner"),
        actorType: "human",
        actorId: asUserId("usr_local_owner"),
      };
      const router = new Hono<InkadeAppEnv>();
      router.use("*", async (c, next) => {
        c.set("principal", owner);
        await next();
      });
      registerRealtimeRoutes(router, {
        sseHub: instance.sseHub,
        kernel: instance.kernel,
        services: instance.services,
      });

      const rtReq = new Request("http://inkade.test/events");
      let rtAdded = 0;
      let rtRemoved = 0;
      const origRtAdd = rtReq.signal.addEventListener.bind(rtReq.signal);
      const origRtRemove = rtReq.signal.removeEventListener.bind(rtReq.signal);
      rtReq.signal.addEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => {
        if (type === "abort") rtAdded += 1;
        origRtAdd(type, listener, options);
      };
      rtReq.signal.removeEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
      ) => {
        if (type === "abort") rtRemoved += 1;
        origRtRemove(type, listener, options);
      };
      const sseRes = await router.request(rtReq);
      const reader = sseRes.body?.getReader();
      await reader?.read();
      await reader?.cancel();
      await Bun.sleep(20);
      const rtCleaned = rtAdded === 1 && rtRemoved === 1 && !instance.sseHub.hasActiveListeners();

      const mcpHandler = createInkadeMcpHttpHandler({
        kernel: instance.kernel,
        services: instance.services,
        sseHub: instance.sseHub,
        embedTickets: new EmbedTicketManager(),
        configuredBasePath: "",
        readRequestBody: async (req) => new Uint8Array(await req.arrayBuffer()),
        maxJsonBodyBytes: 1024 * 1024,
      });
      const mcpReq = new Request("http://inkade.test/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      });
      let mcpAdded = 0;
      let mcpRemoved = 0;
      const origMcpAdd = mcpReq.signal.addEventListener.bind(mcpReq.signal);
      const origMcpRemove = mcpReq.signal.removeEventListener.bind(mcpReq.signal);
      mcpReq.signal.addEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | AddEventListenerOptions,
      ) => {
        if (type === "abort") mcpAdded += 1;
        origMcpAdd(type, listener, options);
      };
      mcpReq.signal.removeEventListener = (
        type: string,
        listener: EventListenerOrEventListenerObject,
        options?: boolean | EventListenerOptions,
      ) => {
        if (type === "abort") mcpRemoved += 1;
        origMcpRemove(type, listener, options);
      };
      const mcpApp = new Hono<InkadeAppEnv>();
      mcpApp.use("*", async (c, next) => {
        c.set("principal", owner);
        await next();
      });
      mcpApp.post("/mcp", mcpHandler);
      const mcpRes = await mcpApp.request(mcpReq);
      const mcpCleaned = mcpRes.status === 200 && mcpAdded === 1 && mcpRemoved === 1;
      return slowRevoked && rtCleaned && mcpCleaned;
    } finally {
      await instance.shutdown();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function checkClipperNestedFetchBounded(): Promise<boolean> {
  const imageMirrorUnitOk = await runSubprocessCheck([
    process.execPath,
    "test",
    "apps/clipper/src/core/image-mirror.test.ts",
    "apps/clipper/src/core/local-probe.test.ts",
  ]);
  if (!imageMirrorUnitOk) return false;

  // Execute proxy-fetch and interpreter directly in a disposable child script so apps/server
  // retains zero cross-app static imports under .dependency-cruiser.cjs.
  const dir = mkdtempSync(join(tmpdir(), "inkade-clipper-probe-"));
  try {
    const scriptPath = join(dir, "check-clipper.ts");
    const proxyPath = resolve(REPO_ROOT, "apps/clipper/src/background/handlers/proxy-fetch.ts");
    const interpPath = resolve(REPO_ROOT, "apps/clipper/src/core/interpreter.ts");
    writeFileSync(
      scriptPath,
      [
        `import { handleProxyFetchMessage } from ${JSON.stringify(proxyPath)};`,
        `import { runAiPrompt } from ${JSON.stringify(interpPath)};`,
        `let bodyCancelled = false;`,
        `let responses = 0;`,
        `const prevFetch = globalThis.fetch;`,
        `globalThis.fetch = (() => Promise.resolve(new Response(new ReadableStream({ cancel() { bodyCancelled = true; } }), { status: 302, headers: { location: "http://127.0.0.1/" } }))) as typeof fetch;`,
        `const proxyResult = await new Promise((resolve) => {`,
        `  handleProxyFetchMessage({ type: "INKADE_PROXY_FETCH", url: "https://example.com/redir" }, (res) => { responses += 1; resolve(res); });`,
        `});`,
        `globalThis.fetch = prevFetch;`,
        `const ac = new AbortController();`,
        `let aiSignalAborted = false;`,
        `const aiPromise = runAiPrompt({ enabled: true, kind: "openai-compatible", baseUrl: "https://api.example.test/v1", model: "m", apiKey: "k" }, {`,
        `  prompt: "p",`,
        `  article: { title: "t", url: "https://example.com", markdown: "m" },`,
        `  signal: ac.signal,`,
        `  fetchFn: (_u, init) => new Promise((_r, rej) => { init?.signal?.addEventListener("abort", () => { aiSignalAborted = true; rej(init.signal?.reason ?? new Error("aborted")); }); }),`,
        `});`,
        `ac.abort();`,
        `const aiFailed = await aiPromise.then(() => false, () => true);`,
        `const ok = bodyCancelled && responses === 1 && (proxyResult as { statusText?: string }).statusText === "REDIRECT_BLOCKED" && aiSignalAborted && aiFailed;`,
        `process.exit(ok ? 0 : 1);`,
      ].join("\n"),
    );
    return await runSubprocessCheck([process.execPath, "run", scriptPath], 10_000);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export async function verifyCliHookTimeoutAndTransport(): Promise<{
  readonly serverMcpCli4: CliHookProbeResult;
  readonly r10Transport: CliHookProbeResult;
}> {
  const serverMcpCli4 = await verifyServerMcpCli4();

  const controlServer = await startHttpServer((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  });
  let r10Control = false;
  try {
    const client = createInkadeClient({ baseUrl: controlServer.baseUrl, requestTimeoutMs: 2_000 });
    const health = await client.bootstrap.health();
    r10Control = health.ok === true;
  } finally {
    await controlServer.close();
  }

  if (!r10Control) {
    return {
      serverMcpCli4,
      r10Transport: { control: false, checks: {} },
    };
  }

  const [
    sdkRequestAndBodyDeadline,
    sseConnectIdleAndAbortBounded,
    ssrfAndAiStreamBounded,
    realtimeAndMcpCleanup,
    clipperNestedFetchBounded,
  ] = await Promise.all([
    checkSdkRequestAndBodyDeadline(),
    checkSseConnectIdleAndAbortBounded(),
    checkSsrfAndAiStreamBounded(),
    checkRealtimeAndMcpCleanup(),
    checkClipperNestedFetchBounded(),
  ]);

  return {
    serverMcpCli4,
    r10Transport: {
      control: true,
      checks: {
        sdkRequestAndBodyDeadline,
        sseConnectIdleAndAbortBounded,
        ssrfAndAiStreamBounded,
        realtimeAndMcpCleanup,
        clipperNestedFetchBounded,
      },
    },
  };
}

if (import.meta.main) {
  const watchdog = setTimeout(() => process.exit(124), 60_000);
  try {
    const report = await verifyCliHookTimeoutAndTransport();
    console.log(JSON.stringify(report, null, 2));
    const allOk =
      report.serverMcpCli4.control &&
      Object.values(report.serverMcpCli4.checks).every(Boolean) &&
      report.r10Transport.control &&
      Object.values(report.r10Transport.checks).every(Boolean);
    process.exitCode = allOk ? 0 : 1;
  } finally {
    clearTimeout(watchdog);
  }
}
