import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type DocumentSummary } from "@inkade/core";
import type { MobileOfflineSearchResult } from "../../storage/sync-sqlite-store.ts";
import { mergeSearchResults, parseSearchQueryParam } from "./search-helpers.ts";

describe("Search deep-link query param & duplicate-title snippet stripping", () => {
  test("extracts and trims ?q= route query parameter cleanly", () => {
    expect(parseSearchQueryParam("  #mobile  ")).toBe("#mobile");
    expect(parseSearchQueryParam(["offline sync", "ignored"])).toBe("offline sync");
    expect(parseSearchQueryParam("")).toBe("");
    expect(parseSearchQueryParam(undefined)).toBe("");
  });

  test("strips duplicate leading document title from local and remote search snippets", () => {
    const wsId = asWorkspaceId("ws_search");
    const spcId = asSpaceId("spc_work");

    const localHits: readonly MobileOfflineSearchResult[] = [
      {
        id: asDocumentId("doc_local"),
        spaceId: spcId,
        updatedAt: "2026-12-07T10:00:00.000Z",
        score: 0.9,
        terms: ["sync"],
        title: "Offline Architecture",
        kind: "article",
        excerpt: "# Offline Architecture — Local SQLite sync notes",
        tags: [],
      },
    ];

    const remoteDocs: readonly DocumentSummary[] = [
      {
        id: asDocumentId("doc_remote"),
        workspaceId: wsId,
        spaceId: spcId,
        visibility: "user",
        kind: "article",
        title: "架构设计",
        slug: "arch",
        dailyDate: null,
        excerpt: "架构设计：介绍 sync 离线引擎",
        tags: [],
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-07T11:00:00.000Z",
      },
    ];

    const results = mergeSearchResults({
      localHits,
      remoteDocs,
      query: "sync",
    });

    expect(results).toHaveLength(2);
    expect(results[0]?.excerpt).toBe("Local SQLite sync notes");
    expect(results[0]?.snippetMarkdown).toBe("Local SQLite ==sync== notes");
    expect(results[1]?.excerpt).toBe("介绍 sync 离线引擎");
    expect(results[1]?.snippetMarkdown).toBe("介绍 ==sync== 离线引擎");
  });
});
