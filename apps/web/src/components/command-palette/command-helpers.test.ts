import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { runCommandPaletteSearch } from "./command-filters.ts";
import {
  isBlankDailyDoc,
  matchSpaceByQuery,
  parseTodoQuickAddQuery,
  readRecentVisitMap,
  recordRecentDocVisit,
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

    const capturedErrors: unknown[] = [];
    const hits = await runCommandPaletteSearch({
      client,
      searchMode: "hybrid",
      q: "fallback",
      spaceId: undefined,
      kind: undefined,
      tag: undefined,
      onSemanticSuccess: () => undefined,
      onSemanticFallback: (err) => capturedErrors.push(err),
    });

    expect(capturedErrors).toEqual([semanticBoom]);
    expect(hits).toHaveLength(1);
    expect(hits[0]?.matchSource).toBe("keyword");
  });
});
