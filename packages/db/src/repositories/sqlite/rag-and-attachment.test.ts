import type { SQLQueryBindings } from "bun:sqlite";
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
import { createInkadeDbKernel } from "./index.ts";
import {
  adeThreadBindings,
  agentBriefingJobs,
  agentBriefingRuns,
  documents,
  outlineNodes,
  spaces,
  workspaces,
} from "../../schema/sqlite.ts";
import { decodeFloat32TypedVector } from "./mappers/entities.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";

const TS = "2026-12-10T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_RES = asSpaceId("spc_research");
const SPC_INB = asSpaceId("spc_inbox");

function setupBundle() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  db.insert(workspaces).values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS }).run();
  db.insert(spaces).values([
    { id: SPC_RES, workspaceId: WS_ID, slug: "research", name: "Research", createdAt: TS, updatedAt: TS },
    { id: SPC_INB, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS },
  ]).run();
  return {
    sqlite,
    db,
    ragIndex: kernel.searchRag,
    attachment: kernel.blob,
    entityAttachment: kernel.blob,
    entityTag: kernel.object,
    storageStats: kernel.syncAudit,
  };
}

function seedDoc(
  bundle: ReturnType<typeof setupBundle>,
  opts: { id: string; spaceId?: typeof SPC_RES; kind?: "article" | "outline"; visibility?: "user" | "system_hidden"; title?: string; contentMarkdown?: string; trashedAt?: string | null },
) {
  const spaceId = opts.spaceId ?? SPC_RES;
  const trashedAt = opts.trashedAt ?? null;
  upsertObjectRootSync(bundle.db, { entityType: "document", entityId: opts.id, workspaceId: WS_ID, spaceId, trashedAt });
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
      const corruptedTyped = await bundle.ragIndex.listEntityChunkVectorsTyped(WS_ID, { modelKey: "text-embed-v1" });
      expect(corruptedTyped[0]?.vector.length).toBe(0);

      // Verify decodeFloat32TypedVector copies unaligned or pooled slab views into standalone ArrayBuffer.
      const slab = new Uint8Array(32);
      const src = new Float32Array([1.5, -2.25]);
      slab.set(new Uint8Array(src.buffer), 1); // unaligned byteOffset=1
      const unaligned = decodeFloat32TypedVector(slab.subarray(1, 9));
      expect(unaligned.byteOffset).toBe(0);
      expect(unaligned.buffer.byteLength).toBe(8);
      expect(Array.from(unaligned)).toEqual([1.5, -2.25]);

      const pooledAligned = decodeFloat32TypedVector(slab.subarray(0, 8));
      expect(pooledAligned.buffer).not.toBe(slab.buffer);
      expect(pooledAligned.buffer.byteLength).toBe(8);

      const exactAligned = new Uint8Array(src.buffer.slice(0));
      const zeroCopy = decodeFloat32TypedVector(exactAligned);
      expect(zeroCopy.buffer).toBe(exactAligned.buffer);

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

      // Deleted/missing or cross-workspace chunk IDs must be skipped atomically without throwing FK errors.
      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [
        { chunkId: asEntityChunkId("chk_deleted_concurrently"), modelKey: "text-embed-v1", dimensions: 4, vector: vec0 },
        { chunkId: initial[1]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec1 },
      ]);
      await bundle.ragIndex.upsertChunkEmbeddings(asWorkspaceId("ws_wrong_owner"), [
        { chunkId: initial[0]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec1 },
      ]);
      const postSkipEmbeddings = await bundle.ragIndex.listChunkEmbeddings(WS_ID, "text-embed-v1", {
        entityType: "document",
        entityIds: ["doc_live"],
      });
      expect(postSkipEmbeddings).toHaveLength(1);
      expect(postSkipEmbeddings[0]!.chunkId).toBe(initial[0]!.id);
      for (let i = 0; i < vec0.length; i += 1) {
        expect(postSkipEmbeddings[0]!.vector[i]).toBeCloseTo(vec0[i]!, 5);
      }
    } finally {
      bundle.sqlite.close();
    }
  });

  test("listDocumentIdsMissingChunksOrEmbeddings finds missing chunks/model embeddings without loading text or vectors", async () => {
    const bundle = setupBundle();
    try {
      seedDoc(bundle, { id: "doc_complete", visibility: "user" });
      seedDoc(bundle, { id: "doc_no_chunks", visibility: "user" });
      seedDoc(bundle, { id: "doc_empty_article", visibility: "user", title: "", contentMarkdown: "" });
      seedDoc(bundle, { id: "doc_whitespace_article", visibility: "user", title: "  ", contentMarkdown: "   " });
      seedDoc(bundle, { id: "doc_missing_embedding", visibility: "user" });
      seedDoc(bundle, { id: "doc_partial_embedding", visibility: "user" });
      seedDoc(bundle, { id: "doc_old_model", visibility: "user" });
      seedDoc(bundle, { id: "doc_trashed_chunk", visibility: "user" });
      seedDoc(bundle, { id: "doc_trashed", visibility: "user", trashedAt: TS });
      seedDoc(bundle, { id: "doc_system", visibility: "system_hidden" });

      const draftFor = (docId: string, index = 0): EntityChunkDraft => ({
        entityType: "document",
        entityId: docId,
        nodeId: null,
        chunkIndex: index,
        scopeRootType: "document",
        scopeRootId: docId,
        headingPath: null,
        tokenCount: 4,
        snippet: `snippet ${docId} ${index}`,
        contentText: `secret content body ${docId} ${index}`,
        contentHash: `hash_${docId}_${index}`,
        trustTier: "owner_authored",
      });
      const targetFor = (docId: string) => ({
        entityType: "document" as const,
        entityId: docId,
      });

      const completeChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, targetFor("doc_complete"), [
        draftFor("doc_complete", 0),
        draftFor("doc_complete", 1),
      ]);
      const missingEmbeddingChunks = await bundle.ragIndex.replaceEntityChunks(
        WS_ID,
        SPC_RES,
        targetFor("doc_missing_embedding"),
        [draftFor("doc_missing_embedding")],
      );
      const partialChunks = await bundle.ragIndex.replaceEntityChunks(
        WS_ID,
        SPC_RES,
        targetFor("doc_partial_embedding"),
        [draftFor("doc_partial_embedding", 0), draftFor("doc_partial_embedding", 1)],
      );
      const oldModelChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, targetFor("doc_old_model"), [
        draftFor("doc_old_model"),
      ]);
      await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, targetFor("doc_trashed_chunk"), [
        draftFor("doc_trashed_chunk"),
      ], { trashedAt: TS });
      await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, targetFor("doc_trashed"), [
        draftFor("doc_trashed"),
      ], { trashedAt: TS });
      await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, targetFor("doc_system"), [
        draftFor("doc_system"),
      ]);
      expect(missingEmbeddingChunks).toHaveLength(1);
      expect(partialChunks).toHaveLength(2);
      expect(oldModelChunks).toHaveLength(1);

      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [
        { chunkId: completeChunks[0]!.id, modelKey: "m2", dimensions: 2, vector: [1, 0] },
        { chunkId: completeChunks[1]!.id, modelKey: "m2", dimensions: 2, vector: [0, 1] },
        { chunkId: partialChunks[0]!.id, modelKey: "m2", dimensions: 2, vector: [1, 1] },
        { chunkId: oldModelChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [1, 1] },
      ]);

      const capturedSql: string[] = [];
      const origQuery = bundle.sqlite.query.bind(bundle.sqlite);
      bundle.sqlite.query = (sql: string) => {
        if (sql.includes("FROM documents d")) capturedSql.push(sql);
        return origQuery(sql);
      };
      try {
        const expectedM2 = [
          asDocumentId("doc_missing_embedding"),
          asDocumentId("doc_no_chunks"),
          asDocumentId("doc_old_model"),
          asDocumentId("doc_partial_embedding"),
          asDocumentId("doc_trashed_chunk"),
        ];
        expect(await bundle.ragIndex.listDocumentIdsMissingChunksOrEmbeddings(WS_ID, "m2")).toEqual(
          expectedM2,
        );
        expect(await bundle.ragIndex.listDocumentIdsMissingChunksOrEmbeddings(WS_ID, "m1")).toEqual([
          asDocumentId("doc_complete"),
          asDocumentId("doc_missing_embedding"),
          asDocumentId("doc_no_chunks"),
          asDocumentId("doc_partial_embedding"),
          asDocumentId("doc_trashed_chunk"),
        ]);
        expect(await bundle.ragIndex.listDocumentIdsMissingChunksOrEmbeddings(WS_ID, null)).toEqual([
          asDocumentId("doc_no_chunks"),
          asDocumentId("doc_trashed_chunk"),
        ]);

        const page1 = await bundle.ragIndex.listDocumentIdsMissingChunksOrEmbeddings(WS_ID, "m2", {
          limit: 2,
        });
        const page2 = await bundle.ragIndex.listDocumentIdsMissingChunksOrEmbeddings(WS_ID, "m2", {
          limit: 2,
          afterDocumentId: page1[page1.length - 1]!,
        });
        const page3 = await bundle.ragIndex.listDocumentIdsMissingChunksOrEmbeddings(WS_ID, "m2", {
          limit: 2,
          afterDocumentId: page2[page2.length - 1]!,
        });
        expect([...page1, ...page2, ...page3]).toEqual(expectedM2);
        expect(page1).toHaveLength(2);
        expect(page2).toHaveLength(2);
        expect(page3).toHaveLength(1);
      } finally {
        bundle.sqlite.query = origQuery;
      }

      expect(capturedSql.length).toBeGreaterThan(0);
      // Only identifiers are projected: no document text columns or vectors are returned.
      for (const sql of capturedSql) {
        expect(sql).not.toContain("AS contentText");
        expect(sql).not.toContain("AS contentMarkdown");
        expect(sql).not.toContain("vector_blob");
      }
    } finally {
      bundle.sqlite.close();
    }
  });

  test("SqliteAttachmentRepo classifies 4 orphan cases via object_blobs and strips htmlSource from summaries", async () => {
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
      await bundle.entityAttachment.bindObjectBlob(WS_ID, { objectType: "document", objectId: "doc_active", blobId: attInDoc, role: "inline", source: "inline_ref" });
      await bundle.entityAttachment.bindObjectBlob(WS_ID, { objectType: "document", objectId: "doc_outline", blobId: attInNote, role: "inline", source: "inline_ref" });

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

  test("[P0-2 & P2-1] RagIndexRepo hides system_hidden docs/outline_nodes by default and listChunkEmbeddings checks objects.trashed_at", async () => {
    const bundle = setupBundle();
    try {
      seedDoc(bundle, { id: "doc_sys", kind: "outline", visibility: "system_hidden" });
      seedDoc(bundle, { id: "doc_pub", kind: "article", visibility: "user" });
      bundle.db.insert(outlineNodes).values({
        id: "nod_sys", documentId: "doc_sys", orderKey: "a0", contentMarkdown: "Secret outline bullet", createdAt: TS, updatedAt: TS,
      }).run();
      upsertObjectRootSync(bundle.db, { entityType: "outline_node", entityId: "nod_sys", workspaceId: WS_ID, spaceId: SPC_RES });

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

      // [P2-1] Even if entity_chunks.trashed_at wasn't synced, objects.trashed_at IS NOT NULL filters listChunkEmbeddings
      bundle.sqlite.query("UPDATE objects SET trashed_at = ? WHERE type_id = 'document' AND id = 'doc_pub'").run(TS);
      expect(await bundle.ragIndex.listChunkEmbeddings(WS_ID, "m1")).toEqual([]);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("[RC-1] listChunkEmbeddings drives entityIds queries via idx_entity_chunks_ws_entity + PK and isolates workspaces/visibility", async () => {
    const bundle = setupBundle();
    try {
      const otherWs = asWorkspaceId("ws_other");
      const otherSpc = asSpaceId("spc_other");
      bundle.db
        .insert(workspaces)
        .values({ id: otherWs, slug: "other", name: "Other", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS })
        .run();
      bundle.db
        .insert(spaces)
        .values({ id: otherSpc, workspaceId: otherWs, slug: "other-spc", name: "Other Space", createdAt: TS, updatedAt: TS })
        .run();

      seedDoc(bundle, { id: "doc_pub_1", visibility: "user" });
      seedDoc(bundle, { id: "doc_sys_1", visibility: "system_hidden" });
      seedDoc(bundle, { id: "doc_trash_1", visibility: "user", trashedAt: TS });
      upsertObjectRootSync(bundle.db, { entityType: "document", entityId: "doc_other_ws", workspaceId: otherWs, spaceId: otherSpc });
      bundle.db
        .insert(documents)
        .values({
          id: "doc_other_ws",
          workspaceId: otherWs,
          spaceId: otherSpc,
          kind: "article",
          visibility: "user",
          title: "Other WS Doc",
          slug: "doc_other_ws",
          contentMarkdown: "",
          contentText: "",
          createdAt: TS,
          updatedAt: TS,
        })
        .run();

      const pubChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_pub_1" }, [
        { entityType: "document", entityId: "doc_pub_1", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_pub_1", headingPath: null, tokenCount: 4, snippet: "p0", contentText: "p0", contentHash: "hp0", trustTier: "owner_authored" },
        { entityType: "document", entityId: "doc_pub_1", nodeId: null, chunkIndex: 1, scopeRootType: "document", scopeRootId: "doc_pub_1", headingPath: null, tokenCount: 4, snippet: "p1", contentText: "p1", contentHash: "hp1", trustTier: "owner_authored" },
      ]);
      const sysChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_sys_1" }, [
        { entityType: "document", entityId: "doc_sys_1", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_sys_1", headingPath: null, tokenCount: 4, snippet: "s0", contentText: "s0", contentHash: "hs0", trustTier: "owner_authored" },
      ]);
      const trashChunks = await bundle.ragIndex.replaceEntityChunks(WS_ID, SPC_RES, { entityType: "document", entityId: "doc_trash_1" }, [
        { entityType: "document", entityId: "doc_trash_1", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_trash_1", headingPath: null, tokenCount: 4, snippet: "t0", contentText: "t0", contentHash: "ht0", trustTier: "owner_authored" },
      ], { trashedAt: TS });
      const otherChunks = await bundle.ragIndex.replaceEntityChunks(otherWs, otherSpc, { entityType: "document", entityId: "doc_other_ws" }, [
        { entityType: "document", entityId: "doc_other_ws", nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: "doc_other_ws", headingPath: null, tokenCount: 4, snippet: "o0", contentText: "o0", contentHash: "ho0", trustTier: "owner_authored" },
      ]);

      await bundle.ragIndex.upsertChunkEmbeddings(WS_ID, [
        { chunkId: pubChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [1, 0] },
        { chunkId: pubChunks[1]!.id, modelKey: "m1", dimensions: 2, vector: [0, 1] },
        { chunkId: sysChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [1, 1] },
        { chunkId: trashChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [2, 0] },
      ]);
      await bundle.ragIndex.upsertChunkEmbeddings(otherWs, [
        { chunkId: otherChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [3, 0] },
      ]);

      // Intercept the SQL issued by listChunkEmbeddings to assert EXPLAIN QUERY PLAN.
      const capturedSql: Array<{ sql: string; params: Array<string | number> }> = [];
      const origQuery = bundle.sqlite.query.bind(bundle.sqlite);
      bundle.sqlite.query = ((sql: string) => {
        const stmt = origQuery(sql);
        const origAll = stmt.all.bind(stmt);
        stmt.all = (...args: SQLQueryBindings[]) => {
          if (sql.includes("FROM ") && sql.includes("chunk_embeddings ce")) {
            capturedSql.push({ sql, params: args as Array<string | number> });
          }
          return origAll(...args);
        };
        return stmt;
      }) as typeof bundle.sqlite.query;

      const byEntityDefault = await bundle.ragIndex.listChunkEmbeddings(WS_ID, "m1", {
        entityType: "document",
        entityIds: ["doc_pub_1", "doc_sys_1", "doc_trash_1", "doc_other_ws"],
      });
      expect(byEntityDefault.map((e) => e.chunkId).sort()).toEqual(
        [pubChunks[0]!.id, pubChunks[1]!.id].sort(),
      );

      const planRows = origQuery(`EXPLAIN QUERY PLAN ${capturedSql[0]!.sql}`).all(
        ...capturedSql[0]!.params,
      ) as Array<{ detail: string }>;
      const planText = planRows.map((r) => r.detail).join("\n");
      expect(planText).toContain("idx_entity_chunks_ws_entity");
      expect(planText).toContain("sqlite_autoindex_chunk_embeddings_1");
      expect(planText).not.toContain("idx_chunk_embeddings_workspace_model");
      expect(capturedSql[0]!.sql).toContain("ec.workspace_id = ?");

      // Restore original query method for remaining semantic assertions.
      bundle.sqlite.query = origQuery;

      const byEntityWithSystem = await bundle.ragIndex.listChunkEmbeddings(WS_ID, "m1", {
        entityType: "document",
        entityIds: ["doc_pub_1", "doc_sys_1", "doc_trash_1", "doc_other_ws"],
        includeSystem: true,
      });
      expect(byEntityWithSystem.map((e) => e.chunkId).sort()).toEqual(
        [pubChunks[0]!.id, pubChunks[1]!.id, sysChunks[0]!.id].sort(),
      );

      const byChunkIds = await bundle.ragIndex.listChunkEmbeddings(WS_ID, "m1", {
        chunkIds: [pubChunks[1]!.id, sysChunks[0]!.id, otherChunks[0]!.id],
      });
      expect(byChunkIds.map((e) => e.chunkId)).toEqual([pubChunks[1]!.id]);

      const byChunkIdsWithSystem = await bundle.ragIndex.listChunkEmbeddings(WS_ID, "m1", {
        chunkIds: [pubChunks[1]!.id, sysChunks[0]!.id, otherChunks[0]!.id],
        includeSystem: true,
      });
      expect(byChunkIdsWithSystem.map((e) => e.chunkId).sort()).toEqual(
        [pubChunks[1]!.id, sysChunks[0]!.id].sort(),
      );
    } finally {
      bundle.sqlite.close();
    }
  });
});
