import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, type AgentStepItem, type AskCitation } from "@inkade/core";
import { InkadeApiError, isAbortError, isInkadeApiError, isTimeoutError } from "../errors.ts";
import { InkadeHttpTransport, type FetchLike } from "../http-transport.ts";
import { createAiResource, type AskStreamMetaEvent } from "./ai.ts";

function makeChunkedSseResponse(chunks: readonly string[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(encoder.encode(chunk));
      }
      controller.close();
    },
  });
  return new Response(stream, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("packages/sdk resources/ai streaming", () => {
  test("askStream parses chunked SSE stage, meta, delta, done, and [DONE] events", async () => {
    const citation: AskCitation = {
      kind: "text",
      index: 1,
      target: { entityType: "document", entityId: asDocumentId("doc_cite_1") },
      title: "Architecture",
      spaceId: asSpaceId("spc_1"),
      docKind: "article",
      trustTier: "owner_authored",
      headingPath: "Search > FTS5",
      nodeId: null,
      excerpt: "Uses SQLite FTS5",
      score: 0.92,
    };
    const stageStep: AgentStepItem = {
      id: "stp_retrieve" as AgentStepItem["id"],
      label: "Retrieving knowledge",
      status: "running",
    };

    const fullStream = [
      `data: ${JSON.stringify({ type: "stage", step: stageStep })}\n\n`,
      `data: ${JSON.stringify({
        type: "meta",
        retrievalCount: 4,
        provider: "openai",
        model: "gpt-4.1-mini",
        fallbackMode: false,
        citations: [citation],
      })}\n\n`,
      `data: ${JSON.stringify({ type: "delta", text: "Hello " })}\n\n`,
      `data: ${JSON.stringify({ type: "delta", text: "world" })}\n\n`,
      `data: ${JSON.stringify({
        type: "done",
        fullText: "Hello world!",
        citations: [citation],
        fallbackMode: false,
        provider: "openai",
        model: "gpt-4.1-mini",
      })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");

    // Split across awkward boundaries (including mid-JSON and multi-byte chunks) to exercise SSE framing.
    const rawChunks = [
      fullStream.slice(0, 37),
      fullStream.slice(37, 145),
      fullStream.slice(145, 290),
      fullStream.slice(290),
    ];

    const fetchFn: FetchLike = () => Promise.resolve(makeChunkedSseResponse(rawChunks));
    const ai = createAiResource(
      new InkadeHttpTransport({ baseUrl: "http://127.0.0.1:4311", fetch: fetchFn }),
    );

    const stages: AgentStepItem[] = [];
    const metas: AskStreamMetaEvent[] = [];
    const deltas: Array<{ chunk: string; accumulated: string }> = [];

    const result = await ai.askStream(
      { question: "How does search work?" },
      {
        onStage: (step) => stages.push(step),
        onMeta: (meta) => metas.push(meta),
        onDelta: (chunk, accumulated) => deltas.push({ chunk, accumulated }),
      },
    );

    expect(stages).toEqual([stageStep]);
    expect(metas).toHaveLength(1);
    expect(metas[0]).toMatchObject({
      retrievalCount: 4,
      provider: "openai",
      model: "gpt-4.1-mini",
      fallbackMode: false,
    });
    expect(deltas).toEqual([
      { chunk: "Hello ", accumulated: "Hello " },
      { chunk: "world", accumulated: "Hello world" },
    ]);
    expect(result).toEqual({
      fullText: "Hello world!",
      citations: [citation],
      fallbackMode: false,
      provider: "openai",
      model: "gpt-4.1-mini",
      retrievalCount: 4,
    });
  });

  test("rewriteStream accumulates chunked deltas and respects done fullText", async () => {
    const fetchFn: FetchLike = () =>
      Promise.resolve(
        makeChunkedSseResponse([
          'data: {"type":"delta","text":"Clean "}\n\n',
          'data: {"type":"delta","text":"prose"}\n\n',
          'data: {"type":"done","fullText":"Clean prose."}\n\n',
          "data: [DONE]\n\n",
        ]),
      );

    const ai = createAiResource(
      new InkadeHttpTransport({ baseUrl: "http://127.0.0.1:4311", fetch: fetchFn }),
    );

    const observed: Array<[string, string]> = [];
    const output = await ai.rewriteStream(
      { action: "polish", selectedText: "rough prose" },
      { onDelta: (chunk, acc) => observed.push([chunk, acc]) },
    );

    expect(observed).toEqual([
      ["Clean ", "Clean "],
      ["prose", "Clean prose"],
    ]);
    expect(output).toBe("Clean prose.");
  });

  test("converts SSE type:error events into 502 InkadeApiError for askStream and rewriteStream", async () => {
    const askAi = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () =>
          Promise.resolve(
            makeChunkedSseResponse([
              'data: {"type":"error","code":"UPSTREAM_OVERLOAD","message":"Model unavailable"}\n\n',
            ]),
          ),
      }),
    );

    let askErr: unknown;
    try {
      await askAi.askStream({ question: "Ping?" });
    } catch (err) {
      askErr = err;
    }
    expect(isInkadeApiError(askErr)).toBe(true);
    expect((askErr as InkadeApiError).status).toBe(502);
    expect((askErr as InkadeApiError).code).toBe("UPSTREAM_OVERLOAD");
    expect((askErr as InkadeApiError).message).toBe("Model unavailable");

    const rewriteAi = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () =>
          Promise.resolve(
            makeChunkedSseResponse([
              'data: {"type":"error","message":"Provider failed"}\n\n',
            ]),
          ),
      }),
    );

    let rewriteErr: unknown;
    try {
      await rewriteAi.rewriteStream({ action: "summarize", selectedText: "hello" });
    } catch (err) {
      rewriteErr = err;
    }
    expect(isInkadeApiError(rewriteErr)).toBe(true);
    expect((rewriteErr as InkadeApiError).status).toBe(502);
    expect((rewriteErr as InkadeApiError).code).toBe("AI_STREAM_ERROR");
  });

  test("throws STREAM_EMPTY InkadeApiError when response body is null", async () => {
    const ai = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () => Promise.resolve(new Response(null, { status: 200 })),
      }),
    );

    let caughtAsk: unknown;
    try {
      await ai.askStream({ question: "Empty?" });
    } catch (err) {
      caughtAsk = err;
    }
    expect(isInkadeApiError(caughtAsk)).toBe(true);
    expect((caughtAsk as InkadeApiError).status).toBe(500);
    expect((caughtAsk as InkadeApiError).code).toBe("STREAM_EMPTY");

    let caughtRewrite: unknown;
    try {
      await ai.rewriteStream({ action: "polish", selectedText: "Empty?" });
    } catch (err) {
      caughtRewrite = err;
    }
    expect(isInkadeApiError(caughtRewrite)).toBe(true);
    expect((caughtRewrite as InkadeApiError).status).toBe(500);
    expect((caughtRewrite as InkadeApiError).code).toBe("STREAM_EMPTY");
  });

  test("cancels SSE reader and clears timers on idle timeout and AbortSignal abort", async () => {
    let cancelCount = 0;
    const makeHangingSseResponse = (): Response => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('data: {"type":"delta","text":"hi"}\n\n'));
        },
        cancel() {
          cancelCount += 1;
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    };

    const timeoutAi = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        requestTimeoutMs: 60,
        fetch: () => Promise.resolve(makeHangingSseResponse()),
      }),
    );

    const startTimeout = Date.now();
    let streamTimeoutErr: unknown;
    try {
      await timeoutAi.rewriteStream({ action: "polish", selectedText: "stuck" });
    } catch (err) {
      streamTimeoutErr = err;
    }
    expect(isTimeoutError(streamTimeoutErr)).toBe(true);
    expect(Date.now() - startTimeout).toBeLessThan(500);
    expect(cancelCount).toBe(1);

    const abortController = new AbortController();
    const abortAi = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        requestTimeoutMs: 5_000,
        fetch: () => Promise.resolve(makeHangingSseResponse()),
      }),
    );
    setTimeout(() => abortController.abort(), 30);
    let streamAbortErr: unknown;
    try {
      await abortAi.askStream({ question: "stuck?" }, { signal: abortController.signal });
    } catch (err) {
      streamAbortErr = err;
    }
    expect(isAbortError(streamAbortErr)).toBe(true);
    expect(cancelCount).toBe(2);
  });

  test("C-P1-45: rejects truncated HTTP 200 SSE streams that hit EOF without a done event", async () => {
    const rewriteAi = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () =>
          Promise.resolve(
            makeChunkedSseResponse([
              'event: delta\ndata: {"type":"delta","text":"HALF_REWRITE "}\n\n',
            ]),
          ),
      }),
    );

    let rewriteErr: unknown;
    try {
      await rewriteAi.rewriteStream({ action: "polish", selectedText: "source" });
    } catch (err) {
      rewriteErr = err;
    }
    expect(isInkadeApiError(rewriteErr)).toBe(true);
    expect((rewriteErr as InkadeApiError).status).toBe(502);
    expect((rewriteErr as InkadeApiError).code).toBe("AI_STREAM_INCOMPLETE");

    const askAi = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () =>
          Promise.resolve(
            makeChunkedSseResponse([
              'data: {"type":"meta","retrievalCount":1,"provider":"openai","model":"gpt-4.1-mini","fallbackMode":false,"citations":[]}\n\n',
              'data: {"type":"delta","text":"HALF_ANSWER "}\n\n',
            ]),
          ),
      }),
    );

    let askErr: unknown;
    try {
      await askAi.askStream({ question: "Complete?" });
    } catch (err) {
      askErr = err;
    }
    expect(isInkadeApiError(askErr)).toBe(true);
    expect((askErr as InkadeApiError).status).toBe(502);
    expect((askErr as InkadeApiError).code).toBe("ASK_STREAM_INCOMPLETE");
  });
});
