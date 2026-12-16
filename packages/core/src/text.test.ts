import { describe, expect, it } from "bun:test";
import { stripMarkdownToExcerpt } from "./text.ts";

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
});
