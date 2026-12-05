import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Writable } from "node:stream";
import { afterEach, describe, expect, test } from "bun:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import * as decoding from "lib0/decoding";
import * as encoding from "lib0/encoding";
import * as Y from "yjs";
import { asWorkspaceId } from "@inkade/core";
import { createSqliteDatabase, createSqliteRepositories, DEFAULT_SPACE_IDS, seedDefaultWorkspace } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import {
  YJS_SYNC_MSG_STEP_1,
  YJS_SYNC_MSG_STEP_2,
  YJS_SYNC_MSG_UPDATE,
  YjsDocumentSyncClient,
} from "@inkade/sdk/sync";
import { createInkadeApp } from "./app.ts";
import { createInkadeAuth } from "./auth/better-auth.ts";
import { createServerLogger } from "./logger.ts";
import { YjsSyncHub } from "./realtime/yjs-sync.ts";
import type { EmbeddingProvider } from "./services/semantic-search-service.ts";
import { cleanupAllTestServers, startTestServer } from "./test/harness.ts";

const startPhase12Server = (options?: { embeddingProvider?: EmbeddingProvider | undefined }) =>
  startTestServer({
    prefix: "inkade-semantic-rag-test-",
    embeddingProvider: options?.embeddingProvider,
  });

const extraCleanups: Array<() => void> = [];

async function startNonBlockingWsServer() {
  const tempDir = mkdtempSync(join(tmpdir(), "inkade-yjs-revoke-"));
  const instance = createInkadeApp({
    dbPath: join(tempDir, "inkade.db"),
    dataDir: tempDir,
    localAutoAuth: true,
    authSecret: "test-secret-key-for-inkade-test-suite-32bytes",
  });
  await instance.ready;
  const server = Bun.serve({
    port: 0,
    hostname: "127.0.0.1",
    fetch: (req, bunServer) => instance.fetch(req, bunServer),
    websocket: instance.websocket,
    idleTimeout: 30,
  });
  extraCleanups.push(() => {
    void server.stop(true);
    instance.close();
    rmSync(tempDir, { recursive: true, force: true });
  });
  return {
    baseUrl: `http://127.0.0.1:${server.port}`,
    instance,
  };
}

afterEach(async () => {
  await cleanupAllTestServers();
  while (extraCleanups.length > 0) {
    extraCleanups.pop()?.();
  }
});

async function expectRejectsMatch(
  promise: Promise<unknown>,
  expected: Record<string, unknown>,
): Promise<void> {
  let rejected = false;
  let caught: unknown;
  try {
    await promise;
  } catch (err) {
    rejected = true;
    caught = err;
  }
  expect(rejected).toBe(true);
  expect(caught).toMatchObject(expected);
}

function readToolText(result: Record<string, unknown>): string {
  const items = Array.isArray(result.content) ? result.content : [];
  const first = items[0] as { text?: string } | undefined;
  return first?.text ?? "";
}

async function waitFor<T>(
  predicate: () => Promise<T | undefined | null | false> | T | undefined | null | false,
  timeoutMs = 3000,
): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = await predicate();
    if (val) return val;
    await Bun.sleep(15);
  }
  throw new Error("Timed out waiting for condition");
}

function encodeYjsFrame(type: number, payload: Uint8Array): Uint8Array {
  const enc = encoding.createEncoder();
  encoding.writeVarUint(enc, type);
  encoding.writeVarUint8Array(enc, payload);
  return encoding.toUint8Array(enc);
}

function decodeYjsFrame(bytes: Uint8Array): { msgType: number; payload: Uint8Array } | null {
  try {
    const dec = decoding.createDecoder(bytes);
    return {
      msgType: decoding.readVarUint(dec),
      payload: decoding.readVarUint8Array(dec),
    };
  } catch {
    return null;
  }
}

describe("Phase 12B Hybrid Semantic RAG & Yjs Real-Time Sync", () => {
  test("Hybrid semantic search, related docs, reindex, scope boundary, audit logs, and MCP semantic_search", async () => {
    const { baseUrl } = await startPhase12Server();
    const adminSdk = createInkadeClient({ baseUrl });

    // Create documents across Research (accessible to scoped token) and Inbox (forbidden)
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

    // Reindex workspace as admin
    const reindexRes = await adminSdk.search.reindex();
    expect(reindexRes.indexedCount + reindexRes.skippedCount).toBeGreaterThanOrEqual(4);
    expect(reindexRes.provider).toBe("local");

    // Admin hybrid search ranks docRag #1 for its topic and merges FTS + vector hits
    const hybridRes = await adminSdk.search.semantic({
      q: "混合语义检索 Reciprocal Rank Fusion",
      mode: "hybrid",
      limit: 10,
    });
    expect(hybridRes.hits.length).toBeGreaterThanOrEqual(1);
    expect(hybridRes.hits[0]?.documentId).toBe(docRag.id);
    expect(hybridRes.hits[0]?.matchSource).toBe("hybrid");

    // Semantic-only mode works offline via deterministic local vectorizer
    const semanticOnly = await adminSdk.search.semantic({
      q: "Yjs 协同 离线",
      mode: "semantic",
      limit: 5,
    });
    expect(semanticOnly.hits[0]?.documentId).toBe(docCrdt.id);
    expect(semanticOnly.hits[0]?.matchSource).toBe("semantic");

    // Related documents finds docVectorNotes (and ranks Research docs above unrelated CRDT doc)
    const related = await adminSdk.documents.related(docRag.id, 5);
    expect(related.length).toBeGreaterThanOrEqual(2);
    expect(related.map((r) => r.documentId)).toContain(docVectorNotes.id);
    const vecIdx = related.findIndex((r) => r.documentId === docVectorNotes.id);
    const crdtIdx = related.findIndex((r) => r.documentId === docCrdt.id);
    if (crdtIdx >= 0) {
      expect(vecIdx).toBeLessThan(crdtIdx);
    }

    // Create scoped token restricted to Research + tag "public"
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

    // Non-admin cannot reindex workspace
    await expectRejectsMatch(scopedSdk.search.reindex(), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Scoped token cannot see Inbox doc or "internal"-tagged Research doc in semantic search
    const scopedSearch = await scopedSdk.search.semantic({
      q: "BM25 RRF 向量检索",
      mode: "hybrid",
    });
    const scopedIds = scopedSearch.hits.map((h) => h.documentId);
    expect(scopedIds).toContain(docRag.id);
    expect(scopedIds).not.toContain(docSecretInbox.id);
    expect(scopedIds).not.toContain(docVectorNotes.id);

    // Scoped token cannot see internal-tagged doc in related documents either
    const scopedRelated = await scopedSdk.documents.related(docRag.id, 5);
    expect(scopedRelated.map((r) => r.documentId)).not.toContain(docVectorNotes.id);
    expect(scopedRelated.map((r) => r.documentId)).not.toContain(docSecretInbox.id);

    // Scoped token cannot query related docs for forbidden document
    await expectRejectsMatch(scopedSdk.documents.related(docSecretInbox.id), {
      status: 403,
      code: "FORBIDDEN",
    });

    // Audit log recorded token call for semantic_search
    const logs = await adminSdk.auditLogs.list({ tokenId: scopedTokenMeta.id });
    expect(logs.some((l) => l.action === "semantic_search" && l.decision === "allowed")).toBe(true);

    // MCP exposes 30 tools including semantic_search with strict scope enforcement
    const mcpClient = new Client({ name: "inkade-p12-mcp", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
      requestInit: {
        headers: { authorization: `Bearer ${rawToken}` },
      },
    });
    await mcpClient.connect(transport);
    try {
      // Read-only token sees strictly the 17 read-only tools (scope-filtered discovery)
      const tools = await mcpClient.listTools();
      expect(tools.tools).toHaveLength(17);
      expect(tools.tools.every((t) => t.annotations?.readOnlyHint === true)).toBe(true);
      expect(tools.tools.map((t) => t.name)).toContain("search_documents");
      expect(tools.tools.map((t) => t.name)).not.toContain("upsert_document");
      expect(tools.tools.map((t) => t.name)).not.toContain("get_audit_logs");

      const mcpRes = await mcpClient.callTool({
        name: "search_documents",
        arguments: {
          q: "RRF 向量检索",
          mode: "hybrid",
          limit: 5,
        },
      });
      expect(mcpRes.isError).not.toBe(true);
      const parsed = JSON.parse(readToolText(mcpRes)) as {
        hits: Array<{ documentId: string }>;
      };
      expect(parsed.hits.map((h) => h.documentId)).toContain(docRag.id);
      expect(parsed.hits.map((h) => h.documentId)).not.toContain(docSecretInbox.id);
      expect(parsed.hits.map((h) => h.documentId)).not.toContain(docVectorNotes.id);
    } finally {
      await transport.close();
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

    const { baseUrl } = await startPhase12Server({ embeddingProvider: customProvider });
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
    const { baseUrl, instance } = await startPhase12Server();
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

    // Outline doc with node + AdeThreadBinding must remain intact after Yjs sync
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

    // 1. Direct ?token= on WS upgrade must be rejected 401 (both invalid and valid long-lived tokens)
    const unauthRes = await fetch(`${baseUrl}/api/v1/sync/${article.id}?token=ink_invalid_xyz`);
    expect(unauthRes.status).toBe(401);
    const queryTokenRes = await fetch(`${baseUrl}/api/v1/sync/${article.id}?token=${encodeURIComponent(writeToken)}`);
    expect(queryTokenRes.status).toBe(401);

    // 2. Token outside document scope must fail 403 on ticket issuance and Authorization upgrade
    const forbiddenTicketRes = await fetch(`${baseUrl}/api/v1/sync/${secretDoc.id}/ticket`, {
      method: "POST",
      headers: { authorization: `Bearer ${writeToken}` },
    });
    expect(forbiddenTicketRes.status).toBe(403);
    const forbiddenRes = await fetch(`${baseUrl}/api/v1/sync/${secretDoc.id}`, {
      headers: { authorization: `Bearer ${writeToken}` },
    });
    expect(forbiddenRes.status).toBe(403);

    // 3. Two write-authorized real WebSocket clients collaborate via YjsDocumentSyncClient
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

    await docClient1.connect();
    await docClient2.connect();
    await waitFor(() => docClient1.synced && docClient2.synced);

    docClient1.ydoc.getText("markdown").insert(0, "Hello ");
    await waitFor(() => docClient2.ydoc.getText("markdown").toJSON() === "Hello ");

    docClient2.ydoc.getText("markdown").insert(6, "Inkade!");
    await waitFor(() => docClient1.ydoc.getText("markdown").toJSON() === "Hello Inkade!");

    // 4. Read-only WebSocket client obtains single-use ticket, receives state, and mutations are rejected
    const readSdk = createInkadeClient({ baseUrl, token: readToken });
    const { ticket: readTicket } = await readSdk.realtime.requestSyncTicket(article.id);
    const wsUrl = `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${article.id}?ticket=${encodeURIComponent(readTicket)}`;
    const readWs = new WebSocket(wsUrl);
    readWs.binaryType = "arraybuffer";

    const readClientDoc = new Y.Doc();
    const errorBox: { value: { type?: string; code?: string } | null } = { value: null };
    let initialSynced = false;

    await new Promise<void>((resolve, reject) => {
      readWs.addEventListener("open", () => {
        readWs.send(encodeYjsFrame(YJS_SYNC_MSG_STEP_1, Y.encodeStateVector(readClientDoc)));
      });
      readWs.addEventListener("message", (evt) => {
        if (typeof evt.data === "string") {
          errorBox.value = JSON.parse(evt.data) as { type?: string; code?: string };
          return;
        }
        const buf = evt.data instanceof ArrayBuffer ? new Uint8Array(evt.data) : null;
        if (!buf) return;
        const decoded = decodeYjsFrame(buf);
        if (
          decoded &&
          (decoded.msgType === YJS_SYNC_MSG_STEP_2 || decoded.msgType === YJS_SYNC_MSG_UPDATE)
        ) {
          Y.applyUpdate(readClientDoc, decoded.payload);
          initialSynced = true;
          resolve();
        }
      });
      readWs.addEventListener("error", () => reject(new Error("WebSocket error")));
    });

    expect(initialSynced).toBe(true);
    expect(readClientDoc.getText("markdown").toJSON()).toBe("Hello Inkade!");

    // Attempt mutation from read-only client -> must be rejected and NOT reach docClient1
    const evilDoc = new Y.Doc();
    Y.applyUpdate(evilDoc, Y.encodeStateAsUpdate(readClientDoc));
    let capturedEvilUpdate: Uint8Array | null = null;
    evilDoc.on("update", (u) => {
      capturedEvilUpdate = u;
    });
    evilDoc.getText("markdown").insert(0, "UNAUTHORIZED ");
    readWs.send(encodeYjsFrame(YJS_SYNC_MSG_UPDATE, capturedEvilUpdate!));

    const errObserved = await waitFor(() => errorBox.value);
    expect(errObserved.type).toBe("error");
    expect(errObserved.code).toBe("FORBIDDEN");

    await Bun.sleep(40);
    expect(docClient1.ydoc.getText("markdown").toJSON()).toBe("Hello Inkade!");

    readWs.close();
    await docClient1.disconnect();
    await docClient2.disconnect();

    // 5. Persisted Yjs snapshot survives room eviction / new client reconnect
    const persistedBase64 = await waitFor(() =>
      instance.repos.yjsState.getDocumentYjsState(
        asWorkspaceId("ws_default"),
        article.id,
      ),
    );
    expect(persistedBase64).toBeTruthy();

    const docClient3 = new YjsDocumentSyncClient({
      docId: article.id,
      baseUrl,
      token: writeToken,
      enableIndexedDb: false,
    });
    await docClient3.connect();
    await waitFor(() => docClient3.synced);
    expect(docClient3.ydoc.getText("markdown").toJSON()).toBe("Hello Inkade!");
    await docClient3.disconnect();

    // 6. Dual-Engine Write Integrity: outline node & thread binding untouched
    const nodesAfter = await adminSdk.outlineNodes.list(daily.document.id);
    const bindingsAfter = await adminSdk.threadBindings.list({ documentId: daily.document.id });
    expect(nodesAfter.some((n) => n.id === outlineNode.id)).toBe(true);
    expect(bindingsAfter.some((b) => b.id === binding.id)).toBe(true);
  });

  test("SZ-05: Token revocation and scope narrowing immediately kick read-only Yjs peers (4001) and block updates", async () => {
    const { baseUrl } = await startNonBlockingWsServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Revocation Test Doc",
      contentMarkdown: "# Revocation",
    });

    const { token: readTokenRecord, rawToken: readToken } = await adminSdk.tokens.create({
      name: "ws-revoke-readonly",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { token: narrowTokenRecord, rawToken: narrowToken } = await adminSdk.tokens.create({
      name: "ws-narrow-readonly",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "ws-revoke-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const writerClient = new YjsDocumentSyncClient({
      docId: doc.id,
      baseUrl,
      token: writeToken,
      enableIndexedDb: false,
    });
    await writerClient.connect();
    await waitFor(() => writerClient.synced);

    // Peer 1: revoked via POST /api/v1/tokens/:id/revoke
    const readSdk = createInkadeClient({ baseUrl, token: readToken });
    const { ticket: ticket1 } = await readSdk.realtime.requestSyncTicket(doc.id);
    const ws1 = new WebSocket(`${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticket1)}`);
    ws1.binaryType = "arraybuffer";

    let peer1Ready = false;
    let recordingAfterRevoke = false;
    const framesAfterRevoke: unknown[] = [];
    let peer1CloseCode: number | null = null;

    ws1.addEventListener("message", (evt) => {
      if (recordingAfterRevoke) {
        framesAfterRevoke.push(evt.data);
        return;
      }
      if (evt.data instanceof ArrayBuffer) {
        const decoded = decodeYjsFrame(new Uint8Array(evt.data));
        if (decoded && (decoded.msgType === YJS_SYNC_MSG_STEP_2 || decoded.msgType === YJS_SYNC_MSG_UPDATE)) {
          peer1Ready = true;
        }
      }
    });
    ws1.addEventListener("close", (evt) => {
      peer1CloseCode = evt.code;
    });
    await waitFor(() => peer1Ready);

    recordingAfterRevoke = true;
    await adminSdk.tokens.revoke(readTokenRecord.id);
    writerClient.ydoc.getText("markdown").insert(0, "AFTER_REVOKE ");

    await waitFor(() => (peer1CloseCode !== null ? true : false));
    expect(peer1CloseCode as number | null).toBe(4001);
    await Bun.sleep(50);
    expect(framesAfterRevoke.length).toBe(0);

    // Peer 2: scope narrowed via PATCH /api/v1/tokens/:id moving spaceIds out of research
    const narrowSdk = createInkadeClient({ baseUrl, token: narrowToken });
    const { ticket: ticket2 } = await narrowSdk.realtime.requestSyncTicket(doc.id);
    const ws2 = new WebSocket(`${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticket2)}`);
    ws2.binaryType = "arraybuffer";

    let peer2Ready = false;
    let recordingAfterNarrow = false;
    const framesAfterNarrow: unknown[] = [];
    let peer2CloseCode: number | null = null;

    ws2.addEventListener("message", (evt) => {
      if (recordingAfterNarrow) {
        framesAfterNarrow.push(evt.data);
        return;
      }
      if (evt.data instanceof ArrayBuffer) {
        const decoded = decodeYjsFrame(new Uint8Array(evt.data));
        if (decoded && (decoded.msgType === YJS_SYNC_MSG_STEP_2 || decoded.msgType === YJS_SYNC_MSG_UPDATE)) {
          peer2Ready = true;
        }
      }
    });
    ws2.addEventListener("close", (evt) => {
      peer2CloseCode = evt.code;
    });
    await waitFor(() => peer2Ready);

    recordingAfterNarrow = true;
    await adminSdk.tokens.update(narrowTokenRecord.id, {
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });
    writerClient.ydoc.getText("markdown").insert(0, "AFTER_NARROW ");

    await waitFor(() => (peer2CloseCode !== null ? true : false));
    expect(peer2CloseCode as number | null).toBe(4001);
    await Bun.sleep(50);
    expect(framesAfterNarrow.length).toBe(0);

    await writerClient.disconnect();
  });

  test("SZ-05: Origin guard (403 CSWSH), single-use ticket replay/mismatch/expiry (401), ?token= blocked (401), audit & logger redaction", async () => {
    const { baseUrl } = await startPhase12Server();
    const adminSdk = createInkadeClient({ baseUrl });

    const docA = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Ticket Guard A",
      contentMarkdown: "A",
    });
    const docB = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Ticket Guard B",
      contentMarkdown: "B",
    });
    const { rawToken: writeToken } = await adminSdk.tokens.create({
      name: "ws-ticket-writer",
      scope: {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const sdk = createInkadeClient({ baseUrl, token: writeToken });
    const issued = await sdk.realtime.requestSyncTicket(docA.id);
    expect(issued.ticket.length).toBeGreaterThan(10);
    expect(Date.parse(issued.expiresAt)).toBeGreaterThan(Date.now());

    // 1. Cross-origin CSWSH attempt must return 403
    const evilOriginRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
      { headers: { origin: "https://evil.example" } },
    );
    expect(evilOriginRes.status).toBe(403);

    const nullOriginRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
      { headers: { origin: "null" } },
    );
    expect(nullOriginRes.status).toBe(403);

    // 2. Direct ?token= must return 401
    const legacyTokenRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?token=${encodeURIComponent(writeToken)}`,
    );
    expect(legacyTokenRes.status).toBe(401);

    // 3. First WS upgrade with single-use ticket (plus allowed localhost origin) succeeds
    const ws1 = new WebSocket(
      `${baseUrl.replace("http://", "ws://")}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
      { headers: { origin: "http://localhost:5173" } } as unknown as string[],
    );
    await new Promise<void>((resolve, reject) => {
      ws1.addEventListener("open", () => resolve());
      ws1.addEventListener("error", () => reject(new Error("Expected allowed origin + valid ticket to connect")));
    });
    ws1.close();

    // 4. Replaying the same ticket must return 401
    const replayRes = await fetch(
      `${baseUrl}/api/v1/sync/${docA.id}?ticket=${encodeURIComponent(issued.ticket)}`,
    );
    expect(replayRes.status).toBe(401);

    // 5. Using a docA ticket against docB must return 401
    const mismatchIssued = await sdk.realtime.requestSyncTicket(docA.id);
    const mismatchRes = await fetch(
      `${baseUrl}/api/v1/sync/${docB.id}?ticket=${encodeURIComponent(mismatchIssued.ticket)}`,
    );
    expect(mismatchRes.status).toBe(401);

    // 6. Audit record written for allowed WS upgrade
    const logs = await adminSdk.auditLogs.list({ documentId: docA.id, limit: 20 });
    expect(logs.some((entry) => entry.action.includes("/api/v1/sync/") && entry.decision === "allowed")).toBe(true);

    // 7. Expired ticket returns 401 (isolated YjsSyncHub with 30ms TTL)
    const dir = mkdtempSync(join(tmpdir(), "inkade-yjs-expiry-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "expiry.db"));
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      await seedDefaultWorkspace(repos);
      const auth = createInkadeAuth({ db: bundle.db });
      const spaceDoc = await repos.document.createDocument(asWorkspaceId("ws_default"), {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Expiry Doc",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      const hub = new YjsSyncHub({
        documentRepo: repos.document,
        yjsStateRepo: repos.yjsState,
        spaceRepo: repos.space,
        tokenRuleRepo: repos.tokenRule,
        principalDeps: {
          tokenRuleRepo: repos.tokenRule,
          auth,
          defaultWorkspaceId: asWorkspaceId("ws_default"),
          localAutoAuth: true,
        },
        syncTicketTtlMs: 30,
      });
      const { ticket: shortTicket } = await hub.issueSyncTicket(
        {
          kind: "user",
          userId: "usr_local_owner" as never,
          workspaceId: asWorkspaceId("ws_default"),
          scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
          actorType: "human",
          actorId: "usr_local_owner" as never,
        },
        spaceDoc.id,
      );
      await Bun.sleep(50);
      const expiredRes = await hub.handleHttpUpgrade(
        new Request(`http://127.0.0.1/api/v1/sync/${spaceDoc.id}?ticket=${encodeURIComponent(shortTicket)}`),
      );
      expect(expiredRes?.status).toBe(401);
      await hub.close();
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }

    // 8. Logger redacts req.headers.cookie and URL query token/ticket
    const logChunks: string[] = [];
    const sinkStream = new Writable({
      write(chunk: Buffer | Uint8Array | string, _encoding, cb) {
        logChunks.push(typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8"));
        cb();
      },
    });
    const testLogger = createServerLogger({ level: "info", destination: sinkStream });
    testLogger.info(
      {
        url: "ws://127.0.0.1/api/v1/sync/doc_1?token=ink_secret_token&ticket=ytk_secret_ticket&ok=1",
        req: {
          url: "/api/v1/sync/doc_1?ticket=ytk_nested_ticket",
          headers: {
            cookie: "better-auth.session_token=super_secret_cookie",
            authorization: "Bearer ink_secret_bearer",
          },
        },
      },
      "ws audit test",
    );
    const loggedText = logChunks.join("");
    expect(loggedText).not.toContain("ink_secret_token");
    expect(loggedText).not.toContain("ytk_secret_ticket");
    expect(loggedText).not.toContain("ytk_nested_ticket");
    expect(loggedText).not.toContain("super_secret_cookie");
    expect(loggedText).not.toContain("ink_secret_bearer");
    expect(loggedText).toContain("[REDACTED]");
  });

  test("SZ-05: YJS_MSG_SYNC_STEP_1 rejects sync & closes (4001) after DB revocation, and periodic revalidation cleans up", async () => {
    const { baseUrl, instance } = await startNonBlockingWsServer();
    const adminSdk = createInkadeClient({ baseUrl });

    const doc = await adminSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Step1 Revoke Doc",
      contentMarkdown: "# Initial Content",
    });

    const { token: readTokenRecord, rawToken: readToken } = await adminSdk.tokens.create({
      name: "ws-step1-readonly",
      scope: {
        permission: "read",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        denyHardDelete: true,
      },
    });

    const readSdk = createInkadeClient({ baseUrl, token: readToken });
    const { ticket } = await readSdk.realtime.requestSyncTicket(doc.id);
    const ws = new WebSocket(`${baseUrl.replace("http://", "ws://")}/api/v1/sync/${doc.id}?ticket=${encodeURIComponent(ticket)}`);
    ws.binaryType = "arraybuffer";

    let initialSynced = false;
    let postRevokeStep2Count = 0;
    let closeCode: number | null = null;
    let listeningPostRevoke = false;

    ws.addEventListener("message", (evt) => {
      if (!(evt.data instanceof ArrayBuffer)) return;
      const decoded = decodeYjsFrame(new Uint8Array(evt.data));
      if (!decoded) return;
      if (listeningPostRevoke && decoded.msgType === YJS_SYNC_MSG_STEP_2) {
        postRevokeStep2Count++;
        return;
      }
      if (decoded.msgType === YJS_SYNC_MSG_STEP_2) {
        initialSynced = true;
      }
    });
    ws.addEventListener("close", (evt) => {
      closeCode = evt.code;
    });

    await waitFor(() => initialSynced);

    // Bypass TokenService directly in DB so ws stays open until YJS_MSG_SYNC_STEP_1 triggers re-check
    await instance.repos.tokenRule.revokeApiToken(asWorkspaceId("ws_default"), readTokenRecord.id);
    listeningPostRevoke = true;

    const freshClientDoc = new Y.Doc();
    ws.send(encodeYjsFrame(YJS_SYNC_MSG_STEP_1, Y.encodeStateVector(freshClientDoc)));

    await waitFor(() => (closeCode !== null ? true : false));
    expect(closeCode as number | null).toBe(4001);
    expect(postRevokeStep2Count).toBe(0);

    // Periodic revalidation fallback on isolated YjsSyncHub (40ms interval)
    const dir = mkdtempSync(join(tmpdir(), "inkade-yjs-periodic-"));
    try {
      const bundle = createSqliteDatabase(join(dir, "periodic.db"));
      const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
      await seedDefaultWorkspace(repos);
      const auth = createInkadeAuth({ db: bundle.db });
      const pDoc = await repos.document.createDocument(asWorkspaceId("ws_default"), {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Periodic Doc",
        contentMarkdown: "",
        tags: [],
        pinned: false,
      });
      const { token: createdTok } = await adminSdk.tokens.create({
        name: "local-periodic",
        scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      });
      const dbTok = await repos.tokenRule.createApiToken(asWorkspaceId("ws_default"), {
        name: "periodic-peer",
        tokenHash: `hash_${createdTok.id}`,
        tokenPrefix: "ink_periodic",
        scope: { permission: "read", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
      });
      const periodicHub = new YjsSyncHub({
        documentRepo: repos.document,
        yjsStateRepo: repos.yjsState,
        spaceRepo: repos.space,
        tokenRuleRepo: repos.tokenRule,
        principalDeps: {
          tokenRuleRepo: repos.tokenRule,
          auth,
          defaultWorkspaceId: asWorkspaceId("ws_default"),
          localAutoAuth: false,
        },
        revalidationIntervalMs: 35,
      });
      let closedByPeriodic: number | undefined;
      await periodicHub.connectProgrammaticPeer(
        {
          kind: "token",
          tokenId: dbTok.id,
          tokenName: dbTok.name,
          workspaceId: asWorkspaceId("ws_default"),
          scope: dbTok.scope,
          actorType: "agent",
          actorId: dbTok.id,
        },
        pDoc.id,
        {
          onBinary: () => {},
          onText: () => {},
          onClose: (code) => {
            closedByPeriodic = code;
          },
        },
      );
      await repos.tokenRule.revokeApiToken(asWorkspaceId("ws_default"), dbTok.id);
      await waitFor(() => (closedByPeriodic !== undefined ? true : false));
      expect(closedByPeriodic).toBe(4001);
      await periodicHub.close();
      bundle.sqlite.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("SZ-05: YjsDocumentSyncClient works with cookie-authenticated session (no bearer token)", async () => {
    const harness = await startTestServer({
      prefix: "inkade-yjs-cookie-",
      localAutoAuth: false,
    });
    const cookies = new Map<string, string>();
    const cookieFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      if (cookies.size > 0) {
        headers.set("cookie", [...cookies.entries()].map(([k, v]) => `${k}=${v}`).join("; "));
      }
      const res = await fetch(input, { ...init, headers });
      for (const raw of res.headers.getSetCookie?.() ?? []) {
        const first = raw.split(";")[0];
        if (!first) continue;
        const eq = first.indexOf("=");
        if (eq > 0) cookies.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
      }
      return res;
    }) as typeof fetch;

    const ownerSdk = createInkadeClient({ baseUrl: harness.baseUrl, fetch: cookieFetch });
    await ownerSdk.bootstrap.setupOwner({
      name: "Cookie Owner",
      email: "cookie-owner@inkade.local",
      password: "inkade-strong-password-2026",
    });

    const doc = await ownerSdk.documents.create({
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Cookie Session Sync Doc",
      contentMarkdown: "",
    });

    const client1 = new YjsDocumentSyncClient({
      docId: doc.id,
      baseUrl: harness.baseUrl,
      fetch: cookieFetch,
      enableIndexedDb: false,
    });
    const { rawToken: writerToken } = await ownerSdk.tokens.create({
      name: "cookie-test-writer",
      scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
    });
    const client2 = new YjsDocumentSyncClient({
      docId: doc.id,
      baseUrl: harness.baseUrl,
      token: writerToken,
      enableIndexedDb: false,
    });

    await client1.connect();
    await client2.connect();
    await waitFor(() => client1.synced && client2.synced);

    client1.ydoc.getText("markdown").insert(0, "CookieSync!");
    await waitFor(() => client2.ydoc.getText("markdown").toJSON() === "CookieSync!");

    await client1.disconnect();
    await client2.disconnect();
  });
});
