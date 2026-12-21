import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
  mergeUnifiedSearchHits,
  type DocumentSummary,
  type SearchHit,
} from "@inkade/core";
import type { MobileOfflineSearchResult } from "../../storage/sync-sqlite-store.ts";
import {
  mergeSearchResults,
  offlineSearchHitToUnifiedInput,
  parseSearchQueryParam,
  resolveSearchResultRoute,
  toMobileSearchResultItem,
} from "./search-helpers.ts";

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
        slug: "offline-architecture",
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

  test("fuses online /api/v1/search SearchHit with local SQLite FTS5 hits through mergeUnifiedSearchHits", () => {
    const spcId = asSpaceId("spc_eng");
    const localHit: MobileOfflineSearchResult = {
      id: asDocumentId("doc_shared"),
      spaceId: spcId,
      updatedAt: "2026-12-08T08:00:00.000Z",
      score: 1.5,
      terms: ["enterprise"],
      title: "Enterprise Sync Plan",
      slug: "enterprise-sync-plan",
      kind: "article",
      excerpt: "Local offline enterprise draft",
      tags: ["local"],
    };
    const remoteHits: readonly SearchHit[] = [
      {
        entityType: "document",
        entityId: "doc_shared",
        documentId: asDocumentId("doc_shared"),
        nodeId: null,
        title: "Enterprise Sync Plan",
        kind: "article",
        snippet: "Enterprise Sync Plan: Remote server enterprise search snippet",
        spaceId: spcId,
        tags: ["enterprise", "saas"],
        score: 2.0,
        updatedAt: "2026-12-08T09:00:00.000Z",
      },
      {
        entityType: "document",
        entityId: "doc_remote_only",
        documentId: asDocumentId("doc_remote_only"),
        nodeId: null,
        title: "Workspace RBAC",
        kind: "outline",
        snippet: "Owner and admin enterprise workspace permissions",
        spaceId: spcId,
        tags: ["rbac"],
        score: 1.2,
        updatedAt: "2026-12-08T10:00:00.000Z",
      },
    ];

    const fused = mergeUnifiedSearchHits({
      localHits: [offlineSearchHitToUnifiedInput(localHit)],
      remoteHits,
      query: "enterprise",
      kindFilter: "all",
    }).map(toMobileSearchResultItem);

    expect(fused).toHaveLength(2);
    expect(fused[0]?.id).toBe(asDocumentId("doc_shared"));
    expect(fused[0]?.source).toBe("both");
    expect(fused[0]?.tags).toEqual(["enterprise", "saas"]);
    expect(fused[0]?.snippetMarkdown).toBe("Remote server ==enterprise== search snippet");
    expect(fused[1]?.id).toBe(asDocumentId("doc_remote_only"));
    expect(fused[1]?.source).toBe("remote");
    expect(fused[1]?.snippetMarkdown).toBe("Owner and admin ==enterprise== workspace permissions");
  });

  test("routes multi-entity V2 SearchHit results (document, task, project) cleanly", () => {
    const spcId = asSpaceId("spc_eng");
    const fused = mergeUnifiedSearchHits({
      localHits: [],
      remoteHits: [
        {
          entityType: "task",
          entityId: "tsk_42",
          documentId: null,
          nodeId: null,
          title: "Fix mobile auth token cache",
          snippet: "Invalidate legacy auth cache",
          spaceId: spcId,
          tags: ["mobile"],
          score: 3.0,
          updatedAt: "2026-12-08T11:00:00.000Z",
        },
        {
          entityType: "project",
          entityId: "prj_v2",
          documentId: null,
          projectId: "prj_v2" as never,
          nodeId: null,
          title: "Enterprise Kernel V2",
          snippet: "Kernel V2 rollout",
          spaceId: spcId,
          tags: [],
          score: 2.5,
          updatedAt: "2026-12-08T10:30:00.000Z",
        },
      ],
      query: "Enterprise mobile",
      kindFilter: "all",
    }).map(toMobileSearchResultItem);

    expect(fused[0]?.entityType).toBe("task");
    expect(fused[1]?.entityType).toBe("project");

    expect(resolveSearchResultRoute(fused[0]!)).toBe("/task/tsk_42");
    expect(resolveSearchResultRoute(fused[1]!)).toBe("/project/prj_v2");
  });

  test("preserves outline_node.nodeId when mapping and routing SearchHit items (MA6-09)", () => {
    const spcId = asSpaceId("spc_eng");
    const docId = asDocumentId("doc_outline_1");
    const nodeId = asOutlineNodeId("nod_heading_7");
    const fused = mergeUnifiedSearchHits({
      localHits: [],
      remoteHits: [
        {
          entityType: "outline_node",
          entityId: nodeId,
          documentId: docId,
          nodeId: null,
          title: "Sync Protocol Section",
          snippet: "Checkpoints and CVR state",
          spaceId: spcId,
          tags: ["sync"],
          score: 4.0,
          updatedAt: "2026-12-08T12:00:00.000Z",
        },
      ],
      query: "CVR",
      kindFilter: "all",
    }).map(toMobileSearchResultItem);

    expect(fused).toHaveLength(1);
    expect(fused[0]?.entityType).toBe("outline_node");
    expect(fused[0]?.nodeId).toBe(nodeId);
    expect(resolveSearchResultRoute(fused[0]!)).toBe(
      `/doc/${docId}?nodeId=${encodeURIComponent(nodeId)}`,
    );
  });
});
