import { afterEach, describe, expect, test } from "bun:test";
import { DEFAULT_WORKSPACE_ID } from "@inkade/db";
import { cleanupAllTestServers, startTestServer } from "../test/harness.ts";
import { createAiSseTerminalTracker, streamAiModelText } from "./ai-stream.ts";
import { createChatLanguageModel } from "../services/ai-provider-factory.ts";
import type { FetchFn } from "./ssrf-fetch.ts";

afterEach(cleanupAllTestServers);

interface StreamEvent {
  readonly event: string;
  readonly data: string;
}

async function readSseUntilTerminal(
  res: Response,
  timeoutMs: number,
): Promise<{ readonly events: StreamEvent[] }> {
  const events: StreamEvent[] = [];
  if (!res.body) return { events };
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const timer = setTimeout(() => {
    void reader.cancel().catch(() => undefined);
  }, timeoutMs);
  let buffer = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let sep = buffer.indexOf("\n\n");
      while (sep >= 0) {
        const frame = buffer.slice(0, sep);
        buffer = buffer.slice(sep + 2);
        sep = buffer.indexOf("\n\n");
        let event = "message";
        const dataLines: string[] = [];
        for (const line of frame.split("\n")) {
          if (line.startsWith("event:")) event = line.slice(6).trim();
          else if (line.startsWith("data:")) dataLines.push(line.slice(5).trim());
        }
        if (dataLines.length > 0) events.push({ event, data: dataLines.join("\n") });
        if (event === "error" || event === "done") return { events };
      }
    }
  } finally {
    clearTimeout(timer);
    await reader.cancel().catch(() => undefined);
  }
  return { events };
}

async function jsonRequest<T>(
  baseUrl: string,
  method: "POST" | "PUT",
  path: string,
  body: unknown,
): Promise<T> {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      "content-type": "application/json",
      "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${path} -> ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text) as T;
}

type MockMode = "half-cut" | "clean-done" | "stall";

function startAiMock(mode: MockMode): {
  readonly baseUrl: string;
  readonly stop: () => Promise<void>;
} {
  const encoder = new TextEncoder();
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch(req) {
      if (!req.url.endsWith("/chat/completions")) return Response.json({ ok: true });
      return new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            const delta = (content: string) =>
              `data: ${JSON.stringify({
                id: "chatcmpl-test",
                object: "chat.completion.chunk",
                created: Math.floor(Date.now() / 1000),
                model: "mock-model",
                choices: [{ index: 0, delta: { content }, finish_reason: null }],
              })}\n\n`;
            controller.enqueue(encoder.encode(delta("Partial ")));
            if (mode === "half-cut") {
              // Premature EOF without a terminal sentinel: no DONE, no finish_reason.
              controller.close();
              return;
            }
            controller.enqueue(encoder.encode(delta("answer.")));
            if (mode === "stall") return;
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
          },
        }),
        { status: 200, headers: { "content-type": "text/event-stream" } },
      );
    },
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}/v1`,
    stop: async () => {
      await server.stop(true);
    },
  };
}

async function configureMockAi(baseUrl: string, gatewayUrl: string): Promise<void> {
  await jsonRequest(baseUrl, "PUT", "/api/v1/ai/settings", {
    enabled: true,
    provider: "custom",
    baseUrl: gatewayUrl,
    model: "mock-model",
    apiKey: "test-key",
  });
}

async function ask(baseUrl: string): Promise<Response> {
  return fetch(`${baseUrl}/api/v1/ask`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
    },
    body: JSON.stringify({ question: "What shipped?", mode: "hybrid" }),
  });
}

async function createRewriteDocument(baseUrl: string): Promise<string> {
  const spaces = (await (
    await fetch(`${baseUrl}/api/v1/spaces`, {
      headers: { "x-inkade-workspace": DEFAULT_WORKSPACE_ID },
    })
  ).json()) as { spaces?: { id?: string }[] };
  const spaceId = spaces.spaces?.[0]?.id ?? "spc_inbox";
  const created = await jsonRequest<{ document?: { id?: string } }>(
    baseUrl,
    "POST",
    "/api/v1/documents",
    {
      spaceId,
      kind: "article",
      title: "SSE fixture",
      contentMarkdown: "# SSE fixture\n\nOffline sync shipped.",
    },
  );
  const id = created.document?.id;
  if (!id) throw new Error("rewrite fixture document was not created");
  return id;
}

function restoreEnv(name: string, previous: string | undefined): void {
  if (previous === undefined) delete process.env[name];
  else process.env[name] = previous;
}

describe("AI stream terminal contracts", () => {
  test("recognizes Anthropic's message_stop as a clean SSE terminal event", async () => {
    const tracker = createAiSseTerminalTracker();
    const body = new TextEncoder().encode(
      "event: message_delta\ndata: {\"delta\":{}}\n\nevent: message_stop\ndata: {\"type\":\"message_stop\"}\n\n",
    );
    const fetchFn = (() => Promise.resolve(new Response(body, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    }))) as never;
    const response = await tracker.wrapFetch(fetchFn)("http://127.0.0.1/mock", undefined);
    expect(await response.text()).toContain("message_stop");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(tracker.sawDone()).toBe(true);
  });

  test("reports a half-cut upstream SSE stream as an error, but keeps clean [DONE] compatibility", async () => {
    const halfCutMock = startAiMock("half-cut");
    const cleanMock = startAiMock("clean-done");
    const previousAllowPrivate = process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;
    process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = "true";
    try {
      const { baseUrl } = await startTestServer({
        prefix: "inkade-ai-stream-test-",
        enableBriefingScheduler: false,
      });

      await configureMockAi(baseUrl, halfCutMock.baseUrl);
      const halfCutAskEvents = (await readSseUntilTerminal(await ask(baseUrl), 10_000)).events;
      expect(halfCutAskEvents.some((e) => e.event === "error")).toBe(true);
      expect(halfCutAskEvents.some((e) => e.event === "done")).toBe(false);

      const documentId = await createRewriteDocument(baseUrl);
      const halfCutRewrite = await fetch(`${baseUrl}/api/v1/ai/rewrite/stream`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-inkade-workspace": DEFAULT_WORKSPACE_ID,
        },
        body: JSON.stringify({
          documentId,
          action: "polish",
          selectedText: "Offline sync shipped.",
        }),
      });
      const halfCutRewriteEvents = (await readSseUntilTerminal(halfCutRewrite, 10_000)).events;
      expect(halfCutRewriteEvents.some((e) => e.event === "error")).toBe(true);
      expect(halfCutRewriteEvents.some((e) => e.event === "done")).toBe(false);

      await configureMockAi(baseUrl, cleanMock.baseUrl);
      const cleanEvents = (await readSseUntilTerminal(await ask(baseUrl), 10_000)).events;
      expect(cleanEvents.some((e) => e.event === "done")).toBe(true);
      expect(cleanEvents.some((e) => e.event === "error")).toBe(false);
    } finally {
      await halfCutMock.stop();
      await cleanMock.stop();
      restoreEnv("INKADE_ALLOW_PRIVATE_AI_ENDPOINTS", previousAllowPrivate);
    }
  });

  test("enforces a generation timeout and flushes SSE headers before the first model delta", async () => {
    const mock = startAiMock("stall");
    const previousAllowPrivate = process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS;
    const previousTimeout = process.env.INKADE_AI_STREAM_GENERATION_TIMEOUT_MS;
    process.env.INKADE_ALLOW_PRIVATE_AI_ENDPOINTS = "true";
    process.env.INKADE_AI_STREAM_GENERATION_TIMEOUT_MS = "900";
    try {
      const { baseUrl } = await startTestServer({
        prefix: "inkade-ai-timeout-test-",
        enableBriefingScheduler: false,
      });
      await configureMockAi(baseUrl, mock.baseUrl);

      const startedAt = Date.now();
      const response = await ask(baseUrl);
      const headersMs = Date.now() - startedAt;
      expect(headersMs).toBeLessThan(700);

      const { events } = await readSseUntilTerminal(response, 5_000);
      expect(Date.now() - startedAt).toBeLessThan(4_000);
      expect(events.some((e) => e.event === "error")).toBe(true);
      expect(events.some((e) => e.event === "done")).toBe(false);
    } finally {
      await mock.stop();
      restoreEnv("INKADE_ALLOW_PRIVATE_AI_ENDPOINTS", previousAllowPrivate);
      restoreEnv("INKADE_AI_STREAM_GENERATION_TIMEOUT_MS", previousTimeout);
    }
  });
});

describe("AI stream abort teardown", () => {
  test("generation timeout cancels the upstream SSE body and releases the reader", async () => {
    let cancelled = false;
    const encoder = new TextEncoder();
    const fetchFn: FetchFn = () =>
      Promise.resolve(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(
                encoder.encode(
                  `data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "stalled" } }] })}\n\n`,
                ),
              );
              // Never finish: only the generation timeout can end this stream.
            },
            cancel() {
              cancelled = true;
            },
          }),
          { status: 200, headers: { "content-type": "text/event-stream" } },
        ),
      );
    const tracker = createAiSseTerminalTracker();
    const model = createChatLanguageModel({
      provider: "openai",
      baseUrl: "https://ai.example.test/v1",
      model: "mock-model",
      apiKey: "sk-test",
      fetchFn: tracker.wrapFetch(fetchFn),
    });

    const events: string[] = [];
    for await (const event of streamAiModelText({
      model,
      system: "",
      prompt: "hello",
      temperature: 0.2,
      generationTimeoutMs: 80,
      sseTerminalTracker: tracker,
    })) {
      events.push(event.type);
    }

    expect(events).toContain("error");
    expect(cancelled).toBe(true);
  });

  test("wrapFetch removes abort listener after normal stream completion and streamAiModelText enforces idleTimeoutMs", async () => {
    const controller = new AbortController();
    const sig = controller.signal;
    let added = 0;
    let removed = 0;
    const origAdd = sig.addEventListener.bind(sig);
    const origRemove = sig.removeEventListener.bind(sig);
    sig.addEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | AddEventListenerOptions,
    ) => {
      if (type === "abort") added += 1;
      origAdd(type, listener, options);
    };
    sig.removeEventListener = (
      type: string,
      listener: EventListenerOrEventListenerObject,
      options?: boolean | EventListenerOptions,
    ) => {
      if (type === "abort") removed += 1;
      origRemove(type, listener, options);
    };

    const tracker = createAiSseTerminalTracker();
    const wrapped = tracker.wrapFetch(() =>
      Promise.resolve(
        new Response("data: hello\n\ndata: [DONE]\n\n", {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        }),
      ),
    );
    const res = await wrapped("https://ai.example.test/v1", { signal: sig });
    await res.text();
    await Bun.sleep(10);
    expect(added).toBe(1);
    expect(removed).toBe(1);

    // Idle timeout fires when stream emits one chunk then stalls well before generationTimeoutMs.
    let idleCancelled = false;
    const encoder = new TextEncoder();
    const stallTracker = createAiSseTerminalTracker();
    const model = createChatLanguageModel({
      provider: "openai",
      baseUrl: "https://ai.example.test/v1",
      model: "mock-model",
      apiKey: "sk-test",
      fetchFn: stallTracker.wrapFetch(() =>
        Promise.resolve(
          new Response(
            new ReadableStream<Uint8Array>({
              start(ctrl) {
                ctrl.enqueue(
                  encoder.encode(
                    `data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "first" } }] })}\n\n`,
                  ),
                );
              },
              cancel() {
                idleCancelled = true;
              },
            }),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          ),
        ),
      ),
    });

    const outcomes = [];
    for await (const item of streamAiModelText({
      model,
      system: "",
      prompt: "hello",
      temperature: 0.2,
      generationTimeoutMs: 5_000,
      idleTimeoutMs: 80,
      sseTerminalTracker: stallTracker,
    })) {
      outcomes.push(item);
    }
    const errOutcome = outcomes.find((item) => item.type === "error") as
      | { type: "error"; code: string; timeoutKind?: string }
      | undefined;
    expect(errOutcome?.code).toBe("UPSTREAM_ERROR");
    expect(errOutcome?.timeoutKind).toBe("idle");
    expect(idleCancelled).toBe(true);
  });
});
