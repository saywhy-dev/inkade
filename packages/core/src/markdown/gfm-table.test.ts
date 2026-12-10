import { describe, expect, it } from "bun:test";
import { sanitizeSerializedMarkdown } from "./code-mask.ts";
import { findRaggedTableLineIndexes, matchRaggedTableBlock } from "./gfm-table.ts";

const RAGGED = "| a\\|b | c &amp; d |\n| --- |\n| R&amp;D [x] | snake_case |";

describe("matchRaggedTableBlock", () => {
  it("claims a block whose header and delimiter cell counts disagree", () => {
    expect(matchRaggedTableBlock(RAGGED)).toBe(RAGGED);
  });

  it("stops at the first non-table line", () => {
    expect(matchRaggedTableBlock(`${RAGGED}\n\nTail paragraph.`)).toBe(RAGGED);
    expect(matchRaggedTableBlock(`${RAGGED}\nnot a row`)).toBe(RAGGED);
  });

  it("leaves well-formed GFM tables and plain prose alone", () => {
    expect(matchRaggedTableBlock("| a | b |\n| --- | --- |\n| 1 | 2 |")).toBeNull();
    expect(matchRaggedTableBlock("Just prose\n| --- |")).toBeNull();
    expect(matchRaggedTableBlock("| a |\n| --- |")).toBeNull();
  });
});

describe("findRaggedTableLineIndexes", () => {
  it("marks every line of each ragged block and nothing else", () => {
    const lines = ["intro", ...RAGGED.split("\n"), "tail", ...RAGGED.split("\n")];
    expect([...findRaggedTableLineIndexes(lines)]).toEqual([1, 2, 3, 5, 6, 7]);
  });
});

describe("sanitizeSerializedMarkdown ragged table verbatim", () => {
  it("never rewrites entities inside a ragged block but still unescapes prose", () => {
    const out = sanitizeSerializedMarkdown(`${RAGGED}\n\nProse Q&amp;A.`);
    expect(out).toContain("| R&amp;D [x] | snake_case |");
    expect(out).toContain("Prose Q&A.");
  });

  it("still unescapes entities in a well-formed table cell", () => {
    const out = sanitizeSerializedMarkdown("| a &amp; b | c |\n| --- | --- |\n| 1 | 2 |");
    expect(out).toContain("| a & b | c |");
  });
});
