import { describe, expect, it } from "bun:test";
import { stripMarkdownToExcerpt, stripMarkdownToPlainText } from "./text.ts";

describe("text.ts excerpt stripping", () => {
  it("preserves math and comparison operators alongside real markdown syntax", () => {
    const input = [
      "> Quoted summary line",
      ">= 85% coverage target with < 2s latency > 0 threshold and a -> b flow",
      "<span class=\"badge\">Status</span> stays clean",
    ].join("\n");

    const excerpt = stripMarkdownToExcerpt(input, 200);
    expect(excerpt).toContain("Quoted summary line");
    expect(excerpt).toContain(">= 85%");
    expect(excerpt).toContain("< 2s latency > 0");
    expect(excerpt).toContain("a -> b");
    expect(excerpt).toContain("Status stays clean");
    expect(excerpt).not.toContain("<span");
  });

  it("does not treat standalone inline triple-backtick spans as unclosed fenced code blocks", () => {
    const input = ["```foo```", "# Heading", "**bold**"].join("\n");
    const plain = stripMarkdownToPlainText(input);
    expect(plain).toBe("foo Heading bold");
    expect(plain).not.toContain("#");
    expect(plain).not.toContain("**");
    expect(plain).not.toContain("```");
  });

  it("still treats tilde fences with backticks in info string as fenced code blocks", () => {
    const input = ["~~~ts `meta`", "const x = #notHeading;", "~~~", "# Real Heading"].join("\n");
    const plain = stripMarkdownToPlainText(input);
    expect(plain).toBe("const x = #notHeading; Real Heading");
  });

  it("enforces CommonMark 0-3 leading spaces for fenced code blocks and rejects backticks in backtick info strings", () => {
    const threeSpaces = ["   ```ts", "const a = #code;", "   ```", "# After"].join("\n");
    expect(stripMarkdownToPlainText(threeSpaces)).toBe("const a = #code; After");

    const fourSpaces = ["    ```ts", "# NotTrapped", "**bold**"].join("\n");
    expect(stripMarkdownToPlainText(fourSpaces)).toBe("ts NotTrapped bold");

    const tabIndented = ["\t```ts", "# AlsoNotTrapped", "**strong**"].join("\n");
    expect(stripMarkdownToPlainText(tabIndented)).toBe("ts AlsoNotTrapped strong");

    const backtickInfo = ["```ts `meta`", "# OutsideFence", "**text**"].join("\n");
    expect(stripMarkdownToPlainText(backtickInfo)).toBe("ts meta OutsideFence text");
  });
});
