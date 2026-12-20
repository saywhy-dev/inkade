import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createExecutionContext,
  type AuditSink,
} from "../application/execution-context.ts";
import {
  createTestApp,
  expectInkadeError,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { createDocsPacksHandlers, createClipUrlSplitHandler } from "./handlers/docs-packs.ts";
import { searchWorkspaceNodesPageOp } from "../services/outline/node-ops.ts";

registerAutoCleanup();

describe("MCP docs-packs handlers coverage", () => {
  test("exercises search, get, inspect_revisions, and get_context_pack branches", async () => {
    const harness = await createTestApp({
      prefix: "inkade-mcp-docs-packs-",
      inMemory: true,
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const handlers = createDocsPacksHandlers({ services, kernel, activeToolsets: [] });

    const article = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Docs Packs Alpha",
      contentMarkdown: "# Intro\n\ndocspacksneedle body v1\n",
      tags: ["alpha"],
    });
    await services.document.updateDocument(owner, article.id, {
      contentMarkdown: "# Intro\n\ndocspacksneedle body v2\n",
    });
    await services.semanticSearch.drainPendingJobs();
    const outline = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Docs Packs Outline",
      contentMarkdown: "",
    });
    await services.outline.createNode(owner, {
      documentId: outline.id,
      contentMarkdown: "Outline root item",
    });
    const pack = await services.contextPack.createPack(owner, {
      name: "Docs Pack Sample",
      slug: "docs-pack-sample",
      description: "Test pack",
      rules: { spaceIds: [DEFAULT_SPACE_IDS.research] },
      maxTokens: 500,
    });

    // search_documents: keyword with spaceId + auditSink + allowedTrustTiers
    const searchSink: AuditSink = {};
    const keywordRes = await handlers.search_documents(
      owner,
      {
        q: "docspacksneedle",
        spaceId: DEFAULT_SPACE_IDS.research,
        mode: "keyword",
        allowedTrustTiers: ["owner_authored"],
        limit: 10,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp", auditSink: searchSink }),
    );
    expect(searchSink.spaceId).toBe(DEFAULT_SPACE_IDS.research);
    expect(keywordRes.mode).toBe("keyword");
    expect(keywordRes.hits.length).toBeGreaterThanOrEqual(1);
    expect("provider" in keywordRes).toBe(false);
    expect("score" in (keywordRes.hits[0] ?? {})).toBe(false);

    // Calling search_documents with spaceId and no auditSink must not crash (guards `&&` vs `||`).
    const keywordNoSink = await handlers.search_documents(
      owner,
      {
        q: "docspacksneedle",
        spaceId: DEFAULT_SPACE_IDS.research,
        mode: "keyword",
        limit: 10,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(keywordNoSink.hits.length).toBeGreaterThanOrEqual(1);

    // search_documents: hybrid mode without allowedTrustTiers keeps hits & includes concise score
    const noSpaceSink: AuditSink = {};
    const hybridRes = await handlers.search_documents(
      owner,
      {
        q: "docspacksneedle",
        mode: "hybrid",
        limit: 10,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp", auditSink: noSpaceSink }),
    );
    expect(noSpaceSink.spaceId).toBeUndefined();
    expect(hybridRes.mode).toBe("hybrid");
    expect("provider" in hybridRes).toBe(true);
    expect(hybridRes.hits.length).toBeGreaterThanOrEqual(1);
    expect("score" in (hybridRes.hits[0] ?? {})).toBe(true);

    // search_documents: keyword pagination and cursor mode restriction
    const articleTwo = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Docs Packs Beta",
      contentMarkdown: "# Intro\n\ndocspacksneedle second hit\n",
      tags: ["beta"],
    });
    const kwPage1 = await handlers.search_documents(
      owner,
      {
        q: "docspacksneedle",
        spaceId: DEFAULT_SPACE_IDS.research,
        mode: "keyword",
        limit: 1,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(kwPage1.hits).toHaveLength(1);
    expect(kwPage1.hasMore).toBe(true);
    expect(typeof kwPage1.nextCursor).toBe("string");
    const kwPage2 = await handlers.search_documents(
      owner,
      {
        q: "docspacksneedle",
        spaceId: DEFAULT_SPACE_IDS.research,
        mode: "keyword",
        limit: 1,
        cursor: kwPage1.nextCursor ?? undefined,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(kwPage2.hits).toHaveLength(1);
    expect(kwPage2.hits[0]?.documentId).not.toBe(kwPage1.hits[0]?.documentId);
    expect(kwPage2.hasMore).toBe(false);
    await expectInkadeError(
      handlers.search_documents(
        owner,
        {
          q: "docspacksneedle",
          mode: "hybrid",
          cursor: kwPage1.nextCursor ?? undefined,
          limit: 1,
          responseFormat: "concise",
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.search_documents(
        owner,
        {
          q: "docspacksneedle",
          mode: "semantic",
          cursor: kwPage1.nextCursor ?? undefined,
          limit: 1,
          responseFormat: "concise",
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { code: "VALIDATION_ERROR" },
    );

    // list_documents: offset=0 allowed alone, offset>0 rejected, cursor+offset rejected
    const listPage1 = await handlers.list_documents(
      owner,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        pinnedOnly: false,
        includeTrashed: false,
        limit: 1,
        offset: 0,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(listPage1.documents).toHaveLength(1);
    expect(listPage1.hasMore).toBe(true);
    expect(typeof listPage1.nextCursor).toBe("string");
    const listPage2 = await handlers.list_documents(
      owner,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        pinnedOnly: false,
        includeTrashed: false,
        limit: 1,
        cursor: listPage1.nextCursor ?? undefined,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(listPage2.documents).toHaveLength(1);
    expect(listPage2.documents[0]?.id).not.toBe(listPage1.documents[0]?.id);
    let offsetErr: unknown;
    try {
      await handlers.list_documents(
        owner,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          pinnedOnly: false,
          includeTrashed: false,
          limit: 1,
          offset: 1,
          responseFormat: "concise",
        },
        createExecutionContext({ transport: "mcp" }),
      );
    } catch (err) {
      offsetErr = err;
    }
    expect(offsetErr instanceof Error ? offsetErr.message : String(offsetErr)).toBe(
      "offset > 0 is no longer accepted; use keyset cursor pagination instead",
    );
    await expectInkadeError(
      handlers.list_documents(
        owner,
        {
          spaceId: DEFAULT_SPACE_IDS.research,
          pinnedOnly: false,
          includeTrashed: false,
          limit: 1,
          cursor: listPage1.nextCursor ?? undefined,
          offset: 0,
          responseFormat: "concise",
        },
        createExecutionContext({ transport: "mcp" }),
      ),
      { code: "VALIDATION_ERROR" },
    );
    expect(articleTwo.id).not.toBe(article.id);

    // Non-matching trust tier returns 0 hits without dropping mode metadata.
    const emptyTierRes = await handlers.search_documents(
      owner,
      {
        q: "docspacksneedle",
        mode: "keyword",
        allowedTrustTiers: [],
        limit: 10,
        responseFormat: "concise",
      },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(emptyTierRes.hits).toHaveLength(0);

    // clip_url prepare stamps auditSink.spaceId only when spaceId is provided
    const origPrepareClip = services.clipper.prepareClipIngest.bind(services.clipper);
    services.clipper.prepareClipIngest = () =>
      Promise.resolve({
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        tags: [],
        title: "Clip Stub",
        markdown: "# Clip",
        finalUrl: "https://example.com/clip",
        sourceMeta: { extractor: "stub" },
        snapshotBytes: undefined,
        images: [],
        coverImageUrl: undefined,
      });
    try {
      const clipSplit = createClipUrlSplitHandler({ services, kernel, activeToolsets: [] });
      const clipSink: AuditSink = {};
      await clipSplit.prepare(
        owner,
        {
          url: "https://example.com/clip",
          spaceId: DEFAULT_SPACE_IDS.research,
          tags: [],
          mirrorImages: false,
          saveHtmlSnapshot: false,
        },
        createExecutionContext({ transport: "mcp", auditSink: clipSink }),
      );
      expect(clipSink.spaceId).toBe(DEFAULT_SPACE_IDS.research);
      await clipSplit.prepare(
        owner,
        {
          url: "https://example.com/clip-no-sink",
          spaceId: DEFAULT_SPACE_IDS.research,
          tags: [],
          mirrorImages: false,
          saveHtmlSnapshot: false,
        },
        createExecutionContext({ transport: "mcp" }),
      );
    } finally {
      services.clipper.prepareClipIngest = origPrepareClip;
    }

    // get_document: article vs outline
    const articleSink: AuditSink = {};
    const getArticle = await handlers.get_document(
      owner,
      { documentId: article.id, responseFormat: "concise", maxChars: 2000 },
      createExecutionContext({ transport: "mcp", auditSink: articleSink }),
    );
    expect(articleSink.documentId).toBe(article.id);
    expect(getArticle.nodes).toBeUndefined();

    const getOutline = await handlers.get_document(
      owner,
      { documentId: outline.id, responseFormat: "concise", maxChars: 2000 },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(getOutline.nodes?.length).toBe(1);
    expect(getOutline.totalNodes).toBe(1);
    expect(getOutline.nodesTruncated).toBe(false);
    expect(getOutline.nodesHint).toBeUndefined();

    // Exact boundary: 200 nodes is not truncated; 201 nodes truncates to 200 with hint.
    for (let i = 2; i <= 200; i += 1) {
      await services.outline.createNode(owner, {
        documentId: outline.id,
        contentMarkdown: `Boundary node ${i}`,
      });
    }
    const getOutlineAtLimit = await handlers.get_document(
      owner,
      { documentId: outline.id, responseFormat: "concise", maxChars: 2000 },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(getOutlineAtLimit.nodes?.length).toBe(200);
    expect(getOutlineAtLimit.totalNodes).toBe(200);
    expect(getOutlineAtLimit.nodesTruncated).toBe(false);
    expect(getOutlineAtLimit.nodesHint).toBeUndefined();

    await services.outline.createNode(owner, {
      documentId: outline.id,
      contentMarkdown: "Boundary node 201",
    });
    const getOutlineOverLimit = await handlers.get_document(
      owner,
      { documentId: outline.id, responseFormat: "concise", maxChars: 2000 },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(getOutlineOverLimit.nodes?.length).toBe(200);
    expect(getOutlineOverLimit.totalNodes).toBe(201);
    expect(getOutlineOverLimit.nodesTruncated).toBe(true);
    expect(getOutlineOverLimit.nodesHint).toContain("200");
    expect(getOutlineOverLimit.nodesHint).toContain("201");

    // inspect_document_revisions: list, diff, and single-sided validation error
    const revSink: AuditSink = {};
    const revList = await handlers.inspect_document_revisions(
      owner,
      { documentId: article.id, limit: 10 },
      createExecutionContext({ transport: "mcp", auditSink: revSink }),
    );
    expect(revSink.documentId).toBe(article.id);
    expect(revList.mode).toBe("list");

    const revDiff = await handlers.inspect_document_revisions(
      owner,
      { documentId: article.id, fromVersion: 1, toVersion: 2, limit: 10 },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(revDiff.mode).toBe("diff");

    await expectInkadeError(
      handlers.inspect_document_revisions(
        owner,
        { documentId: article.id, fromVersion: 1, limit: 10 },
        createExecutionContext({ transport: "mcp" }),
      ),
      { code: "VALIDATION_ERROR" },
    );
    await expectInkadeError(
      handlers.inspect_document_revisions(
        owner,
        { documentId: article.id, toVersion: 2, limit: 10 },
        createExecutionContext({ transport: "mcp" }),
      ),
      { code: "VALIDATION_ERROR" },
    );

    // get_context_pack: list vs render
    const packList = await handlers.get_context_pack(
      owner,
      { maxTokens: 500 },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(packList.mode).toBe("list");
    expect(packList.mode === "list" && (packList.packs?.some((p) => p.slug === pack.slug) ?? false)).toBe(true);

    const renderedPack = await handlers.get_context_pack(
      owner,
      { slug: pack.slug, maxTokens: 500 },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(renderedPack.mode).toBe("pack");

    // searchWorkspaceNodesPageOp returns paginated outline matches with bound cursor guards
    const outlineSearchPage = await searchWorkspaceNodesPageOp(
      { kernel },
      owner,
      "Outline root",
      { limit: 10 },
    );
    expect(outlineSearchPage.matches).toHaveLength(1);
    expect(outlineSearchPage.hasMore).toBe(false);
    expect(outlineSearchPage.nextCursor).toBeNull();

    // REST GET /api/v1/documents/:id/revisions accepts MCP inspect_document_revisions cursors
    for (let v = 3; v <= 4; v += 1) {
      await kernel.proseTree.createRevision({
        documentId: article.id,
        version: v,
        contentMarkdown: `rev body v${v}`,
        actorType: "human",
      });
    }
    const mcpRevPage1 = await handlers.inspect_document_revisions(
      owner,
      { documentId: article.id, limit: 2 },
      createExecutionContext({ transport: "mcp" }),
    );
    expect(mcpRevPage1.hasMore).toBe(true);
    expect(typeof mcpRevPage1.nextCursor).toBe("string");
    const restRevPage2Res = await harness.instance.app.request(
      `/api/v1/documents/${article.id}/revisions?limit=2&cursor=${encodeURIComponent(mcpRevPage1.nextCursor ?? "")}`,
    );
    expect(restRevPage2Res.status).toBe(200);
    const restRevPage2 = (await restRevPage2Res.json()) as {
      revisions: Array<{ version: number }>;
      total: number;
      hasMore: boolean;
      nextCursor: string | null;
    };
    expect(restRevPage2.revisions.map((r) => r.version)).toEqual([2, 1]);
    expect(restRevPage2.total).toBe(4);
    expect(restRevPage2.hasMore).toBe(false);
    expect(restRevPage2.nextCursor).toBeNull();
  });
});
