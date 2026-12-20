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
    expect(matchRaggedTableBlock("a | b\n--- | ---\n1 | 2")).toBeNull();
    expect(matchRaggedTableBlock("| `a | b` | c |\n| --- | --- |\n| 1 | 2 |")).toBeNull();
    expect(matchRaggedTableBlock("| a | b |\n| --- | --- |\n| x\\\\|y |")).toBeNull();
  });

  it("claims 1-column header with multi-column delimiter", () => {
    const ragged = "| A |\n| --- | --- |\n| 1 | 2 |";
    expect(matchRaggedTableBlock(ragged)).toBe(ragged);
  });

  it("claims body/tail rows with missing or extra columns even when header matches delimiter", () => {
    const tailShort = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 |";
    const tailLong = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 | 5 |";
    const midShort = "| A | B | C |\n| --- | --- | --- |\n| 1 | 2 |\n| 4 | 5 | 6 |";
    const singleCellEscapedPipe = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| x\\|y |";
    const oddBackslashPipe = "| A | B |\n| --- | --- |\n| 1 | 2 |\n| a\\\\\\|b |";
    const noOuterExtra = "a | b\n--- | ---\n1 | 2 | 3";
    expect(matchRaggedTableBlock(tailShort)).toBe(tailShort);
    expect(matchRaggedTableBlock(tailLong)).toBe(tailLong);
    expect(matchRaggedTableBlock(midShort)).toBe(midShort);
    expect(matchRaggedTableBlock(singleCellEscapedPipe)).toBe(singleCellEscapedPipe);
    expect(matchRaggedTableBlock(oddBackslashPipe)).toBe(oddBackslashPipe);
    expect(matchRaggedTableBlock(noOuterExtra)).toBe(noOuterExtra);
  });

  it("preserves CRLF prefixes when matching ragged blocks verbatim", () => {
    const crlf = "| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n| 3 |\r\n\r\ntail";
    expect(matchRaggedTableBlock(crlf)).toBe("| A | B |\r\n| --- | --- |\r\n| 1 | 2 |\r\n| 3 |\r");
  });

  it("ignores CommonMark 4-space and tab indented code blocks containing pipe rows", () => {
    const indentedRagged = "    | A | B |\n    | --- |\n    | 1 | 2 |";
    const tabRagged = "\t| A | B |\n\t| --- |\n\t| 1 |";
    expect(matchRaggedTableBlock(indentedRagged)).toBeNull();
    expect(matchRaggedTableBlock(tabRagged)).toBeNull();
  });
});

describe("findRaggedTableLineIndexes", () => {
  it("marks every line of each ragged block and nothing else", () => {
    const lines = ["intro", ...RAGGED.split("\n"), "tail", ...RAGGED.split("\n")];
    expect([...findRaggedTableLineIndexes(lines)]).toEqual([1, 2, 3, 5, 6, 7]);
  });

  it("marks tail-ragged tables and skips well-formed tables with even-backslash pipes", () => {
    const lines = [
      "| A | B |",
      "| --- | --- |",
      "| a\\\\|b |",
      "",
      "| A | B |",
      "| --- | --- |",
      "| 1 | 2 |",
      "| 3 | 4 | 5 |",
    ];
    expect([...findRaggedTableLineIndexes(lines)]).toEqual([4, 5, 6, 7]);
  });

  it("does not mark 4-space or tab indented code blocks as ragged tables", () => {
    const lines = [
      "    | A | B |",
      "    | --- |",
      "    | 1 | 2 |",
      "",
      "\t| C | D |",
      "\t| --- |",
      "\t| 3 |",
    ];
    expect([...findRaggedTableLineIndexes(lines)]).toEqual([]);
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

  it("preserves &amp; in inline code and restores non-tag comparisons while keeping tag-like &lt;tag&gt; escaped", () => {
    const input = [
      "| Expr | Code | Tag | Br |",
      "| --- | --- | --- | --- |",
      "| a &lt;= b &amp;&amp; c &gt;= d | `x &amp; y` | &lt;T&gt; &lt;script&gt;alert(1)&lt;/script&gt; | 1<BR>2<br/>3 |",
    ].join("\n");
    const out = sanitizeSerializedMarkdown(input);
    expect(out).toContain("| a <= b && c >= d |");
    expect(out).toContain("| `x &amp; y` |");
    expect(out).toContain("| &lt;T&gt; &lt;script&gt;alert(1)&lt;/script&gt; |");
    expect(out).toContain("| 1<br>2<br>3 |");
  });

  it("never rewrites comparisons, entities, or <BR> inside a ragged table block", () => {
    const ragged = [
      "| Expr | Note |",
      "| --- | --- |",
      "| a &lt; b | 1<BR>2 |",
      "| only-one |",
    ].join("\n");
    expect(sanitizeSerializedMarkdown(ragged)).toBe(ragged);
  });

  it("does not misclassify tables inside fenced code blocks as ragged or rewrite their entities", () => {
    const md = [
      "```md",
      "| A | B |",
      "| --- | --- |",
      "| a &lt; b | 1 &amp; 2 |",
      "```",
      "",
      "| C | D |",
      "| --- | --- |",
      "| x &lt; y | Q&amp;A |",
    ].join("\n");
    const out = sanitizeSerializedMarkdown(md);
    expect(out).toContain("| a &lt; b | 1 &amp; 2 |");
    expect(out).toContain("| x < y | Q&A |");
  });
});
