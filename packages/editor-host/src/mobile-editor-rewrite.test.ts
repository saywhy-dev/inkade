import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import {
  applyRewriteToMarkdown,
  applyRewriteToOutlineNodes,
  checkRewriteExpectedVersion,
  parseRewriteRequestExpectedVersion,
  validateRewriteExpectedVersions,
} from "./mobile-editor-rewrite.ts";

describe("mobile-editor-rewrite version & conflict guards", () => {
  test("extracts optional expectedVersion from requestId and rejects VERSION_MISMATCH", () => {
    expect(parseRewriteRequestExpectedVersion("rw_v7_1700000000_1")).toBe(7);
    expect(parseRewriteRequestExpectedVersion("rw_1700000000_1")).toBeNull();
    expect(parseRewriteRequestExpectedVersion(undefined)).toBeNull();

    expect(checkRewriteExpectedVersion(7, 7)).toBeNull();
    expect(checkRewriteExpectedVersion(8, 7)).toBe("VERSION_MISMATCH");
    expect(checkRewriteExpectedVersion(8, null)).toBeNull();
    expect(checkRewriteExpectedVersion(8, -1)).toBe("VERSION_MISMATCH");

    expect(validateRewriteExpectedVersions(7, 7, "rw_v7_1700000000_1")).toEqual({
      ok: true,
      expectedVersion: 7,
    });
    expect(validateRewriteExpectedVersions(7, 8, "rw_v7_1700000000_1")).toEqual({
      ok: false,
      error: "VERSION_MISMATCH",
    });
    expect(validateRewriteExpectedVersions(8, 8, "rw_v7_1700000000_1")).toEqual({
      ok: false,
      error: "VERSION_MISMATCH",
    });
    expect(validateRewriteExpectedVersions(5, undefined, "req_legacy_1")).toEqual({
      ok: true,
      expectedVersion: 5,
    });
  });

  test("rejects missing and ambiguous matches without partial mutation", () => {
    const md = "First clause.\n\nSecond repeat.\n\nSecond repeat.";
    const missing = applyRewriteToMarkdown({
      markdown: md,
      originalText: "missing clause",
      rewrittenText: "new",
    });
    expect(missing).toEqual({
      applied: false,
      nextMarkdown: md,
      error: "MATCH_NOT_FOUND",
    });

    const ambiguous = applyRewriteToMarkdown({
      markdown: md,
      originalText: "Second repeat",
      rewrittenText: "new",
    });
    expect(ambiguous).toEqual({
      applied: false,
      nextMarkdown: md,
      error: "AMBIGUOUS_MATCH",
    });

    const docId = asDocumentId("doc_rw_guard");
    const outlineConflict = applyRewriteToOutlineNodes({
      documentId: docId,
      nodes: [
        {
          id: asOutlineNodeId("nod_1"),
          documentId: docId,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Repeated target line",
          contentText: "Repeated target line",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
        },
        {
          id: asOutlineNodeId("nod_2"),
          documentId: docId,
          parentNodeId: null,
          orderKey: "a1",
          contentMarkdown: "Repeated target line",
          contentText: "Repeated target line",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
        },
      ],
      originalText: "Repeated target",
      rewrittenText: "Updated",
    });
    expect(outlineConflict.applied).toBe(false);
    expect(outlineConflict.error).toBe("AMBIGUOUS_MATCH");
    expect(outlineConflict.operations).toEqual([]);
  });
});
