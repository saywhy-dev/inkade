import { describe, expect, it } from "bun:test";
import {
  classifyNativeMarkdownLink,
  parseNativeInlineMarkdown,
  splitMarkdownBlocks,
  type NativeInlineNode,
} from "./markdown-blocks.ts";

describe("Native markdown block parser", () => {
  it("parses nested emphasis, inline code, and hard text without losing sibling nodes", () => {
    const nodes = parseNativeInlineMarkdown("plain **bold with `code`** and *italic*");
    expect(nodes.map((n) => n.kind)).toEqual(["text", "bold", "text", "italic"]);
    const bold = nodes[1];
    expect(bold?.kind).toBe("bold");
    if (bold?.kind === "bold") {
      expect(bold.children.map((n) => n.kind)).toEqual(["text", "code"]);
    }
  });

  it("bounds recursion depth and emits the remaining source as text", () => {
    const deep = "**".repeat(6) + "deep" + "**".repeat(6);
    const nodes = parseNativeInlineMarkdown(deep);
    const flatten = (items: readonly NativeInlineNode[]): string[] =>
      items.flatMap((node) =>
        "children" in node ? flatten(node.children) : ["value" in node ? node.value : ""],
      );
    expect(flatten(nodes).join("")).toContain("deep");
  });

  it("emits citation nodes only when explicitly enabled", () => {
    expect(parseNativeInlineMarkdown("see [1]").some((n) => n.kind === "citation")).toBe(false);
    expect(
      parseNativeInlineMarkdown("see [1]", { allowCitations: true }).some((n) => n.kind === "citation"),
    ).toBe(true);
  });

  it("classifies internal wikilinks, blockrefs, tags, and safe external urls distinctly", () => {
    expect(classifyNativeMarkdownLink("wikilink:Alpha%20Project")).toMatchObject({
      kind: "wikilink",
      target: "Alpha Project",
    });
    expect(classifyNativeMarkdownLink("blockref:nod_123")).toEqual({
      kind: "blockref",
      refId: "nod_123",
    });
    expect(classifyNativeMarkdownLink("tag:work")).toEqual({ kind: "tag", tag: "work" });
    expect(classifyNativeMarkdownLink("https://example.com/a")).toEqual({
      kind: "external",
      url: "https://example.com/a",
    });
  });

  it("rejects empty internal targets and unsafe schemes instead of navigating", () => {
    for (const raw of ["", "blockref:   ", "tag:", "javascript:alert(1)", "//evil.example", "data:text/html,x"]) {
      expect(classifyNativeMarkdownLink(raw).kind).toBe("unsafe");
    }
  });

  it("splits headings, task lists, ordered lists, fenced code, callouts, and rules", () => {
    const blocks = splitMarkdownBlocks(
      [
        "# Title",
        "",
        "- [x] shipped",
        "- [ ] pending",
        "",
        "1. first",
        "2. second",
        "",
        "```ts",
        "const n = 1;",
        "```",
        "",
        "> [!NOTE]",
        "> Body line",
        "",
        "---",
        "",
        "Tail paragraph",
      ].join("\n"),
    );

    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "list",
      "list",
      "code",
      "blockquote",
      "hr",
      "paragraph",
    ]);
    expect(blocks[0]).toMatchObject({ level: 1, text: "Title" });
    expect(blocks[1]).toMatchObject({
      ordered: false,
      items: [
        { checked: true, text: "shipped" },
        { checked: false, text: "pending" },
      ],
    });
    expect(blocks[2]).toMatchObject({
      ordered: true,
      items: [
        { ordinal: 1, text: "first" },
        { ordinal: 2, text: "second" },
      ],
    });
    expect(blocks[3]).toMatchObject({ language: "ts", code: "const n = 1;" });
    expect(blocks[4]).toMatchObject({ calloutKind: "note", text: "Body line" });
    expect(blocks[6]).toMatchObject({ text: "Tail paragraph" });
  });

  it("merges wrapped paragraph lines and returns nothing for blank input", () => {
    expect(splitMarkdownBlocks("   \n\n")).toEqual([]);
    expect(splitMarkdownBlocks("first line\nsecond line\n\nnext")).toEqual([
      { kind: "paragraph", text: "first line second line" },
      { kind: "paragraph", text: "next" },
    ]);
  });
});
