import { describe, expect, it } from "bun:test";
import {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  computeWordDiffTokens,
  reconstructMarkdownFromSuggestions,
} from "./diff-model.ts";

describe("packages/core track-changes diff-model", () => {
  it("computes word-level inline diff tokens for English and CJK text", () => {
    const tokens = computeWordDiffTokens(
      "Inkade supports fast search.",
      "Inkade supports CJK FTS5 search.",
    );
    expect(tokens.some((t) => t.kind === "delete" && t.text.includes("fast"))).toBe(true);
    const inserted = tokens
      .filter((t) => t.kind === "insert")
      .map((t) => t.text)
      .join("");
    expect(inserted).toContain("CJK");
    expect(inserted).toContain("FTS5");

    const cjkTokens = computeWordDiffTokens("旧版本摘要", "新版本摘要");
    expect(cjkTokens).toEqual([
      { kind: "delete", text: "旧" },
      { kind: "insert", text: "新" },
      { kind: "equal", text: "版本摘要" },
    ]);
  });

  it("splits markdown into unchanged segments and selective hunks with exact reconstruction", () => {
    const oldMd = ["# Title", "", "Paragraph one.", "", "Paragraph two."].join("\n");
    const newMd = ["# Title", "", "Paragraph one updated.", "", "Paragraph two.", "", "Added line."].join("\n");

    const model = buildInlineReviewModel(oldMd, newMd);
    expect(model.hunks).toHaveLength(2);
    expect(model.hunks[0]?.oldText).toBe("Paragraph one.");
    expect(model.hunks[0]?.newText).toBe("Paragraph one updated.");

    expect(
      reconstructMarkdownFromSuggestions(model.segments, {
        "hunk-1": "accepted",
        "hunk-2": "rejected",
      }),
    ).toBe(["# Title", "", "Paragraph one updated.", "", "Paragraph two."].join("\n"));

    expect(reconstructMarkdownFromSuggestions(model.segments, {}, "old")).toBe(oldMd);
    expect(reconstructMarkdownFromSuggestions(model.segments, {}, "new")).toBe(newMd);
  });

  it("keeps GFM callout headers attached to modified bodies and avoids cross-block heading stitching", () => {
    const oldMd = [
      "# Title",
      "",
      "> [!IMPORTANT]",
      "> Legacy body.",
      "",
      "## Hybrid Search Model",
    ].join("\n");
    const newMd = [
      "# Title",
      "",
      "> [!IMPORTANT]",
      "> Updated body.",
      "",
      "> [!TIP]",
      "> Inserted tip.",
      "",
      "## Hybrid Search Model (RRF)",
    ].join("\n");

    const model = buildInlineReviewModel(oldMd, newMd);
    expect(model.segments.some((s) => s.type === "unchanged" && s.text.endsWith("> [!IMPORTANT]"))).toBe(false);

    const headingTokens = computeLineAwareDiffTokens(
      "## Hybrid Search Model",
      "> [!TIP]\n> Inserted tip.\n\n## Hybrid Search Model (RRF)",
    );
    expect(
      headingTokens.some((tok) => tok.kind === "equal" && tok.text.includes("## Hybrid Search Model")),
    ).toBe(true);
    expect(reconstructMarkdownFromSuggestions(model.segments, {}, "old")).toBe(oldMd);
    expect(reconstructMarkdownFromSuggestions(model.segments, {}, "new")).toBe(newMd);
  });

  it("conserves both sides when a single line changes block marker", () => {
    const cases: ReadonlyArray<readonly [string, string]> = [
      ["- bullet item", "---"],
      ["- bullet", "> [!TIP]"],
      ["> quoted", "- bullet"],
      ["## Heading", "Paragraph text"],
    ];

    for (const [oldText, newText] of cases) {
      const tokens = computeLineAwareDiffTokens(oldText, newText);
      const rebuiltOld = tokens
        .filter((token) => token.kind !== "insert")
        .map((token) => token.text)
        .join("");
      const rebuiltNew = tokens
        .filter((token) => token.kind !== "delete")
        .map((token) => token.text)
        .join("");

      expect(rebuiltOld).toBe(oldText);
      expect(rebuiltNew).toBe(newText);
      expect(tokens.some((token) => token.text.includes("\n"))).toBe(false);
    }
  });
});
