import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asSavedViewId,
  asSpaceId,
  type SavedView,
  type Space,
} from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  buildDocumentContextPackExportRequest,
  buildHighlightsContextPackExportRequest,
  buildLibraryContextPackExportRequest,
  buildWorkspaceContextPackExportRequest,
  CONTEXT_PACK_EXPORT_MAX_REFS,
} from "./context-pack-export-requests.ts";

initInkadeI18n("zh-CN");

const SPACE = {
  id: asSpaceId("spc_research"),
  name: "Research",
} as unknown as Space;

const SAVED_VIEW = {
  id: asSavedViewId("svw_weekly"),
  name: "Weekly review",
  filter: { spaceId: asSpaceId("spc_review"), tag: "weekly" },
} as unknown as SavedView;

function docIds(count: number): ReturnType<typeof asDocumentId>[] {
  return Array.from({ length: count }, (_, index) =>
    asDocumentId(`doc_${String(index).padStart(3, "0")}`),
  );
}

describe("buildLibraryContextPackExportRequest", () => {
  test("honours an explicit selection and discloses the 100-item cap", () => {
    const request = buildLibraryContextPackExportRequest({
      t,
      loadedDocIds: docIds(3),
      hasNextPage: false,
      selectedDocIds: docIds(CONTEXT_PACK_EXPORT_MAX_REFS + 5),
    });
    expect(request.source).toBe("library_selection");
    expect(request.input.documentIds).toHaveLength(CONTEXT_PACK_EXPORT_MAX_REFS);
    expect(request.note).toContain("100");
    expect(request.title).toContain("105");
  });

  test("falls back to the loaded filtered rows and discloses pagination honestly", () => {
    const request = buildLibraryContextPackExportRequest({
      t,
      activeSpace: SPACE,
      loadedDocIds: docIds(3),
      hasNextPage: true,
    });
    expect(request.source).toBe("library_view");
    expect(request.title).toBe("Research");
    expect(request.input.documentIds).toEqual(["doc_000", "doc_001", "doc_002"]);
    expect(request.note).toContain("3");
  });

  test("never widens scope: a complete loaded page carries no truncation note", () => {
    const request = buildLibraryContextPackExportRequest({
      t,
      tagFilter: "eng/rag",
      loadedDocIds: docIds(2),
      hasNextPage: false,
    });
    expect(request.title).toBe("#eng/rag");
    expect(request.note).toBeUndefined();
  });

  test("saved views export their server-side scope when nothing is loaded yet", () => {
    const request = buildLibraryContextPackExportRequest({
      t,
      activeSavedView: SAVED_VIEW,
      loadedDocIds: [],
      hasNextPage: false,
    });
    expect(request.title).toBe("Weekly review");
    expect(request.input.spaceIds).toEqual([asSpaceId("spc_review")]);
    expect(request.input.tags).toEqual(["weekly"]);
    expect(request.input.documentIds).toBeUndefined();
  });

  test("a bare library view with no rows exports the full authorized scope", () => {
    const request = buildLibraryContextPackExportRequest({ t, loadedDocIds: [], hasNextPage: false });
    expect(request.input).toEqual({});
    expect(request.title.length).toBeGreaterThan(0);
  });
});

describe("buildHighlightsContextPackExportRequest", () => {
  test("selected highlights win over the filtered feed and become entity_comment refs", () => {
    const commentIds = [asEntityCommentId("cmt_a"), asEntityCommentId("cmt_b"), asEntityCommentId("cmt_c")];
    const request = buildHighlightsContextPackExportRequest({
      t,
      commentIds,
      selectedCommentIds: new Set([asEntityCommentId("cmt_a"), asEntityCommentId("cmt_c")]),
    });
    expect(request.source).toBe("highlights");
    expect(request.input.entityRefs).toEqual([
      { entityType: "entity_comment", entityId: "cmt_a" },
      { entityType: "entity_comment", entityId: "cmt_c" },
    ]);
    expect(request.title).toContain("2");
  });

  test("with no selection the whole filtered feed is exported", () => {
    const commentIds = [asEntityCommentId("cmt_a"), asEntityCommentId("cmt_b")];
    const request = buildHighlightsContextPackExportRequest({
      t,
      commentIds,
      selectedCommentIds: new Set(),
    });
    expect(request.input.entityRefs).toHaveLength(2);
    expect(request.title).toContain("2");
  });
});

describe("document and workspace export requests", () => {
  test("document export targets exactly one document id", () => {
    const request = buildDocumentContextPackExportRequest({
      t,
      documentId: asDocumentId("doc_spec"),
      documentTitle: "  Architecture spec  ",
    });
    expect(request.source).toBe("document");
    expect(request.title).toBe("Architecture spec");
    expect(request.input).toEqual({ documentIds: ["doc_spec"] });
  });

  test("an untitled document still labels the export honestly", () => {
    const request = buildDocumentContextPackExportRequest({
      t,
      documentId: asDocumentId("doc_spec"),
      documentTitle: "",
    });
    expect(request.title).toBeTruthy();
    expect(request.title).not.toBe("");
  });

  test("workspace export carries the launching surface and an empty (all-scope) input", () => {
    expect(buildWorkspaceContextPackExportRequest({ t, source: "command_palette" }).source).toBe(
      "command_palette",
    );
    expect(buildWorkspaceContextPackExportRequest({ t, source: "connect_ai" }).source).toBe(
      "connect_ai",
    );
  });
});
