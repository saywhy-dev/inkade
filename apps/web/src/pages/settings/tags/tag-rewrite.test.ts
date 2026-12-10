import { describe, expect, test } from "bun:test";
import { asDocumentId, type DocumentSummary } from "@inkade/core";
import {
  canApplyTagRewrite,
  normalizeTag,
  planTagRewrite,
  rewriteDocumentTags,
} from "./tag-rewrite.ts";

function makeDoc(tags: readonly string[], id = "doc_tag_1"): Pick<DocumentSummary, "id" | "tags"> {
  return { id: asDocumentId(id), tags };
}

describe("tag governance rewrite", () => {
  test("normalizes leading hashes and whitespace", () => {
    expect(normalizeTag("  ##research  ")).toBe("research");
    expect(normalizeTag("#")).toBe("");
  });

  test("rename replaces in place and de-duplicates collisions", () => {
    expect(rewriteDocumentTags(["research", "notes"], { mode: "rename", sourceTag: "research", nextTag: "deep-research" })).toEqual([
      "deep-research",
      "notes",
    ]);
    // Target already present -> collapse the duplicate while preserving order.
    expect(
      rewriteDocumentTags(["research", "deep-research", "notes"], {
        mode: "rename",
        sourceTag: "research",
        nextTag: "deep-research",
      }),
    ).toEqual(["deep-research", "notes"]);
  });

  test("merge behaves like rename and is case-insensitive on the source match", () => {
    expect(rewriteDocumentTags(["Research", "notes"], { mode: "merge", sourceTag: "research", nextTag: "inbox" })).toEqual([
      "inbox",
      "notes",
    ]);
  });

  test("clear removes only the source tag", () => {
    expect(rewriteDocumentTags(["research", "notes"], { mode: "clear", sourceTag: "research" })).toEqual(["notes"]);
  });

  test("returns the same reference when nothing changes (no-op writes are skipped)", () => {
    const tags: readonly string[] = ["notes"];
    expect(rewriteDocumentTags(tags, { mode: "clear", sourceTag: "research" })).toBe(tags);
    expect(rewriteDocumentTags(tags, { mode: "rename", sourceTag: "notes", nextTag: "" })).toBe(tags);
    expect(rewriteDocumentTags(tags, { mode: "rename", sourceTag: "notes", nextTag: "notes" })).toBe(tags);
    expect(rewriteDocumentTags(tags, { mode: "clear", sourceTag: "   " })).toBe(tags);
  });

  test("planTagRewrite only lists documents that actually change", () => {
    const plan = planTagRewrite(
      [
        makeDoc(["research", "notes"], "doc_a"),
        makeDoc(["notes"], "doc_b"),
        makeDoc(["#research"], "doc_c"),
      ],
      { mode: "clear", sourceTag: "research" },
    );
    expect(plan.map((step) => step.documentId)).toEqual([asDocumentId("doc_a"), asDocumentId("doc_c")]);
    expect(plan[0]?.tags).toEqual(["notes"]);
    expect(plan[1]?.tags).toEqual([]);
  });

  test("canApplyTagRewrite guards empty and unchanged input", () => {
    expect(canApplyTagRewrite({ mode: "rename", sourceTag: "research", nextTag: "  " })).toBe(false);
    expect(canApplyTagRewrite({ mode: "rename", sourceTag: "research", nextTag: "research" })).toBe(false);
    expect(canApplyTagRewrite({ mode: "merge", sourceTag: "research", nextTag: "inbox" })).toBe(true);
    expect(canApplyTagRewrite({ mode: "clear", sourceTag: "research" })).toBe(true);
    expect(canApplyTagRewrite({ mode: "clear", sourceTag: "  " })).toBe(false);
  });
});
