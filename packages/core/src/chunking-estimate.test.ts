import { describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { chunkDocumentContent, chunkEntityContent } from "./chunking.ts";

describe("chunking tokenCounter estimate mode", () => {
  test("estimate mode chunks normal and oversized single blocks without loading gpt-tokenizer", () => {
    const loadedBefore = Object.keys(require.cache).some((key) =>
      key.includes("gpt-tokenizer"),
    );

    const normalChunks = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_est_normal"),
        title: "Estimate Mode",
        kind: "article",
        contentMarkdown: Array.from(
          { length: 80 },
          (_, i) => `Paragraph ${i}: lightweight token estimation avoids loading BPE tables.`,
        ).join("\n\n"),
      },
      { tokenCounter: "estimate" },
    );
    expect(normalChunks.length).toBeGreaterThan(0);
    expect(normalChunks.every((c) => c.tokenCount > 0)).toBe(true);

    const oversizedChunks = chunkDocumentContent(
      {
        docId: asDocumentId("doc_est_oversized"),
        title: "Huge",
        kind: "article",
        contentMarkdown: "word ".repeat(20_000),
      },
      { tokenCounter: "estimate", maxTokens: 400, overlapRatio: 0.15 },
    );
    expect(oversizedChunks.length).toBeGreaterThan(5);
    expect(oversizedChunks.every((c) => c.contentText.length > 0 && c.tokenCount > 0)).toBe(true);

    const loadedAfter = Object.keys(require.cache).some((key) =>
      key.includes("gpt-tokenizer"),
    );
    expect(loadedAfter).toBe(loadedBefore);
  });
});
