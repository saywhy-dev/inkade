import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAttachmentId,
  asDocumentId,
  asEntityChunkId,
  asOutlineNodeId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type EntityChunkDraft,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import {
  adeThreadBindings,
  agentBriefingJobs,
  agentBriefingRuns,
  documents,
  outlineNodes,
  spaces,
  workspaces,
} from "../../schema/sqlite.ts";
import { createSqliteAttachmentRepo } from "./attachment.repo.ts";
import { registerEntityRootSync } from "./entity-root.repo.ts";
import { createSqliteEntityAttachmentRepo } from "./entity-attachment.repo.ts";
import { createSqliteEntityTagRepo } from "./entity-tag.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteRagIndexRepo } from "./rag-index.repo.ts";
import { createSqliteStorageStatsRepo } from "./storage-stats.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_INB = asSpaceId("spc_inbox");

function setupBundle() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const tx = new SqliteTransactionRunner(sqlite);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  db.insert(spaces).values([
    { id: SPC_RES, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS },
    { id: SPC_INB, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS },
  ]).run();
  return {
    sqlite,
    db,
    ragIndex: createSqliteRagIndexRepo(ctx),
    attachment: createSqliteAttachmentRepo(ctx),
    entityAttachment: createSqliteEntityAttachmentRepo(ctx),
    entityTag: createSqliteEntityTagRepo(ctx),
    storageStats: createSqliteStorageStatsRepo(ctx),
  };
}

function seedDoc(
  bundle: ReturnType<typeof setupBundle>,
  opts: { id: string; spaceId?: typeof SPC_RES; kind?: "article" | "outline"; visibility?: "user" | "system_hidden"; title?: string; contentMarkdown?: string; trashedAt?: string | null },
) {
  const spaceId = opts.spaceId ?? SPC_RES;
  const trashedAt = opts.trashedAt ?? null;
  bundle.db
    .insert(documents)
    .values({
      id: opts.id,
      workspaceId: WS_ID,
      spaceId,
      kind: opts.kind ?? "article",
      visibility: opts.visibility ?? "user",
      title: opts.title ?? opts.id,
      slug: opts.id,
      contentMarkdown: opts.contentMarkdown ?? "",
      contentText: opts.contentMarkdown ?? "",
      trashedAt,
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
  registerEntityRootSync(bundle.db, { entityType: "document", entityId: opts.id, workspaceId: WS_ID, spaceId, trashedAt });
}

describe("SqliteRagIndexRepo, SqliteAttachmentRepo & SqliteStorageStatsRepo V2 integration contracts", () => {
  test("SqliteRagIndexRepo preserves unchanged chunkIds & embeddings on diff, safely decodes bad BLOBs & excludes trashed docs", async () => {
    const bundle = setupBundle();
    try {
      seedDoc(bundle, { id: "doc_live", title: "RAG Live Doc" });
      seedDoc(bundle, { id: "doc_trash", title: "RAG Trash Doc" });

      const draftA: EntityChunkDraft = { entityType: "document", entityId: "doc_live", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_live", headingPath: "Intro", tokenCount: 40, snippet: "Chunk zero", contentText: "Chunk zero content", contentHash: "hash_chunk_0_v1", trustTier: "owner_authored" };
      const draftB: EntityChunkDraft = { entityType: "document", entityId: "doc_live", nodeId: null, chunkIndex: 1, scopeRootType: "document", scopeRootId: "doc_live", headingPath: "Details", tokenCount: 50, snippet: "Chunk one", contentText: "Chunk one content", contentHash: "hash_chunk_1_v1", trustTier: "owner_authored" };
      const draftC: EntityChunkDraft = { entityType: "document", entityId: "doc_live", nodeId: null, chunkIndex: 2, scopeRootType: "document", scopeRootId: "doc_live", headingPath: "Tail", tokenCount: 30, snippet: "Chunk two", contentText: "Chunk two content", contentHash: "hash_chunk_2_v1", trustTier: "owner_authored" };

      const initial = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_live" }, [draftA, draftB, draftC]);
      expect(initial).toHaveLength(3);

      const vec0 = [0.25, -0.5, 0.75, 1.0];
      const vec1 = [0.1, 0.2, 0.3, 0.4];
      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [
        { chunkId: initial[0]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec0 },
        { chunkId: initial[1]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec1 },
      ]);

      const updated = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_live" }, [
        { ...draftA, headingPath: "Intro Updated" },
        { ...draftB, contentText: "Chunk one v2", contentHash: "hash_chunk_1_v2" },
      ]);
      expect(updated).toHaveLength(2);
      expect(updated[0]!.id).toBe(initial[0]!.id);
      expect(updated[0]!.headingPath).toBe("Intro Updated");
      expect(updated[1]!.id).not.toBe(initial[1]!.id);

      const embeddings = await bundle.ragIndex.listChunkEmbeddings(WS_ID, "text-embed-v1", { entityType: "document", entityIds: ["doc_live"] });
      expect(embeddings).toHaveLength(1);
      expect(embeddings[0]!.chunkId).toBe(initial[0]!.id);
      for (let i = 0; i < vec0.length; i += 1) {
        expect(embeddings[0]!.vector[i]).toBeCloseTo(vec0[i]!, 5);
      }

      bundle.sqlite.query("UPDATE chunk_embeddings SET vector_blob = ? WHERE chunk_id = ?").run(new Uint8Array([1, 2, 3, 4, 5]), initial[0]!.id);
      const corrupted = await bundle.ragIndex.listEntityChunkVectors(WS_ID, { modelKey: "text-embed-v1" });
      expect(corrupted[0]?.vector).toEqual([]);

      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [{ chunkId: initial[0]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec0 }]);
      const trashChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_trash" }, [
        { ...draftA, scopeRootId: "doc_trash" },
      ], { trashedAt: TS });
      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [{ chunkId: trashChunks[0]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec0 }]);

      const stats = await bundle.ragIndex.getEmbeddingIndexStats(WS_ID, "text-embed-v1");
      expect(stats.totalChunks).toBe(2);
      expect(stats.indexedChunks).toBe(1);
      expect(stats.indexedEntities).toBe(1);
      expect(stats.dimensions).toBe(4);
      expect(stats.lastIndexedAt).not.toBeNull();
    } finally {
      bundle.sqlite.close();
    }
  });

  test("SqliteAttachmentRepo classifies 4 orphan cases via entity_attachments and strips htmlSource from summaries", async () => {
    const bundle = setupBundle();
    try {
      const attInDoc = asAttachmentId("att_ref_doc_body");
      const attInNote = asAttachmentId("att_ref_node_note");
      const attInTrashed = asAttachmentId("att_ref_trashed_doc");
      const attInDeletedNode = asAttachmentId("att_ref_deleted_node");
      const attBound = asAttachmentId("att_bound_to_doc");

      seedDoc(bundle, { id: "doc_active", kind: "article", contentMarkdown: `See ![diagram](/api/v1/attachments/${attInDoc}/download)` });
      seedDoc(bundle, { id: "doc_outline", kind: "outline" });
      seedDoc(bundle, { id: "doc_trashed", kind: "article", contentMarkdown: `Trashed /api/v1/attachments/${attInTrashed}/download`, trashedAt: TS });

      bundle.db.insert(outlineNodes).values([
        { id: "nod_live", documentId: "doc_outline", orderKey: "a0", contentMarkdown: "Node", noteMarkdown: `/api/v1/attachments/${attInNote}/download`, createdAt: TS, updatedAt: TS },
        { id: "nod_del", documentId: "doc_outline", orderKey: "a1", contentMarkdown: `/api/v1/attachments/${attInDeletedNode}/download`, deletedAt: TS, createdAt: TS, updatedAt: TS },
      ]).run();

      for (const id of [attInDoc, attInNote, attInTrashed, attInDeletedNode, attBound]) {
        await bundle.attachment.createAttachment(WS_ID, { id, mimeType: "image/png", byteSize: 1024, sha256: `sha_${id}`, storageKey: `blobs/${id}.png`, filename: `${id}.png` });
      }
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: SPC_RES, entityType: "document", entityId: "doc_active", attachmentId: attBound, role: "inline" });

      const orphans = await bundle.attachment.findOrphanCandidates(WS_ID, new Date().toISOString());
      expect(orphans.map((a) => a.id).sort()).toEqual([attInDeletedNode, attInTrashed].sort());

      const artifact = await bundle.attachment.createDocumentArtifact(WS_ID, {
        documentId: asDocumentId("doc_active"),
        title: "Latency Chart",
        htmlSource: "<html><body><canvas id='c'></canvas></body></html>",
        capabilities: { theme: true, network: "none" },
        sources: [],
        fallbackMarkdown: "| P99 | 12ms |",
        heightPx: 420,
        sha256: "sha_art_1",
      });
      const summaries = await bundle.attachment.listDocumentArtifactsByDocument(WS_ID, asDocumentId("doc_active"));
      expect(summaries).toHaveLength(1);
      expect("htmlSource" in summaries[0]!).toBe(false);
      expect((await bundle.attachment.getDocumentArtifactById(WS_ID, artifact.id))?.htmlSource).toContain("<canvas");
    } finally {
      bundle.sqlite.close();
    }
  });

  test("SqliteStorageStatsRepo honors scoped buckets, getWorkspaceSummaryDocuments pushdown & UNION ALL attention items", async () => {
    const bundle = setupBundle();
    try {
      seedDoc(bundle, { id: "doc_vis_art", spaceId: SPC_RES, kind: "article", contentMarkdown: "1234567890" });
      seedDoc(bundle, { id: "doc_vis_out", spaceId: SPC_RES, kind: "outline" });
      seedDoc(bundle, { id: "doc_hidden", spaceId: SPC_INB, kind: "article", contentMarkdown: "X".repeat(500) });
      await bundle.entityTag.attachTag(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_vis_art" }, "public");
      await bundle.entityTag.attachTag(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_vis_out" }, "public");
      await bundle.entityTag.attachTag(WS_ID, SPC_INB, { entityType: "document", entityId: "doc_hidden" }, "secret");

      bundle.db.insert(outlineNodes).values([
        { id: "nod_o1", documentId: "doc_vis_out", orderKey: "a0", contentMarkdown: "Open node", checked: false, createdAt: TS, updatedAt: TS },
        { id: "nod_o2", documentId: "doc_vis_out", orderKey: "a1", contentMarkdown: "Done node", checked: true, createdAt: TS, updatedAt: TS },
      ]).run();

      const visChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_vis_art" }, [
        { entityType: "document", entityId: "doc_vis_art", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_vis_art", headingPath: null, tokenCount: 5, snippet: "s", contentText: "1234567890", contentHash: "h_vis", trustTier: "owner_authored" },
      ]);
      const hidChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_INB, { entityType: "document", entityId: "doc_hidden" }, [
        { entityType: "document", entityId: "doc_hidden", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_hidden", headingPath: null, tokenCount: 5, snippet: "s", contentText: "secret", contentHash: "h_hid", trustTier: "owner_authored" },
      ]);
      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [
        { chunkId: visChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [1, 2] },
        { chunkId: hidChunks[0]!.id, modelKey: "m1", dimensions: 4, vector: [1, 2, 3, 4] },
      ]);

      const aVis = await bundle.attachment.createAttachment(WS_ID, { mimeType: "text/plain", byteSize: 100, sha256: "sv", storageKey: "kv", filename: "vis.txt" });
      const aHid = await bundle.attachment.createAttachment(WS_ID, { mimeType: "text/plain", byteSize: 9000, sha256: "sh", storageKey: "kh", filename: "hid.txt" });
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: SPC_RES, entityType: "document", entityId: "doc_vis_art", attachmentId: aVis.id, role: "inline" });
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, { spaceId: SPC_INB, entityType: "document", entityId: "doc_hidden", attachmentId: aHid.id, role: "inline" });

      const scoped = await bundle.storageStats.getStorageBuckets(WS_ID, { visibleDocumentIds: new Set(["doc_vis_art", "doc_vis_out"]), quotaLimitBytes: 10_000 });
      expect(scoped.articleCount).toBe(1);
      expect(scoped.outlineCount).toBe(1);
      expect(scoped.attachmentCount).toBe(1);
      expect(scoped.attachmentBytes).toBe(100);
      expect(scoped.buckets.find((b) => b.key === "articles")?.bytes).toBe(10);
      expect(scoped.buckets.find((b) => b.key === "embeddings")?.bytes).toBe(8);

      const summaryDocs = await bundle.storageStats.getWorkspaceSummaryDocuments(WS_ID, { spaceIds: [SPC_RES], tagAllowlist: ["public"] });
      expect(summaryDocs).toHaveLength(2);
      expect(summaryDocs.find((d) => d.id === asDocumentId("doc_vis_out"))?.nodeCount).toBe(2);

      bundle.db.insert(adeThreadBindings).values({
        id: "bnd_attn_1",
        workspaceId: WS_ID,
        spaceId: SPC_RES,
        targetType: "document",
        targetId: "doc_vis_art",
        adeKind: "bb",
        externalThreadId: "thr_attn_1",
        title: "Needs Approval",
        status: "waiting_input",
        unreadResult: true,
        pendingApprovalJson: JSON.stringify({ id: "apr_1", action: "document.update", risk: "high", question: "Approve overwrite?" }),
        lastSyncedAt: TS,
        createdAt: TS,
      }).run();
      bundle.db.insert(agentBriefingJobs).values({
        id: "brj_1",
        workspaceId: WS_ID,
        name: "Daily Digest",
        cronExpr: "0 8 * * *",
        promptTemplate: "Summarize",
        createdAt: TS,
        updatedAt: TS,
      }).run();
      bundle.db.insert(agentBriefingRuns).values([
        { id: "brr_fail", jobId: "brj_1", workspaceId: WS_ID, triggerKind: "manual", status: "failed", documentId: "doc_vis_art", errorMessage: "Timeout", startedAt: TS },
        { id: "brr_dismissed", jobId: "brj_1", workspaceId: WS_ID, triggerKind: "manual", status: "failed", errorMessage: "Old", dismissedAt: TS, startedAt: TS },
        { id: "brr_ok", jobId: "brj_1", workspaceId: WS_ID, triggerKind: "manual", status: "succeeded", startedAt: TS },
      ]).run();

      const attention = await bundle.storageStats.getWorkspaceAttentionItems(WS_ID);
      expect(attention).toHaveLength(2);
      expect(attention.find((i) => i.itemType === "binding")).toMatchObject({ target: { entityType: "document", entityId: "doc_vis_art" }, status: "waiting_input", unreadResult: true, hasPendingApproval: true });
      expect(attention.find((i) => i.itemType === "briefing")).toMatchObject({ target: { entityType: "document", entityId: "doc_vis_art" }, status: "failed", unreadResult: false, hasPendingApproval: false });
      expect(String(asEntityChunkId("chk_x"))).toBe("chk_x");
      expect(String(asApiTokenId("tok_x"))).toBe("tok_x");
    } finally {
      bundle.sqlite.close();
    }
  });

  test("[P0-2 & P2-1] RagIndexRepo hides system_hidden docs/outline_nodes by default and listChunkEmbeddings checks entity_roots.trashed_at", async () => {
    const bundle = setupBundle();
    try {
      seedDoc(bundle, { id: "doc_sys", kind: "outline", visibility: "system_hidden" });
      seedDoc(bundle, { id: "doc_pub", kind: "article", visibility: "user" });
      bundle.db.insert(outlineNodes).values({
        id: "nod_sys", documentId: "doc_sys", orderKey: "a0", contentMarkdown: "Secret outline bullet", createdAt: TS, updatedAt: TS,
      }).run();
      registerEntityRootSync(bundle.db, { entityType: "outline_node", entityId: "nod_sys", workspaceId: WS_ID, spaceId: SPC_RES });

      const sysChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_sys" }, [
        { entityType: "document", entityId: "doc_sys", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_sys", headingPath: null, tokenCount: 4, snippet: "secret", contentText: "hidden token", contentHash: "h_s1", trustTier: "owner_authored" },
      ]);
      const sysNodeChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "outline_node", entityId: "nod_sys" }, [
        { entityType: "outline_node", entityId: "nod_sys", nodeId: asOutlineNodeId("nod_sys"), chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_sys", headingPath: null, tokenCount: 4, snippet: "secret", contentText: "hidden node", contentHash: "h_s2", trustTier: "owner_authored" },
      ]);
      const pubChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_pub" }, [
        { entityType: "document", entityId: "doc_pub", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_pub", headingPath: null, tokenCount: 4, snippet: "pub", contentText: "public body", contentHash: "h_p1", trustTier: "owner_authored" },
      ]);

      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [
        { chunkId: sysChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [1, 0] },
        { chunkId: sysNodeChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [0, 1] },
        { chunkId: pubChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [1, 1] },
      ]);

      // [P0-2] Default RAG queries omit system_hidden doc + outline_node; includeSystem: true exposes them
      expect((await bundle.ragIndex.listEntityChunks(WS_ID)).map((c) => c.entityId)).toEqual(["doc_pub"]);
      expect((await bundle.ragIndex.listEntityChunks(WS_ID, { includeSystem: true })).map((c) => c.entityId).sort()).toEqual(["doc_pub", "doc_sys", "nod_sys"]);
      expect((await bundle.ragIndex.listEntityChunkVectors(WS_ID, { modelKey: "m1" })).map((c) => c.entityId)).toEqual(["doc_pub"]);
      expect((await bundle.ragIndex.listEntityChunkVectors(WS_ID, { modelKey: "m1", includeSystem: true })).map((c) => c.entityId).sort()).toEqual(["doc_pub", "doc_sys", "nod_sys"]);

      // [P2-1] Even if entity_chunks.trashed_at wasn't synced, entity_roots.trashed_at IS NOT NULL filters listChunkEmbeddings
      bundle.sqlite.query("UPDATE entity_roots SET trashed_at = ? WHERE entity_type = 'document' AND entity_id = 'doc_pub'").run(TS);
      expect(await bundle.ragIndex.listChunkEmbeddings(WS_ID, "m1")).toEqual([]);
    } finally {
      bundle.sqlite.close();
    }
  });
});
