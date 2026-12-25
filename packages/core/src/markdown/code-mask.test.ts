import { describe, expect, it } from "bun:test";
import {
  mapMarkdownOutsideCode,
  maskMarkdownCodeBlocksAndSpans,
  sanitizeSerializedMarkdown,
  scanMarkdownCodeStructure,
  stabilizeStreamingMarkdown,
  unescapeTemplateMustaches,
} from "./code-mask.ts";

describe("markdown code-mask state machine", () => {
  it("masks blockquote fences, backtick info strings, and multi-tick inline spans with 1:1 offset fidelity", () => {
    const src = [
      "Intro `secret &amp; [1]` and escaped \\`not-code\\`",
      "> ```ts",
      "> const hidden = true;",
      "> ```",
      "~~~md",
      "still inside tilde ``` fence",
      "~~~",
      "After `open ``nested`` close` end",
    ].join("\n");

    const { masked, openFenceAtEnd } = scanMarkdownCodeStructure(src);
    expect(masked.length).toBe(src.length);
    expect(openFenceAtEnd).toBeNull();
    expect(masked).toContain("\\`not-code\\`");
    expect(masked).not.toContain("secret &amp;");
    expect(masked).not.toContain("const hidden");
    expect(masked).not.toContain("still inside tilde");
    expect(masked).toContain("After");
    expect(masked).toContain("end");
    expect(maskMarkdownCodeBlocksAndSpans(src)).toBe(masked);
  });

  it("closes unclosed streaming fences cleanly while ignoring complete fences", () => {
    expect(stabilizeStreamingMarkdown("```\nok\n```\n")).toBe("```\nok\n```\n");
    expect(stabilizeStreamingMarkdown("Intro:\n\n~~~py\nprint(1)")).toBe(
      "Intro:\n\n~~~py\nprint(1)\n~~~\n",
    );
    expect(stabilizeStreamingMarkdown("```ts\nconst x = 1;\n")).toBe(
      "```ts\nconst x = 1;\n```\n",
    );
  });

  it("sanitizes &amp; and restores escaped template mustaches only outside code", () => {
    const md = [
      "# Title &amp; Summary",
      "",
      "Use \\{\\{date\\}\\} &amp; `keep &amp; \\{\\{date\\}\\}`",
      "",
      "```sh",
      "echo 'keep &amp;' \\{\\{date\\}\\}",
      "```",
      "",
      "$$",
      "a &amp; b",
      "$$",
    ].join("\n");

    const sanitized = unescapeTemplateMustaches(sanitizeSerializedMarkdown(md));
    expect(sanitized).toContain("# Title & Summary");
    expect(sanitized).toContain("Use {{date}} & `keep &amp; \\{\\{date\\}\\}`");
    expect(sanitized).toContain("echo 'keep &amp;' \\{\\{date\\}\\}");
    expect(sanitized).toContain("a &amp; b");

    expect(
      mapMarkdownOutsideCode("a `b` c", (chunk) => chunk.toUpperCase()),
    ).toBe("A `b` C");
  });

  it("restores escaped block-ref ids without touching code fences or inline code", () => {
    const md = [
      "See ((blk\\_abc123)) and `((blk\\_inline))`.",
      "",
      "```ts",
      "const x = '((blk\\_fence))';",
      "```",
      "",
      "((nod\\_42))",
    ].join("\n");
    const out = sanitizeSerializedMarkdown(md);
    expect(out).toContain("See ((blk_abc123))");
    expect(out).toContain("((nod_42))");
    expect(out).toContain("`((blk\\_inline))`");
    expect(out).toContain("const x = '((blk\\_fence))';");
  });

  it("handles &lt; / &gt; early-exit sanitization for well-formed tables without touching prose entities", () => {
    const md = [
      "Prose keeps literal a &lt; b outside tables.",
      "",
      "| Left | Right |",
      "| --- | --- |",
      "| a &lt; b | c &gt; d |",
    ].join("\n");
    const out = sanitizeSerializedMarkdown(md);
    expect(out).toContain("Prose keeps literal a &lt; b outside tables.");
    expect(out).toContain("| a < b | c > d |");
  });

  it("restores escaped intraword underscores outside code/math without breaking double backslashes", () => {
    const md = [
      "Identifier FOO\\_BAR\\_BAZ and a\\_b\\_c\\_d and 中文\\_英文.",
      "Literal backslash foo\\\\_bar stays untouched.",
      "Inline code `foo\\_bar` and inline math $x\\_{i} + y\\_j$ stay untouched.",
      "",
      "```ts",
      "const kept = 'FOO\\_BAR\\_BAZ';",
      "```",
      "",
      "    const indented = 'A\\_B\\_C';",
      "",
      "$$",
      "m\\_{i} = a\\_b",
      "$$",
    ].join("\n");
    const out = sanitizeSerializedMarkdown(md);
    expect(out).toContain("Identifier FOO_BAR_BAZ and a_b_c_d and 中文_英文.");
    expect(out).toContain("Literal backslash foo\\\\_bar stays untouched.");
    expect(out).toContain("`foo\\_bar`");
    expect(out).toContain("$x\\_{i} + y\\_j$");
    expect(out).toContain("const kept = 'FOO\\_BAR\\_BAZ';");
    expect(out).toContain("    const indented = 'A\\_B\\_C';");
    expect(out).toContain("m\\_{i} = a\\_b");

    const protectedSpans = [
      "Math $$ x\\_1 + x\\_2 $$ stays intact.",
      "Link [FOO\\_BAR](https://example.com/FOO\\_BAR) and <https://example.com/A\\_B> keep URL targets intact.",
    ].join("\n");
    const protectedOut = sanitizeSerializedMarkdown(protectedSpans);
    expect(protectedOut).toContain("$$ x\\_1 + x\\_2 $$");
    expect(protectedOut).toContain("[FOO_BAR](https://example.com/FOO\\_BAR)");
    expect(protectedOut).toContain("<https://example.com/A\\_B>");
  });

  it("prevents unclosed tag-like &lt;T in one cell from leaking state into the next cell", () => {
    const md = [
      "| Col1 | Col2 |",
      "| --- | --- |",
      "| x &lt;T | c &gt; d |",
    ].join("\n");
    const out = sanitizeSerializedMarkdown(md);
    expect(out).toContain("| x &lt;T | c > d |");
  });
});
