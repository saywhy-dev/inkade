import { describe, expect, test } from "bun:test";
import {
  AI_REWRITE_MODES,
  aiRewriteStreamInputSchema,
  type AiRewriteMode,
  type AiRewriteStreamInput,
} from "./index.ts";
import { AI_REWRITE_MODES as PURE_AI_REWRITE_MODES } from "./pure.ts";

describe("AI rewrite mode explicit contract", () => {
  test("exposes AI_REWRITE_MODES from both root and pure subpaths", () => {
    expect(AI_REWRITE_MODES.values).toEqual(["rewrite", "lookup"]);
    expect(AI_REWRITE_MODES.byKey).toEqual({ Rewrite: "rewrite", Lookup: "lookup" });
    expect(PURE_AI_REWRITE_MODES).toBe(AI_REWRITE_MODES);
    const mode: AiRewriteMode = AI_REWRITE_MODES.byKey.Lookup;
    expect(mode).toBe("lookup");
  });

  test("aiRewriteStreamInputSchema defaults mode to rewrite and accepts only rewrite|lookup", () => {
    const defaulted = aiRewriteStreamInputSchema.parse({ selectedText: "hello" });
    expect(defaulted.mode).toBe("rewrite");
    const lookup = aiRewriteStreamInputSchema.parse({
      selectedText: "hello",
      mode: "lookup",
    });
    expect(lookup.mode).toBe("lookup");
    expect(aiRewriteStreamInputSchema.safeParse({ selectedText: "hello", mode: "other" }).success).toBe(false);
    const input: AiRewriteStreamInput = { selectedText: "hello", mode: "lookup" };
    expect(input.mode).toBe("lookup");
  });
});
