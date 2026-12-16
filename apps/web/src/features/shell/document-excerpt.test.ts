import { describe, expect, it } from "bun:test";
import { getDocumentExcerpt, stripMarkdownSyntax } from "./document-excerpt.ts";

describe("document-excerpt", () => {
  it("strips real HTML tags and leading blockquotes while preserving comparisons and arrows", () => {
    const md = [
      "> Context quote",
      ">= 85% success rate",
      "Target < 2s 延迟 > 0 on path a -> b with <em class=\"hint\">verified</em> metrics",
    ].join("\n");

    const plain = stripMarkdownSyntax(md);
    expect(plain).toBe(
      "Context quote >= 85% success rate Target < 2s 延迟 > 0 on path a -> b with verified metrics",
    );

    const excerpt = getDocumentExcerpt({
      title: "Latency Targets",
      excerpt: "",
      contentMarkdown: `# Latency Targets\n\n>= 85% & < 2s 延迟 > 0 -> ready`,
    });
    expect(excerpt).toBe(">= 85% & < 2s 延迟 > 0 -> ready");
  });
});
