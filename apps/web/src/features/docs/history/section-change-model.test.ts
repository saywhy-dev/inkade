import { describe, expect, it } from "bun:test";
import {
  buildSectionChangeStats,
  findHunkIndex,
  parseSectionHeadings,
} from "./section-change-model.ts";

const OLD_MD = [
  "# Inkade Guide",
  "",
  "Intro paragraph.",
  "",
  "## Search",
  "",
  "Old search body.",
  "",
  "### Hybrid",
  "",
  "Old hybrid body.",
  "",
  "## Tasks",
  "",
  "Old tasks body.",
].join("\n");

const NEW_MD = [
  "# Inkade Guide",
  "",
  "Intro paragraph revised.",
  "",
  "## Search",
  "",
  "New search body.",
  "",
  "### Hybrid",
  "",
  "New hybrid body with FTS5.",
  "",
  "## Tasks",
  "",
  "Old tasks body.",
].join("\n");

describe("section-change-model", () => {
  it("parses only H1–H3 headings and ignores fenced-code hashes", () => {
    const md = [
      "# Title",
      "",
      "```md",
      "# Not a heading",
      "## Nor this",
      "```",
      "",
      "## Real section",
      "",
      "#### Too deep",
    ].join("\n");
    const headings = parseSectionHeadings(md);
    expect(headings).toHaveLength(2);
    expect(headings[0]?.level).toBe(1);
    expect(headings[0]?.title).toBe("Title");
    expect(headings[1]?.level).toBe(2);
    expect(headings[1]?.title).toBe("Real section");
  });

  it("groups hunks by their enclosing section and counts additions/deletions", () => {
    const { headings, hunks, stats } = buildSectionChangeStats(OLD_MD, NEW_MD);
    expect(headings.map((h) => h.title)).toEqual(["Inkade Guide", "Search", "Hybrid", "Tasks"]);
    expect(hunks.length).toBeGreaterThan(0);
    expect(stats.length).toBeGreaterThanOrEqual(3);

    const hybrid = stats.find((s) => s.heading === "Hybrid");
    expect(hybrid).toBeDefined();
    expect(hybrid?.hunkIds.length).toBeGreaterThan(0);
    expect(hybrid?.additions).toBeGreaterThan(0);

    // Unchanged "Tasks" section must not appear as a change group.
    expect(stats.some((s) => s.heading === "Tasks")).toBe(false);
  });

  it("assigns a preamble hunk before the first heading to the synthetic preamble group", () => {
    const oldMd = ["# Title", "", "old intro"].join("\n");
    const newMd = ["preamble before title", "", "# Title", "", "old intro"].join("\n");
    const { stats } = buildSectionChangeStats(oldMd, newMd);
    expect(stats.some((s) => s.key === "preamble")).toBe(true);
  });

  it("counts line-level additions and deletions instead of word token counts", () => {
    const oldMd = ["# Section", "", "alpha beta gamma delta"].join("\n");
    const newMd = ["# Section", "", "alpha ONE two THREE delta"].join("\n");
    const { stats } = buildSectionChangeStats(oldMd, newMd);
    const sec = stats.find((s) => s.heading === "Section");
    expect(sec).toBeDefined();
    expect(sec?.additions).toBe(1);
    expect(sec?.deletions).toBe(1);
  });

  it("finds a hunk index by id and returns -1 when missing", () => {
    const { hunks } = buildSectionChangeStats(OLD_MD, NEW_MD);
    const firstId = hunks[0]?.id ?? "";
    expect(findHunkIndex(hunks, firstId)).toBe(0);
    expect(findHunkIndex(hunks, "hunk-does-not-exist")).toBe(-1);
  });

  it("returns no stats for identical documents", () => {
    const { hunks, stats } = buildSectionChangeStats(OLD_MD, OLD_MD);
    expect(hunks).toHaveLength(0);
    expect(stats).toHaveLength(0);
  });
});
