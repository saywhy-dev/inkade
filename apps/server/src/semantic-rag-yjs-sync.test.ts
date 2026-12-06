import { describe, expect, test } from "bun:test";
import * as Y from "yjs";
import { asWorkspaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  YJS_SYNC_MSG_STEP_1,
  YJS_SYNC_MSG_STEP_2,
  YJS_SYNC_MSG_UPDATE,
  YjsDocumentSyncClient,
} from "@inkade/sdk/sync";
import type { EmbeddingProvider } from "./services/semantic-search-service.ts";
import {
  connectMcpClient,
  expectInkadeError,
  readMcpToolText,
  registerAutoCleanup,
  startTestServer,
  waitForCondition,
} from "./test/harness.ts";
import { connectYjsWsClient } from "./test/yjs-client.ts";

registerAutoCleanup();

describe("Hybrid Semantic RAG & Yjs Real-Time Sync", () => {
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

  test("WebSocket /api/v1/sync/:docId enforces auth, scope, read-only write-gate, CRDT broadcast, and snapshot persistence", async () => {
    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-yjs-collab-test-" });
    const adminSdk = createInkadeClient({ baseUrl });

    const article = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Collaborative Spec",
      contentMarkdown: "# Collaborative Spec",
      tags: ["collab"],
    });

    const secretDoc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "clip",
      title: "Private Inbox Item",
      contentMarkdown: "Secret",
      tags: ["private"],
    });

    const daily = await adminSdk.documents.getDaily("2026-11-24");
    const outlineNode = await adminSdk.outlineNodes.create({
      documentId: daily.document.id,
      contentMarkdown: "Keep stable nodeId",
    });
    const binding = await adminSdk.threadBindings.upsert({
      documentId: daily.document.id,
      nodeId: outlineNode.id,
      adeKind: "bb",
      externalThreadId: "thr_p12_keep",
      title: "Keep binding",
    });

    const { rawToken: readToken } = await adminSdk.tokens.create({
      name: "ws-readonly",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "ws-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    // 1. Direct ?token= on WS upgrade rejected 401
    expect(
      (
        await fetch(`${baseUrl}/api/v1/sync/${article.id}?token=ink_invalid_xyz`, {
          headers: { upgrade: "websocket" },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetch(
          `${baseUrl}/api/v1/sync/${article.id}?token=${encodeURIComponent(writeToken)}`,
          { headers: { upgrade: "websocket" } },
        )
      ).status,
    ).toBe(401);

    // 2. Token outside document scope rejected 403 on ticket issuance and Authorization upgrade
    expect(
      (
        await fetch(`${baseUrl}/api/v1/sync/${secretDoc.id}/ticket`, {
          method: "POST",
          headers: { authorization: `Bearer ${writeToken}` },
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await fetch(`${baseUrl}/api/v1/sync/${secretDoc.id}`, {
          headers: { authorization: `Bearer ${writeToken}`, upgrade: "websocket" },
        })
      ).status,
    ).toBe(403);

    // 3. Two write-authorized clients collaborate via YjsDocumentSyncClient
    const docClient1 = new YjsDocumentSyncClient({
      docId: article.id,
      baseUrl,
      token: writeToken,
      enableIndexedDb: false,
    });
    const docClient2 = new YjsDocumentSyncClient({
      docId: article.id,
      baseUrl,
      token: writeToken,
      enableIndexedDb: false,
    });

    try {
      await docClient1.connect();
      await docClient2.connect();
      await waitForCondition(() => docClient1.synced && docClient2.synced, {
        label: "two Yjs clients synced",
      });

      docClient1.ydoc.getText("markdown").insert(0, "Hello ");
      await waitForCondition(() => docClient2.ydoc.getText("markdown").toJSON() === "Hello ", {
        label: "docClient2 received Hello",
      });

      docClient2.ydoc.getText("markdown").insert(6, "Inkade!");
      await waitForCondition(
        () => docClient1.ydoc.getText("markdown").toJSON() === "Hello Inkade!",
        { label: "docClient1 received Hello Inkade!" },
      );

      // 4. Read-only WebSocket client obtains single-use ticket, receives state, and mutations are rejected
      const readSdk = createInkadeClient({ baseUrl, token: readToken });
      const { ticket: readTicket } = await readSdk.realtime.requestSyncTicket(article.id);
      const readWs = await connectYjsWsClient(
        `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${article.id}?ticket=${encodeURIComponent(readTicket)}`,
      );
      const readClientDoc = new Y.Doc();
      const evilDoc = new Y.Doc();
      try {
        readWs.sendFrame(YJS_SYNC_MSG_STEP_1, Y.encodeStateVector(readClientDoc));
        const syncMsg = await readWs.waitForBinary(
          (m) => m.msgType === YJS_SYNC_MSG_STEP_2 || m.msgType === YJS_SYNC_MSG_UPDATE,
        );
        Y.applyUpdate(readClientDoc, syncMsg.payload);
        expect(readClientDoc.getText("markdown").toJSON()).toBe("Hello Inkade!");

        // Attempt mutation from read-only client -> rejected FORBIDDEN and never reaches docClient1
        Y.applyUpdate(evilDoc, Y.encodeStateAsUpdate(readClientDoc));
        let capturedEvilUpdate: Uint8Array | null = null;
        evilDoc.on("update", (u) => {
          capturedEvilUpdate = u;
        });
        evilDoc.getText("markdown").insert(0, "UNAUTHORIZED ");
        readWs.sendFrame(YJS_SYNC_MSG_UPDATE, capturedEvilUpdate!);

        const errText = await readWs.waitForError();
        const errObserved = JSON.parse(errText) as { type?: string; code?: string };
        expect(errObserved.type).toBe("error");
        expect(errObserved.code).toBe("FORBIDDEN");

        // Deterministically flush room broadcast with a valid canary write from docClient2 (no sleep)
        docClient2.ydoc.getText("markdown").insert(13, " OK");
        await waitForCondition(
          () => docClient1.ydoc.getText("markdown").toJSON() === "Hello Inkade! OK",
          { label: "docClient1 received canary OK" },
        );
        expect(docClient1.ydoc.getText("markdown").toJSON()).not.toContain("UNAUTHORIZED");
      } finally {
        readWs.close();
        readClientDoc.destroy();
        evilDoc.destroy();
      }
    } finally {
      await docClient1.disconnect();
      await docClient2.disconnect();
    }

    // 5. Persisted Yjs snapshot survives room eviction / new client reconnect
    const persistedBase64 = await waitForCondition(
      () => instance.repos.yjsState.getDocumentYjsState(asWorkspaceId("ws_default"), article.id),
      { label: "persisted Yjs snapshot" },
    );
    expect(persistedBase64.length).toBeGreaterThan(0);

    const docClient3 = new YjsDocumentSyncClient({
      docId: article.id,
      baseUrl,
      token: writeToken,
      enableIndexedDb: false,
    });
    try {
      await docClient3.connect();
      await waitForCondition(() => docClient3.synced, { label: "docClient3 reconnected" });
      expect(docClient3.ydoc.getText("markdown").toJSON()).toBe("Hello Inkade! OK");
    } finally {
      await docClient3.disconnect();
    }

    // 6. Dual-Engine Write Integrity: outline node & thread binding untouched
    const nodesAfter = await adminSdk.outlineNodes.list(daily.document.id);
    const bindingsAfter = await adminSdk.threadBindings.list({ documentId: daily.document.id });
    expect(nodesAfter.some((n) => n.id === outlineNode.id)).toBe(true);
    expect(bindingsAfter.some((b) => b.id === binding.id)).toBe(true);
  });
});
