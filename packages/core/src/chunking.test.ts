import { describe, expect, test } from "bun:test";
import { toString as mdastToString } from "mdast-util-to-string";
import { asDocumentId } from "@inkade/core";
import { chunkEntityContent } from "./chunking.ts";
import { parseAst } from "./markdown/ast.ts";
import { isPlainProseWithoutMarkdownSyntax, resolveBoundedMarkdownPlan } from "./markdown/parse-once.ts";

function buildFullAstParagraphBlocks(markdown: string): {
  readonly sections: Array<{ readonly headingPath: string | null; readonly blocks: string[] }>;
} {
  const tree = parseAst(markdown);
  const sections: Array<{ headingPath: string | null; blocks: string[] }> = [];
  const stack: Array<{ depth: number; text: string }> = [];
  let headingPath: string | null = null;
  let blocks: string[] = [];

  const flush = () => {
    if (blocks.length > 0) {
      sections.push({ headingPath, blocks });
      blocks = [];
    }
  };

  for (const child of tree.children) {
    if (child.type === "heading") {
      const text = mdastToString(child).replace(/\s+/g, " ").trim();
      if (child.depth <= 3) {
        flush();
        while (stack.length > 0 && (stack[stack.length - 1]?.depth ?? 0) >= child.depth) {
          stack.pop();
        }
        if (text) stack.push({ depth: child.depth, text });
        headingPath = stack.length > 0 ? stack.map((item) => item.text).join(" > ") : null;
        if (text) blocks.push(text);
      } else if (text) {
        blocks.push(text);
      }
      continue;
    }
    const text = mdastToString(child).replace(/\s+/g, " ").trim();
    if (text) blocks.push(text);
  }
  flush();
  return { sections };
}

describe("chunkEntityContent bounded markdown plan parity", () => {
  test("large linkRef document resolves cross-chunk references identically to full parseAst", () => {
    const bodyParts: string[] = ["# Reference Index", ""];
    const defParts: string[] = [];
    for (let i = 0; i < 1_800; i += 1) {
      bodyParts.push(`Paragraph ${i} cites [Guide ${i}][ref_${i}] inside body prose.\n\n`);
      defParts.push(`[ref_${i}]: https://example.com/guide/${i}\n`);
    }
    const markdown = `${bodyParts.join("")}${defParts.join("")}`;
    expect(markdown.length).toBeGreaterThan(128 * 1024);

    const plan = resolveBoundedMarkdownPlan(markdown);
    expect(plan).not.toBeNull();
    expect(plan?.linkRefs).not.toBeNull();
    expect((plan?.ranges.length ?? 0)).toBeGreaterThanOrEqual(4);

    const chunks = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_linkref_parity"),
        title: "Reference Index",
        kind: "article",
        contentMarkdown: markdown,
      },
      { tokenCounter: "estimate" },
    );

    const refSections = buildFullAstParagraphBlocks(markdown).sections;
    expect(chunks.length).toBeGreaterThan(10);
    expect(chunks.every((chunk) => chunk.headingPath === refSections[0]?.headingPath)).toBe(true);

    const combined = chunks.map((chunk) => chunk.contentText).join("\n");
    expect(combined).toContain("Guide 0");
    expect(combined).not.toContain("[Guide 0][ref_0]");
    expect(combined).toContain("Guide 1799");
    expect(combined).not.toContain("[Guide 1799][ref_1799]");
    expect(combined).not.toContain("https://example.com/guide/0");
  });

  test("heading followed by >64 KiB plain-prose chunk uses fast path with full parseAst headingPath and block parity", () => {
    const plainBody = "b".repeat(140_000);
    const markdown = `## Body\n\n${plainBody}`;

    const plan = resolveBoundedMarkdownPlan(markdown);
    expect(plan).not.toBeNull();
    expect(plan?.ranges.length).toBeGreaterThanOrEqual(2);
    const tailRange = plan?.ranges[1];
    expect(tailRange).toBeDefined();
    expect(isPlainProseWithoutMarkdownSyntax(markdown.slice(tailRange!.start, tailRange!.end))).toBe(true);

    const got = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_heading_plain_parity"),
        title: "Mixed Doc",
        kind: "article",
        contentMarkdown: markdown,
      },
      { tokenCounter: "estimate" },
    );
    const refBlocks = buildFullAstParagraphBlocks(markdown).sections;
    expect(refBlocks).toHaveLength(1);
    expect(refBlocks[0]?.headingPath).toBe("Body");
    expect(refBlocks[0]?.blocks).toEqual(["Body", plainBody]);

    expect(got.length).toBeGreaterThan(20);
    expect(got.every((chunk) => chunk.headingPath === "Body")).toBe(true);
    expect(got[0]?.contentText).toBe("Mixed Doc\nBody\n\nBody");
    expect(got[1]?.contentText).toContain("Body\n\nbbb");

    // Verify exact chunk-level parity against chunkEntityContent with a forced full parseAst fallback.
    const forcedSuffix = "\n\n[__force_full__]:\n  https://example.com\n";
    const forced = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_heading_plain_parity"),
        title: "Mixed Doc",
        kind: "article",
        contentMarkdown: `${markdown}${forcedSuffix}`,
      },
      { tokenCounter: "estimate" },
    );
    expect(got).toEqual(forced);

    // Multi-paragraph case: second >64 KiB plain slice also hits the fast path cleanly.
    const multiPara = [
      "## Body",
      "",
      `Plain section paragraph 0 ${"alpha ".repeat(12_500).trim()}.`,
      "",
      `Plain section paragraph 1 ${"beta ".repeat(15_000).trim()}.`,
    ].join("\n");
    const multiPlan = resolveBoundedMarkdownPlan(multiPara);
    expect(multiPlan).not.toBeNull();
    expect(multiPlan?.ranges.length).toBeGreaterThanOrEqual(2);
    expect(
      multiPlan?.ranges.some((r) => isPlainProseWithoutMarkdownSyntax(multiPara.slice(r.start, r.end))),
    ).toBe(true);
    const multiGot = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_heading_plain_multi"),
        title: "Mixed Multi",
        kind: "article",
        contentMarkdown: multiPara,
      },
      { tokenCounter: "estimate" },
    );
    const multiForced = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_heading_plain_multi"),
        title: "Mixed Multi",
        kind: "article",
        contentMarkdown: `${multiPara}${forcedSuffix}`,
      },
      { tokenCounter: "estimate" },
    );
    expect(multiGot).toEqual(multiForced);
  });

  test("oversized prose containing U+0000 bypasses plain-prose fast path and normalizes to U+FFFD", () => {
    const markdown = `Hello\u0000World ${"plain prose filler ".repeat(3_600)}`;
    expect(markdown.length).toBeGreaterThan(65_536);
    expect(isPlainProseWithoutMarkdownSyntax(markdown)).toBe(false);

    const chunks = chunkEntityContent(
      {
        entityType: "document",
        entityId: asDocumentId("doc_nul_parity"),
        title: "Null Byte",
        kind: "article",
        contentMarkdown: markdown,
      },
      { tokenCounter: "estimate" },
    );
    expect(chunks.length).toBeGreaterThan(5);
    expect(chunks[0]?.contentText).toContain("Hello\uFFFDWorld");
    expect(chunks[0]?.contentText).not.toContain("\u0000");
  });
});
