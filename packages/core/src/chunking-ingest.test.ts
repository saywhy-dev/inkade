import { describe, expect, test } from "bun:test";
import { chunkDocumentContent } from "./chunking.ts";
import { asDocumentId, asOutlineNodeId } from "./ids.ts";
import {
  buildOutlineBlockDeepLink,
  buildPdfCitationUri,
  parseOutlineBlockDeepLink,
  parsePdfCitationUri,
} from "./deep-link-citations.ts";
import { stripNotionUuidSuffix } from "./text.ts";

describe("Phase 44 Core Ingest & Chunking Utilities", () => {
  test("stripNotionUuidSuffix strips 32-hex trailing IDs while preserving normal names", () => {
    expect(stripNotionUuidSuffix("System Architecture a1b2c3d4e5f6789012345678901234ef")).toBe(
      "System Architecture",
    );
    expect(stripNotionUuidSuffix("Q4 OKRs 2026")).toBe("Q4 OKRs 2026");
  });

  test("PDF citation URI and Outline block deep link roundtrip cleanly", () => {
    const docId = asDocumentId("doc_pdf123");
    const uri = buildPdfCitationUri(docId, 4, [
      { x: 0.1234, y: 0.5678, width: 0.4, height: 0.05 },
    ]);
    expect(uri).toBe("inkade://pdf/doc_pdf123#page=4&rect=0.1234,0.5678,0.4,0.05");
    expect(parsePdfCitationUri(uri)).toEqual({
      docId,
      page: 4,
      rect: { x: 0.1234, y: 0.5678, width: 0.4, height: 0.05 },
    });

    const nodeId = asOutlineNodeId("nod_xyz");
    const blockLink = buildOutlineBlockDeepLink(docId, nodeId);
    expect(blockLink).toBe("inkade://doc/doc_pdf123#node=nod_xyz");
    expect(parseOutlineBlockDeepLink(blockLink)).toEqual({ docId, nodeId });
  });

  test("chunkDocumentContent retains PDF extracted page sections alongside outline notes", () => {
    const docId = asDocumentId("doc_study");
    const chunks = chunkDocumentContent({
      docId,
      title: "Research Paper",
      kind: "outline",
      contentMarkdown: "",
      contentText: "",
      tags: ["paper"],
      outlineNodes: [
        {
          id: asOutlineNodeId("nod_1"),
          documentId: docId,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "My companion summary note",
          contentText: "My companion summary note",
          noteMarkdown: "",
          noteText: "",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          mirrorOfNodeId: null,
          rolledOverToDocId: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00Z",
          updatedAt: "2026-01-01T00:00:00Z",
          mirrorCount: null,
          embeddedEntity: null,
        },
      ],
      pdfPages: [
        { page: 1, text: "Attention Is All You Need introduces the Transformer architecture." },
        { page: 2, text: "Multi-head self-attention allows attending to different subspaces." },
      ],
    });

    expect(chunks.some((c) => c.headingPath === "Page 1" && c.contentText.includes("Transformer"))).toBe(
      true,
    );
    expect(
      chunks.some((c) => c.headingPath === "Page 2" && c.contentText.includes("Multi-head")),
    ).toBe(true);
    expect(chunks.some((c) => c.contentText.includes("My companion summary note"))).toBe(true);
  });

  test("windowed slicing omits duplicate overlap-only tail when last full chunk hits exact end", async () => {
    const { encode } = await import("gpt-tokenizer/encoding/cl100k_base");
    const safeMax = 520;
    const overlapTokens = Math.round(safeMax * 0.15);
    const step = Math.max(16, safeMax - overlapTokens);
    // Construct a > 65,536-char single block with a distinct tail whose exact BPE length equals `k * step + safeMax`.
    const unit = "alpha ";
    let clean = `${unit.repeat(12_000)}ENDMARK`;
    let totalTokens = encode(clean).length;
    while ((totalTokens - safeMax) % step !== 0) {
      clean = `alpha ${clean}`;
      totalTokens = encode(clean).length;
    }
    expect(clean.length).toBeGreaterThan(65_536);
    expect((totalTokens - safeMax) % step).toBe(0);
    const expectedChunks = (totalTokens - safeMax) / step + 1;
    const chunks = chunkDocumentContent(
      {
        docId: asDocumentId("doc_window_exact_end"),
        title: "",
        kind: "article",
        contentMarkdown: clean,
      },
      { minTokens: 400, maxTokens: safeMax, overlapRatio: 0.15, tokenCounter: "bpe" },
    );
    expect(chunks.length).toBe(expectedChunks);
    const last = chunks[chunks.length - 1]!;
    const prev = chunks[chunks.length - 2]!;
    expect(last.contentText.endsWith("ENDMARK")).toBe(true);
    expect(prev.contentText.includes("ENDMARK")).toBe(false);
    expect(last.tokenCount).toBe(safeMax);
  });
});
