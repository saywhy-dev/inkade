import { describe, expect, test } from "bun:test";
import { asDocumentId } from "@inkade/core";
import { encodeUtf8 } from "./sync/utf8.ts";
import { chunkDocumentContent, chunkEntityContent, computeUtf8ByteLength } from "./chunking.ts";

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

  test("[RC-5] oversized plain prose and large heading-structured markdown chunk equivalently without loading gpt-tokenizer", () => {
    const loadedBefore = Object.keys(require.cache).some((key) =>
      key.includes("gpt-tokenizer"),
    );

    // 1. Oversized plain prose (> 64 KiB, zero markdown syntax)
    const plainProse = Array.from(
      { length: 2_000 },
      (_, i) => `Paragraph ${i} discusses pure prose indexing without any syntax characters.`,
    ).join("\n\n");
    expect(plainProse.length).toBeGreaterThan(65_536);

    const plainChunks = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_rc5_plain"),
        title: "Plain Prose",
        kind: "article",
        contentMarkdown: plainProse,
      },
      { tokenCounter: "estimate" },
    );
    expect(plainChunks.length).toBeGreaterThan(20);
    expect(plainChunks.every((c) => c.headingPath === null && c.tokenCount > 0)).toBe(true);

    // 2. Large structured markdown (> 128 KiB) with multiple ATX sections and fenced headings
    const sections = Array.from({ length: 40 }, (_, i) => [
      `# Chapter ${i}`,
      "",
      `Intro text for chapter ${i} with **bold**, [link](https://example.com/${i}), and \`code\`.`,
      "",
      "```md",
      "# Fake Heading Inside Fence",
      "```",
      "",
      Array.from({ length: 80 }, (__, j) => `Line ${j} body content filler words for section ${i}.`).join(" "),
    ].join("\n")).join("\n\n");
    expect(sections.length).toBeGreaterThan(128 * 1024);

    const structuredChunks = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_rc5_struct"),
        title: "Structured Large",
        kind: "article",
        contentMarkdown: sections,
      },
      { tokenCounter: "estimate" },
    );
    expect(structuredChunks.length).toBeGreaterThan(30);
    expect(structuredChunks.some((c) => c.headingPath === "Chapter 0")).toBe(true);
    expect(structuredChunks.some((c) => c.headingPath === "Chapter 39")).toBe(true);
    expect(structuredChunks.some((c) => c.headingPath?.includes("Fake Heading"))).toBe(false);

    const loadedAfter = Object.keys(require.cache).some((key) =>
      key.includes("gpt-tokenizer"),
    );
    expect(loadedAfter).toBe(loadedBefore);
  });

  test("[C1d] computeUtf8ByteLength matches encodeUtf8(text).byteLength across ASCII, CJK, emoji pairs, and lone surrogates", () => {
    const samples = [
      "",
      "hello world",
      "café résumé naïve αβγ",
      "中文字符与混合 ASCII 123",
      "emoji 🚀🎉𝕳 pairs",
      "\ud800",
      "\ud800a",
      "\udc00",
      "a\udc00b",
      "trail\ud83d",
      "\ud83d\ud83d\ude80\udc00",
    ];
    for (const sample of samples) {
      expect(computeUtf8ByteLength(sample)).toBe(encodeUtf8(sample).byteLength);
    }
  });

  test("F-P1-19 handles oversized single sections (>16 KiB) and frontmatter-only huge docs without stalling", () => {
    const hugeNoHeading = `---\ntitle: Giant\n---\n\n${"Paragraph content with [brackets] and plain words.\n\n".repeat(2_600)}`;
    expect(hugeNoHeading.length).toBeGreaterThan(128 * 1024);
    const chunks = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_fp119_huge"),
        title: "Giant",
        kind: "article",
        contentMarkdown: hugeNoHeading,
      },
      { tokenCounter: "estimate", maxTokens: 400, overlapRatio: 0.1 },
    );
    expect(chunks.length).toBeGreaterThan(20);
    expect(chunks.every((c) => c.contentText.length > 0 && c.tokenCount > 0)).toBe(true);

    const exactModeHuge = chunkDocumentContent(
      {
        docId: asDocumentId("doc_fp119_exact_huge"),
        title: "Giant Exact",
        kind: "article",
        contentMarkdown: "tokenword ".repeat(3_500),
      },
      { maxTokens: 400, overlapRatio: 0.1, tokenCounter: "bpe" },
    );
    expect(exactModeHuge.length).toBeGreaterThan(5);
    expect(exactModeHuge.every((c) => c.tokenCount > 0)).toBe(true);
  });
});
