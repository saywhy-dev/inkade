import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asWorkspaceId,
  type CommentColor,
  type DocumentSummary,
  type EntityCommentListItem,
  type SavedView,
  type Space,
} from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import {
  COMMENT_COLOR_LABEL_KEYS,
  filterLibraryComments,
  formatSavedViewSummary,
  isEntityDiscussionComment,
  parseDocumentIcon,
  parseLibrarySpaceIdParam,
  parseLibraryViewParam,
  resolveCommentColorLabelKey,
  resolveDocumentStatusBadgeSpec,
  resolveLibraryRowMicroIndicators,
  resolveSavedViewAction,
  selectJumpBackInDocuments,
} from "./library-helpers.ts";

function lookupKey(catalog: Record<string, unknown>, dotted: string): unknown {
  let cursor: unknown = catalog;
  for (const part of dotted.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

describe("Library deep-link params & highlight color i18n mapping", () => {
  test("parses library view and spaceId query parameters safely", () => {
    expect(parseLibraryViewParam("trash")).toBe("trash");
    expect(parseLibraryViewParam("  HIGHLIGHTS  ")).toBe("highlights");
    expect(parseLibraryViewParam("projects")).toBe("projects");
    expect(parseLibraryViewParam("comments")).toBe("highlights");
    expect(parseLibraryViewParam("tasks")).toBeNull();
    expect(parseLibraryViewParam("TASKS")).toBeNull();
    expect(parseLibraryViewParam(["tasks", "trash"])).toBeNull();
    expect(parseLibraryViewParam("documents")).toBe("documents");
    expect(parseLibraryViewParam("unknown")).toBeNull();
    expect(parseLibraryViewParam(undefined)).toBeNull();

    expect(parseLibrarySpaceIdParam("spc_work")).toBe(asSpaceId("spc_work"));
    expect(parseLibrarySpaceIdParam(["spc_reading"])).toBe(asSpaceId("spc_reading"));
    expect(parseLibrarySpaceIdParam("   ")).toBeNull();
    expect(parseLibrarySpaceIdParam(undefined)).toBeNull();
  });

  test("maps all 6 comment colors to symmetric zh-CN and en-US i18n keys", () => {
    const colors: readonly CommentColor[] = ["amber", "rose", "emerald", "sky", "violet", "slate"];
    expect(Object.keys(COMMENT_COLOR_LABEL_KEYS).sort()).toEqual([...colors].sort());

    for (const color of colors) {
      const key = resolveCommentColorLabelKey(color);
      const zhVal = lookupKey(zhCN, key);
      const enVal = lookupKey(enUS, key);
      expect(typeof zhVal).toBe("string");
      expect(typeof enVal).toBe("string");
      expect((zhVal as string).trim().length).toBeGreaterThan(0);
      expect((enVal as string).trim().length).toBeGreaterThan(0);
    }
  });

  test("resolves Library document row micro-indicators (pinned, threads, highlights, tasks, kind) capped at 3 glyphs", () => {
    const base = {
      id: asDocumentId("doc_1"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      title: "Spec",
      slug: "spec",
      dailyDate: null,
      excerpt: "",
      tags: [] as readonly string[],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-08T00:00:00.000Z",
    };

    const article: DocumentSummary = { ...base, kind: "article" , visibility: "user", trustTier: "owner_authored", ownerAttestedAt: null, ownerAttestedBy: null, ownerAttestedHash: null, triage: null, icon: null, docStatus: null, sourceUrl: null, sourceMeta: null, properties: null, trashGeneration: null };
    const pinnedClip: DocumentSummary = { ...base, kind: "clip", pinned: true , visibility: "user", trustTier: "owner_authored", ownerAttestedAt: null, ownerAttestedBy: null, ownerAttestedHash: null, triage: null, icon: null, docStatus: null, sourceUrl: null, sourceMeta: null, properties: null, trashGeneration: null };
    const outline: DocumentSummary = { ...base, kind: "outline" , visibility: "user", trustTier: "owner_authored", ownerAttestedAt: null, ownerAttestedBy: null, ownerAttestedHash: null, triage: null, icon: null, docStatus: null, sourceUrl: null, sourceMeta: null, properties: null, trashGeneration: null };

    expect(resolveLibraryRowMicroIndicators(article)).toEqual([]);
    expect(resolveLibraryRowMicroIndicators(pinnedClip)).toEqual(["pinned", "clip"]);
    expect(resolveLibraryRowMicroIndicators(outline)).toEqual(["outline"]);

    expect(
      resolveLibraryRowMicroIndicators(article, {
        hasLinkedThreads: true,
        hasHighlights: true,
        hasTasks: true,
      }),
    ).toEqual(["threads", "highlights", "tasks"]);

    expect(
      resolveLibraryRowMicroIndicators(pinnedClip, {
        hasLinkedThreads: true,
        hasHighlights: true,
        hasTasks: true,
      }),
    ).toEqual(["pinned", "threads", "highlights"]);

    for (const key of ["hasLinkedThreads", "hasHighlights", "hasTasks"] as const) {
      expect(zhCN.mobile.library[key].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.library[key].trim().length).toBeGreaterThan(0);
    }
  });

  test("resolves doc.icon (emoji + preset icon key), doc.docStatus badge specs, and anchorKind='document' helpers", () => {
    expect(parseDocumentIcon("📝")).toEqual({ kind: "emoji", glyph: "📝" });
    expect(parseDocumentIcon("FileText")).toEqual({ kind: "solar", name: "FileText" });
    expect(parseDocumentIcon("BookOpen")).toEqual({ kind: "solar", name: "BookOpen" });
    expect(parseDocumentIcon("unknown-token")).toBeNull();
    expect(parseDocumentIcon(null)).toBeNull();

    for (const status of ["draft", "active", "evergreen", "archived"] as const) {
      const spec = resolveDocumentStatusBadgeSpec(status);
      expect(spec).not.toBeNull();
      expect(typeof lookupKey(zhCN, spec!.key)).toBe("string");
      expect(typeof lookupKey(enUS, spec!.key)).toBe("string");
    }
    expect(resolveDocumentStatusBadgeSpec(null)).toBeNull();

    expect(isEntityDiscussionComment({ anchorKind: "entity", quote: "" })).toBe(true);
    expect(isEntityDiscussionComment({ anchorKind: "text_quote", quote: "   " })).toBe(true);
    expect(isEntityDiscussionComment({ anchorKind: "text_quote", quote: "Exact sentence" })).toBe(false);

    const comments: readonly EntityCommentListItem[] = [
      {
        id: asEntityCommentId("cmt_doc"),
        workspaceId: asWorkspaceId("ws_1"),
        spaceId: asSpaceId("spc_1"),
        targetType: "document",
        targetId: asDocumentId("doc_1"),
        parentId: null,
        anchorKind: "entity",
        color: "sky",
        anchor: null,
        bodyMarkdown: "Whole-document feedback",
        authorType: "human",
        authorId: null,
        authorName: "You",
        trustTier: "owner_authored",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        status: "open",
        resolvedAt: null,
        resolvedByType: null,
        version: 1,
        createdAt: "2026-12-08T01:00:00.000Z",
        updatedAt: "2026-12-08T01:00:00.000Z",
        deletedAt: null,
        targetTitle: "Spec",
        targetTags: [],
      },
      {
        id: asEntityCommentId("cmt_q"),
        workspaceId: asWorkspaceId("ws_1"),
        spaceId: asSpaceId("spc_1"),
        targetType: "document",
        targetId: asDocumentId("doc_1"),
        parentId: null,
        anchorKind: "text_quote",
        color: "amber",
        anchor: { quote: "Exact quote" },
        bodyMarkdown: "",
        authorType: "human",
        authorId: null,
        authorName: "You",
        trustTier: "owner_authored",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        status: "open",
        resolvedAt: null,
        resolvedByType: null,
        version: 1,
        createdAt: "2026-12-08T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
        deletedAt: null,
        targetTitle: "Spec",
        targetTags: [],
      },
    ];
    expect(filterLibraryComments(comments).map((c) => c.id as string)).toEqual(["cmt_doc", "cmt_q"]);
    expect(
      filterLibraryComments(comments, { anchorKind: "entity" }).map((c) => c.id as string),
    ).toEqual(["cmt_doc"]);
  });

  test("selects Jump Back In documents prioritizing active reading progress then recency, excluding daily & trashed", () => {
    const base: DocumentSummary = {
      id: asDocumentId("doc_base"),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title: "Base",
      slug: "base",
      dailyDate: null,
      excerpt: "",
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      properties: null,
      trashGeneration: null,
    };
    const docs: readonly DocumentSummary[] = [
      { ...base, id: asDocumentId("doc_daily"), kind: "outline", dailyDate: "2026-12-08", updatedAt: "2026-12-09T00:00:00.000Z" },
      { ...base, id: asDocumentId("doc_trashed"), trashedAt: "2026-12-08T00:00:00.000Z", updatedAt: "2026-12-09T00:00:00.000Z" },
      { ...base, id: asDocumentId("doc_recent"), updatedAt: "2026-12-08T12:00:00.000Z" },
      { ...base, id: asDocumentId("doc_in_progress"), updatedAt: "2026-12-06T12:00:00.000Z" },
      { ...base, id: asDocumentId("doc_finished"), updatedAt: "2026-12-07T12:00:00.000Z" },
    ];
    const items = selectJumpBackInDocuments(
      docs,
      { doc_in_progress: 0.45, doc_finished: 1 },
      4,
    );
    expect(items.map((item) => item.doc.id as string)).toEqual([
      "doc_in_progress",
      "doc_recent",
      "doc_finished",
    ]);
    expect(items[0]?.readingProgress).toBe(0.45);
  });

  test("resolves read-only Saved View actions and summary text across document, project, and task targets", () => {
    const spcId = asSpaceId("spc_research");
    const spaceById = new Map<Space["id"], Space>([
      [
        spcId,
        {
          id: spcId,
          workspaceId: asWorkspaceId("ws_1"),
          parentId: null,
          slug: "research",
          name: "Research",
          icon: null,
          color: null,
          defaultKind: null,
          guidanceDocId: null,
          sortOrder: 0,
          archivedAt: null,
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    ]);
    const docView: SavedView = {
      id: asSavedViewId("viw_docs"),
      workspaceId: asWorkspaceId("ws_1"),
      targetEntityType: "document",
      name: "Research Clips",
      filter: { spaceId: spcId, kind: "clip", tag: "ai", sortBy: "title" },
      displayMode: "grid",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const taskView: SavedView = {
      ...docView,
      id: asSavedViewId("viw_tasks"),
      targetEntityType: "task",
      name: "Sprint Tasks",
      filter: {},
    };
    expect(resolveSavedViewAction(docView)).toEqual({
      kind: "documents",
      spaceId: spcId,
      kindFilter: "clip",
      sortMode: "title",
      tag: "ai",
    });
    expect(resolveSavedViewAction(taskView)).toEqual({ kind: "tasks" });
    expect(
      formatSavedViewSummary(docView, {
        spaceById,
        allSpacesLabel: "All Spaces",
        documentsLabel: "Documents",
        tasksLabel: "Tasks",
        projectsLabel: "Projects",
        kindLabels: { article: "Article", outline: "Outline", clip: "Clip" },
      }),
    ).toBe("Research · Clip · #ai");

    const richDocView: SavedView = {
      ...docView,
      filter: {
        spaceId: spcId,
        kind: "article",
        tag: "deep",
        pinnedOnly: true,
        unreadOnly: true,
        query: "sync",
        sortBy: "createdAt",
        sortDir: "asc",
        rules: [{ dimId: "tag", operator: "is", values: ["deep"] }],
      },
    };
    expect(resolveSavedViewAction(richDocView)).toEqual({
      kind: "documents",
      spaceId: spcId,
      kindFilter: "article",
      sortMode: "created",
      sortDir: "asc",
      tag: "deep",
      pinnedOnly: true,
      unreadOnly: true,
      query: "sync",
      hasPartialSupport: true,
    });

    const prjId = asProjectId("prj_1");
    const filteredTaskView: SavedView = {
      ...taskView,
      filter: {
        taskFilter: {
          projectId: prjId,
          status: "open",
        },
      },
    };
    expect(resolveSavedViewAction(filteredTaskView)).toEqual({
      kind: "tasks",
      projectId: prjId,
      taskFilter: { projectId: prjId, status: "open" },
      hasPartialSupport: true,
    });
  });
});
