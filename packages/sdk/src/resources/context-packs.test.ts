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
});
