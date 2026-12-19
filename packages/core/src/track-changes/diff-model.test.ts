import { describe, expect, it } from "bun:test";
import fc from "fast-check";
import {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  computeWordDiffTokens,
  reconstructMarkdownFromSuggestions,
  type SuggestionDecision,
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

  it("satisfies full-accept, full-reject, and single-hunk isolation invariants across arbitrary Markdown", () => {
    const lineArb = fc.oneof(
      fc.constant(""),
      fc.constant("# Heading"),
      fc.constant("## Section"),
      fc.constant("Paragraph alpha."),
      fc.constant("Paragraph beta."),
      fc.constant("中文段落一。"),
      fc.constant("- bullet item"),
      fc.constant("> [!NOTE]"),
      fc.constant("> [!IMPORTANT]"),
      fc.constant("> Callout body."),
      fc.string({ maxLength: 32 }).map((s) => s.replace(/[\r\n]/g, " ")),
    );
    const markdownArb = fc.array(lineArb, { minLength: 0, maxLength: 14 }).map((lines) => lines.join("\n"));

    fc.assert(
      fc.property(markdownArb, markdownArb, (oldMd, newMd) => {
        const model = buildInlineReviewModel(oldMd, newMd);

        const allAccepted: Record<string, SuggestionDecision> = {};
        const allRejected: Record<string, SuggestionDecision> = {};
        for (const hunk of model.hunks) {
          allAccepted[hunk.id] = "accepted";
          allRejected[hunk.id] = "rejected";
        }

        // 1) All accepted / pendingFallback="new" reconstructs newMarkdown verbatim.
        expect(reconstructMarkdownFromSuggestions(model.segments, allAccepted, "old")).toBe(newMd);
        expect(reconstructMarkdownFromSuggestions(model.segments, {}, "new")).toBe(newMd);

        // 2) All rejected / pendingFallback="old" reconstructs oldMarkdown verbatim.
        expect(reconstructMarkdownFromSuggestions(model.segments, allRejected, "new")).toBe(oldMd);
        expect(reconstructMarkdownFromSuggestions(model.segments, {}, "old")).toBe(oldMd);

        // 3) Hunk IDs are unique, and flipping one hunk from accepted to rejected changes only
        // that hunk ordinal while keeping every other segment intact.
        expect(new Set(model.hunks.map((h) => h.id)).size).toBe(model.hunks.length);
        if (model.hunks.length >= 2) {
          const targetIdx = Math.floor(model.hunks.length / 2);
          const targetHunk = model.hunks[targetIdx];
          if (targetHunk) {
            const singleFlip = { ...allAccepted, [targetHunk.id]: "rejected" as const };
            const flippedMd = reconstructMarkdownFromSuggestions(model.segments, singleFlip, "new");
            if (targetHunk.oldText !== targetHunk.newText) {
              expect(flippedMd).not.toBe(newMd);
            }
            const expectedParts: string[] = [];
            let hunkOrdinal = 0;
            for (const seg of model.segments) {
              if (seg.type === "unchanged") {
                expectedParts.push(seg.text);
              } else {
                const isTarget = hunkOrdinal === targetIdx;
                hunkOrdinal += 1;
                const chosen = isTarget ? seg.hunk.oldText : seg.hunk.newText;
                const lineCount = isTarget
                  ? (seg.hunk.oldLineCount ?? (chosen.length > 0 ? 1 : 0))
                  : (seg.hunk.newLineCount ?? (chosen.length > 0 ? 1 : 0));
                if (lineCount > 0 || chosen.length > 0) {
                  expectedParts.push(chosen);
                }
              }
            }
            expect(flippedMd).toBe(expectedParts.join("\n"));
          }
        }
      }),
      { numRuns: 200, seed: 20261219 },
    );
  });
});
