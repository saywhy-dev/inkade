import { describe, expect, test } from "bun:test";
import type { AdhocContextPackRender } from "@inkade/core";
import { InkadeHttpTransport, type FetchLike } from "../http-transport.ts";
import { createContextPacksResource } from "./context-packs.ts";

const rendered: AdhocContextPackRender = {
  markdown: "Clean paragraph body",
  totalTokens: 7,
  budgetTokens: 16_000,
  tokenCountingMode: "bpe",
  truncated: false,
  includedCount: 1,
  omittedCount: 0,
  promptPreset: "deep_synthesis",
  scopeSummary: { spaceCount: 1, documentCount: 1, taskCount: 0, highlightCount: 0 },
};

describe("packages/sdk resources/context-packs renderAdhoc", () => {
  test("POSTs the adhoc selection and returns the ephemeral render contract", async () => {
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const fetchFn: FetchLike = (input, init) => {
      seenUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      seenInit = init;
      return Promise.resolve(
        new Response(JSON.stringify(rendered), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    };
    const contextPacks = createContextPacksResource(
      new InkadeHttpTransport({ baseUrl: "http://127.0.0.1:4312", fetch: fetchFn }),
    );

    const result = await contextPacks.renderAdhoc({
      entityIds: ["doc_1", "doc_2"],
      tags: ["research"],
      maxTokens: 2400,
      promptPreset: "deep_synthesis",
    });

    expect(seenUrl).toBe("http://127.0.0.1:4312/api/v1/context-packs/render-adhoc");
    expect(seenInit?.method).toBe("POST");
    expect(JSON.parse(seenInit?.body as string)).toEqual({
      entityIds: ["doc_1", "doc_2"],
      tags: ["research"],
      maxTokens: 2400,
      promptPreset: "deep_synthesis",
    });
    expect(result).toEqual(rendered);
  });

  test("forwards AbortSignal to fetch and aborts renderAdhoc when signaled", async () => {
    let seenSignal: AbortSignal | null | undefined;
    const toReasonError = (reason: unknown): Error =>
      reason instanceof Error ? reason : new Error(typeof reason === "string" ? reason : "aborted");
    const fetchFn: FetchLike = (_input, init) => {
      seenSignal = init?.signal;
      return new Promise<Response>((_resolve, reject) => {
        if (init?.signal?.aborted) {
          reject(toReasonError(init.signal.reason));
          return;
        }
        init?.signal?.addEventListener(
          "abort",
          () => reject(toReasonError(init.signal?.reason)),
          { once: true },
        );
      });
    };
    const contextPacks = createContextPacksResource(
      new InkadeHttpTransport({ baseUrl: "http://127.0.0.1:4312", fetch: fetchFn }),
    );
    const controller = new AbortController();
    const pending = contextPacks.renderAdhoc(
      { entityIds: ["doc_1"], maxTokens: 1200 },
      { signal: controller.signal },
    );
    controller.abort(new Error("caller cancelled"));
    let caught: unknown;
    try {
      await pending;
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(Error);
    expect((caught as Error).message).toContain("caller cancelled");
    expect(seenSignal).toBeDefined();
    expect(seenSignal?.aborted).toBe(true);
  });
});
