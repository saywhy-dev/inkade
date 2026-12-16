import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { runCommandPaletteSearch } from "./command-filters.ts";
import {
  groupSearchHitsByEntity,
  isBlankDailyDoc,
  isCommandQuery,
  matchSpaceByQuery,
  parseTodoQuickAddQuery,
  readRecentVisitMap,
  recordRecentDocVisit,
  stripCommandQueryPrefix,
} from "./command-helpers.ts";

function makeSpace(id: string, slug: string, name: string): Space {
  const now = "2026-12-01T00:00:00.000Z";
  return {
    id: asSpaceId(id),
    workspaceId: asWorkspaceId("ws_default"),
    slug,
    name,
    parentId: null,
    sortOrder: 0,
    archivedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function makeDailyOutlineDoc(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return makeTestDoc({
    id: asDocumentId("doc_1"),
    spaceId: asSpaceId("spc_daily"),
    kind: "outline",
    title: "2026-12-01",
    slug: "2026-12-01",
    dailyDate: "2026-12-01",
    tags: [],
    excerpt: "# 2026-12-01\n\n",
    ...overrides,
  });
}

describe("command-helpers", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("matches exact space slug/name before falling back to substring matches", () => {
    const spaces = [
      makeSpace("spc_res_notes", "research-notes", "Research Notes"),
      makeSpace("spc_res", "research", "Research"),
    ];

    expect(matchSpaceByQuery(spaces, "research")?.id).toBe(asSpaceId("spc_res"));
    expect(matchSpaceByQuery(spaces, "notes")?.id).toBe(asSpaceId("spc_res_notes"));
    expect(matchSpaceByQuery(spaces, "   ")).toBeNull();
  });

  it("ignores malformed localStorage payloads and retains sorted recent visits", () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    window.localStorage.setItem("inkade:command:recent-visits:v1", "{bad-json");
    expect(readRecentVisitMap()).toEqual({});

    window.localStorage.setItem(
      "inkade:command:recent-visits:v1",
      JSON.stringify({ doc_bad: "not-a-number", doc_good: 100 }),
    );
    expect(readRecentVisitMap()).toEqual({ doc_good: 100 });

    recordRecentDocVisit("doc_new");
    const updated = readRecentVisitMap();
    expect(updated.doc_good).toBe(100);
    expect(typeof updated.doc_new).toBe("number");
  });

  it("identifies blank daily docs and parses todo quick-add prefixes", () => {
    expect(isBlankDailyDoc(makeDailyOutlineDoc())).toBe(true);
    expect(
      isBlankDailyDoc(makeDailyOutlineDoc({ excerpt: "# 2026-12-01\n- Write spec" })),
    ).toBe(false);
    expect(parseTodoQuickAddQuery("/todo Ship batch cleanup")).toBe("Ship batch cleanup");
    expect(parseTodoQuickAddQuery("待办 整理文档")).toBe("整理文档");
    expect(parseTodoQuickAddQuery("/todo   ")).toBeNull();
  });

  it("reports semantic fallback errors while still serving keyword hits", async () => {
    const client = createTestInkadeClient();
    const semanticBoom = new Error("Embedding worker unavailable");
    client.search.semantic = () => Promise.reject(semanticBoom);
    client.search.query = () =>
      Promise.resolve([
        {
          entityType: "document" as const,
          entityId: "doc_kw",
          documentId: asDocumentId("doc_kw"),
          nodeId: null,
          spaceId: asSpaceId("spc_res"),
          kind: "article" as const,
          title: "Fallback Result",
          snippet: "keyword match",
          tags: [],
          score: 1,
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ]);

    const outcome = await runCommandPaletteSearch({
      client,
      searchMode: "hybrid",
      q: "fallback",
      spaceId: undefined,
      kind: undefined,
      tag: undefined,
    });

    expect(outcome.semanticFallbackError).toBe(semanticBoom);
    expect(outcome.hits).toHaveLength(1);
    expect(outcome.hits[0]?.matchSource).toBe("keyword");
  });

  it("only treats an explicit > or / prefix as a command request", () => {
    expect(isCommandQuery(">theme")).toBe(true);
    expect(isCommandQuery("  /theme")).toBe(true);
    expect(isCommandQuery("theme")).toBe(false);
    expect(isCommandQuery("2026 backlog")).toBe(false);
    expect(stripCommandQueryPrefix(">  theme")).toBe("  theme");
    expect(stripCommandQueryPrefix("/theme")).toBe("theme");
    expect(stripCommandQueryPrefix("theme")).toBe("theme");
  });

  it("groups hits by entity type in reader order and folds outline nodes into notes", () => {
    const baseHit = {
      entityId: "doc_1",
      documentId: asDocumentId("doc_1"),
      nodeId: null,
      spaceId: asSpaceId("spc_res"),
      kind: "article" as const,
      title: "Note",
      snippet: "",
      tags: [],
      score: 1,
      updatedAt: "2026-12-01T00:00:00.000Z",
    };
    const groups = groupSearchHitsByEntity(
      [
        { ...baseHit, entityType: "task", entityId: "task_1", documentId: null, title: "Ship it" },
        {
          ...baseHit,
          entityType: "outline_node",
          entityId: "node_1",
          nodeId: asOutlineNodeId("nod_1"),
          title: "Node note",
        },
        { ...baseHit, entityType: "entity_comment", entityId: "cmt_1", documentId: null, title: "Highlight" },
        { ...baseHit, entityType: "document", entityId: "doc_1", title: "Note" },
      ],
      "Untitled",
      {
        entityGroup: (entityType) =>
          entityType === "document" ? "Notes" : entityType === "task" ? "Tasks" : "Other",
      },
    );

    expect(groups.map((group) => group.value)).toEqual(["Notes", "Tasks", "Other"]);
    expect(groups[0]?.items.map((item) => item.label)).toEqual(["Node note", "Note"]);
    expect(groups[1]?.items[0]?.label).toBe("Ship it");
  });
});
