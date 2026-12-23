import { describe, expect, test } from "bun:test";
import { InkadeApiError } from "../errors.ts";
import { InkadeHttpTransport } from "../http-transport.ts";
import { parseInkadeEventFrame } from "../sse.ts";
import { createAiResource } from "./ai.ts";
import { parseAuthEmailSessionResponse } from "./bootstrap.ts";

describe("SDK boundary JSON codecs (sse, bootstrap, ai)", () => {
  test("parseInkadeEventFrame rejects malformed frames and accepts valid event envelopes", () => {
    expect(() => parseInkadeEventFrame("[]")).toThrow(/object/i);
    expect(() => parseInkadeEventFrame(JSON.stringify({ type: "sync.poke", payload: {} }))).toThrow(/seq/i);
    expect(() => parseInkadeEventFrame(JSON.stringify({ seq: 1, payload: {} }))).toThrow(/type/i);
    expect(() => parseInkadeEventFrame(JSON.stringify({ seq: 1, type: "sync.poke", payload: null }))).toThrow(/payload/i);
    const ok = parseInkadeEventFrame(
      JSON.stringify({ seq: 7, type: "sync.poke", payload: { syncSeq: 7, syncEpoch: "ep_1" } }),
    );
    expect(ok.seq).toBe(7);
    expect(ok.type).toBe("sync.poke");

    const gap = parseInkadeEventFrame(
      JSON.stringify({ type: "sync.gap", workspaceId: "ws_default", fromSeq: 4, currentSeq: 9 }),
    ) as unknown as Record<string, unknown>;
    expect(gap.type).toBe("sync.gap");
    expect(gap.fromSeq).toBe(4);
    expect(() => parseInkadeEventFrame(JSON.stringify({ type: "sync.gap" }))).toThrow(/fromSeq/i);
    expect(() =>
      parseInkadeEventFrame(JSON.stringify({ type: "sync.gap", fromSeq: 1, currentSeq: "bad" })),
    ).toThrow(/currentSeq/i);
    expect(() =>
      parseInkadeEventFrame(JSON.stringify({ type: "sync.gap", fromSeq: 1, workspaceId: 42 })),
    ).toThrow(/workspaceId/i);
  });

  test("parseAuthEmailSessionResponse validates empty, valid, and malformed Better Auth payloads", () => {
    expect(parseAuthEmailSessionResponse("   ")).toEqual({});
    expect(
      parseAuthEmailSessionResponse(
        JSON.stringify({
          token: "tok_1",
          user: { id: "usr_1", email: "a@b.test", name: "A" },
        }),
      ),
    ).toEqual({
      token: "tok_1",
      user: { id: "usr_1", email: "a@b.test", name: "A" },
    });
    expect(() => parseAuthEmailSessionResponse("{bad")).toThrow(InkadeApiError);
    expect(() => parseAuthEmailSessionResponse("[]")).toThrow(InkadeApiError);
    expect(() => parseAuthEmailSessionResponse(JSON.stringify({ token: 123 }))).toThrow(InkadeApiError);
    expect(() => parseAuthEmailSessionResponse(JSON.stringify({ user: { id: "u" } }))).toThrow(InkadeApiError);
  });

  test("ai rewriteStream skips malformed or untyped SSE JSON chunks cleanly", async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode("data: {bad-json\n\n"));
        controller.enqueue(encoder.encode('data: {"noType":true}\n\n'));
        controller.enqueue(encoder.encode('data: {"type":"delta","text":"ok"}\n\n'));
        controller.enqueue(encoder.encode('data: {"type":"done","fullText":"ok!"}\n\n'));
        controller.close();
      },
    });
    const ai = createAiResource(
      new InkadeHttpTransport({
        baseUrl: "http://127.0.0.1:4311",
        fetch: () => Promise.resolve(new Response(stream, { status: 200 })),
      }),
    );
    const deltas: string[] = [];
    const out = await ai.rewriteStream(
      { action: "polish", selectedText: "hi" },
      { onDelta: (chunk) => deltas.push(chunk) },
    );
    expect(deltas).toEqual(["ok"]);
    expect(out).toBe("ok!");
  });
});
