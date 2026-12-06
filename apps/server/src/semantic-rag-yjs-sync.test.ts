import { describe, expect, test } from "bun:test";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import type { EmbeddingProvider } from "./services/semantic-search-service.ts";
import {
  connectMcpClient,
  expectInkadeError,
  readMcpToolText,
  registerAutoCleanup,
  startTestServer,
} from "./test/harness.ts";

registerAutoCleanup();

describe("Hybrid Semantic RAG", () => {
  test("Hybrid semantic search, related docs, reindex, scope boundary, audit logs, and MCP search_documents", async () => {
    const { baseUrl } = await startTestServer({ prefix: "inkade-semantic-rag-test-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const docRag = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "混合语义检索与 RRF 融合架构",
      contentMarkdown:
        "本文探讨 SQLite FTS5 BM25 关键词检索与本地向量余弦相似度 Reciprocal Rank Fusion 的混合排序实践。",
      tags: ["rag", "public"],
    });

    const docCrdt = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Yjs CRDT 多端实时协同协议",
      contentMarkdown:
        "利用 Yjs 与 IndexedDB 实现离线编辑和 WebSocket 房间增量合并，避免双引擎内容冲突。",
      tags: ["yjs", "public"],
    });

    const docVectorNotes = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "向量检索与 BM25 调优记录",
      contentMarkdown: "对比余弦相似度和 RRF k=60 参数在中文知识库中的召回效果。",
      tags: ["rag", "internal"],
    });

    const docSecretInbox = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Secret RAG Benchmark",
      contentMarkdown: "Confidential SQLite FTS5 BM25 RRF vector similarity benchmark.",
      tags: ["public"],
    });

    const reindexRes = await adminSdk.search.reindex();
    expect(reindexRes.indexedCount + reindexRes.skippedCount).toBeGreaterThanOrEqual(4);
    expect(reindexRes.provider).toBe("local");

    const hybridRes = await adminSdk.search.semantic({
      q: "混合语义检索 Reciprocal Rank Fusion",
      mode: "hybrid",
      limit: 10,
    });
    expect(hybridRes.hits.length).toBeGreaterThanOrEqual(1);
    expect(hybridRes.hits[0]?.documentId).toBe(docRag.id);
    expect(hybridRes.hits[0]?.matchSource).toBe("hybrid");

    const semanticOnly = await adminSdk.search.semantic({
      q: "Yjs 协同 离线",
      mode: "semantic",
      limit: 5,
    });
    expect(semanticOnly.hits[0]?.documentId).toBe(docCrdt.id);
    expect(semanticOnly.hits[0]?.matchSource).toBe("semantic");

    const related = await adminSdk.documents.related(docRag.id, 5);
    expect(related.length).toBeGreaterThanOrEqual(2);
    expect(related.map((r) => r.documentId)).toContain(docVectorNotes.id);
    const vecIdx = related.findIndex((r) => r.documentId === docVectorNotes.id);
    const crdtIdx = related.findIndex((r) => r.documentId === docCrdt.id);
    if (crdtIdx >= 0) {
      expect(vecIdx).toBeLessThan(crdtIdx);
    }

    const { token: scopedTokenMeta, rawToken } = await adminSdk.tokens.create({
      name: "rag-reader",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    });
    const scopedSdk = createInkadeClient({ baseUrl, token: rawToken });

    await expectInkadeError(scopedSdk.search.reindex(), {
      status: 403,
      code: "FORBIDDEN",
    });

    const scopedSearch = await scopedSdk.search.semantic({
      q: "BM25 RRF 向量检索",
      mode: "hybrid",
    });
    const scopedIds = scopedSearch.hits.map((h) => h.documentId);
    expect(scopedIds).toContain(docRag.id);
    expect(scopedIds).not.toContain(docSecretInbox.id);
    expect(scopedIds).not.toContain(docVectorNotes.id);

    const scopedRelated = await scopedSdk.documents.related(docRag.id, 5);
    expect(scopedRelated.map((r) => r.documentId)).not.toContain(docVectorNotes.id);
    expect(scopedRelated.map((r) => r.documentId)).not.toContain(docSecretInbox.id);

    await expectInkadeError(scopedSdk.documents.related(docSecretInbox.id), {
      status: 403,
      code: "FORBIDDEN",
    });

    const logs = await adminSdk.auditLogs.list({ tokenId: scopedTokenMeta.id });
    expect(logs.some((l) => l.action === "semantic_search" && l.decision === "allowed")).toBe(true);

    // MCP read-only discovery exposes only readOnlyHint tools and enforces search scope
    const mcpConn = await connectMcpClient(baseUrl, {
      name: "inkade-rag-mcp",
      token: rawToken,
    });
    try {
      const tools = await mcpConn.client.listTools();
      const toolNames = tools.tools.map((t) => t.name);
      expect(tools.tools.length).toBeGreaterThan(0);
      expect(tools.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
      expect(toolNames).toContain("search_documents");
      expect(toolNames).toContain("get_document");
      expect(toolNames).not.toContain("upsert_document");
      expect(toolNames).not.toContain("get_audit_logs");

      const mcpRes = await mcpConn.client.callTool({
        name: "search_documents",
        arguments: {
          q: "RRF 向量检索",
          mode: "hybrid",
          limit: 5,
        },
      });
      expect(mcpRes.isError).not.toBe(true);
      const parsed = JSON.parse(readMcpToolText(mcpRes)) as {
        hits: Array<{ documentId: string }>;
      };
      expect(parsed.hits.map((h) => h.documentId)).toContain(docRag.id);
      expect(parsed.hits.map((h) => h.documentId)).not.toContain(docSecretInbox.id);
      expect(parsed.hits.map((h) => h.documentId)).not.toContain(docVectorNotes.id);
    } finally {
      await mcpConn.close();
    }
  });

  test("Custom pluggable EmbeddingProvider overrides local embedder cleanly", async () => {
    const customProvider: EmbeddingProvider = {
      providerName: "openai",
      model: "mock-embed-3",
      embed(text: string): Promise<readonly number[]> {
        if (text.includes("quantum") || text.includes("qubit")) return Promise.resolve([1, 0, 0, 0]);
        if (text.includes("cooking") || text.includes("pasta")) return Promise.resolve([0, 1, 0, 0]);
        return Promise.resolve([0.1, 0.1, 0, 0]);
      },
    };

    const { baseUrl } = await startTestServer({
      prefix: "inkade-custom-embed-test-",
      embeddingProvider: customProvider,
    });
    const sdk = createInkadeClient({ baseUrl });

    const quantumDoc = await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Hardware Alpha",
      contentMarkdown: "Superconducting qubit error correction",
    });
    await sdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Kitchen Notes",
      contentMarkdown: "Fresh pasta boiling timing",
    });

    const res = await sdk.search.semantic({ q: "quantum", mode: "semantic" });
    expect(res.provider).toBe("openai");
    expect(res.model).toBe("mock-embed-3");
    expect(res.hits[0]?.documentId).toBe(quantumDoc.id);
  });
});
