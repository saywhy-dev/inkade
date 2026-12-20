import { describe, expect, test } from "bun:test";
import { buildCompactDiffPreview, computeRevisionDiff } from "./index.ts";

describe("computeRevisionDiff", () => {
  test("computes additions, deletions, hunks, and unifiedPatch", () => {
    const prev = "# Report\n\nLine 1\nLine 2\nLine 3\n";
    const next = "# Report\n\nLine 1\nLine 2 edited\nLine 3\nLine 4\n";

    const diff = computeRevisionDiff(prev, next, { filename: "report.md" });
    expect(diff.additions).toBe(2);
    expect(diff.deletions).toBe(1);
    expect(diff.hunks.length).toBe(1);
    expect(diff.unifiedPatch).toContain("-Line 2");
    expect(diff.unifiedPatch).toContain("+Line 2 edited");
    expect(diff.unifiedPatch).toContain("+Line 4");
  });

  test("buildCompactDiffPreview handles large bodies without running full Myers diff", () => {
    const sharedTail = `${"line content ".repeat(10)}\n`.repeat(1_000);
    const oldMd = `old header\n${sharedTail}`;
    const newMd = `new header\n${sharedTail}`;
    const preview = buildCompactDiffPreview(oldMd, newMd, 120);
    expect(preview.oldSnippet).toContain("old header");
    expect(preview.newSnippet).toContain("new header");
    expect(preview.oldSnippet.length).toBeLessThanOrEqual(120);
    expect(preview.newSnippet.length).toBeLessThanOrEqual(120);

    const same = buildCompactDiffPreview(oldMd, oldMd, 80);
    expect(same.oldSnippet).toBe(same.newSnippet);
  });
});
