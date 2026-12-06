import { describe, expect, test } from "bun:test";
import {
  asApprovalId,
  asAttachmentId,
  createBriefingJobInputSchema,
  type DocumentChunkDraft,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "../../index.ts";
import {
  seedTestDocument,
  seedTestOutlineNode,
  withTestDb,
} from "../../test-helpers/sqlite-harness.ts";

describe("SqliteRagIndexRepo, SqliteAttachmentRepo & SqliteStorageStatsRepo integration contracts", () => {
  test("SqliteRagIndexRepo preserves unchanged chunkIds & embeddings on diff, defends against malformed Float32 BLOBs, and excludes trashed docs from stats", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace, sqlite } = ctx;
      const docLive = await seedTestDocument(ctx, { title: "RAG Live Doc" });
      const docTrash = await seedTestDocument(ctx, { title: "RAG Trash Doc" });

      const draftA: DocumentChunkDraft = {
        chunkIndex: 0,
        headingPath: "Intro",
        nodeId: null,
        tokenCount: 40,
        snippet: "Chunk zero",
        contentText: "Chunk zero content",
        contentHash: "hash_chunk_0_v1",
      };
      const draftB: DocumentChunkDraft = {
        chunkIndex: 1,
        headingPath: "Details",
        nodeId: null,
        tokenCount: 50,
        snippet: "Chunk one",
        contentText: "Chunk one content",
        contentHash: "hash_chunk_1_v1",
      };
      const draftC: DocumentChunkDraft = {
        chunkIndex: 2,
        headingPath: "Tail",
        nodeId: null,
        tokenCount: 30,
        snippet: "Chunk two",
        contentText: "Chunk two content",
        contentHash: "hash_chunk_2_v1",
      };

      const initial = await repos.ragIndex.replaceDocumentChunks(workspace.id, docLive.id, [
        draftA,
        draftB,
        draftC,
      ]);
      expect(initial).toHaveLength(3);

      const vec0 = [0.25, -0.5, 0.75, 1.0];
      const vec1 = [0.1, 0.2, 0.3, 0.4];
      await repos.ragIndex.upsertChunkEmbeddings(workspace.id, [
        { chunkId: initial[0]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec0 },
        { chunkId: initial[1]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec1 },
      ]);

      // Incremental diff: chunk 0 keeps contentHash (chunkId & embedding survive), chunk 1 changes hash (new id), chunk 2 dropped
      const updated = await repos.ragIndex.replaceDocumentChunks(workspace.id, docLive.id, [
        { ...draftA, headingPath: "Intro Updated" },
        { ...draftB, contentText: "Chunk one v2", contentHash: "hash_chunk_1_v2" },
      ]);
      expect(updated).toHaveLength(2);
      expect(updated[0]!.id).toBe(initial[0]!.id);
      expect(updated[0]!.headingPath).toBe("Intro Updated");
      expect(updated[1]!.id).not.toBe(initial[1]!.id);

      // Embedding for preserved chunk 0 remains intact and decodes accurately within Float32 precision
      const embeddings = await repos.ragIndex.listChunkEmbeddings(workspace.id, "text-embed-v1", {
        docIds: [docLive.id],
      });
      expect(embeddings).toHaveLength(1);
      expect(embeddings[0]!.chunkId).toBe(initial[0]!.id);
      expect(embeddings[0]!.vector).toHaveLength(4);
      for (let i = 0; i < vec0.length; i += 1) {
        expect(embeddings[0]!.vector[i]).toBeCloseTo(vec0[i]!, 5);
      }

      // Malformed non-4-byte-aligned BLOB (e.g. 5 bytes) must safely decode to [] instead of throwing or corrupting
      sqlite
        .query("UPDATE chunk_embeddings SET vector_blob = ? WHERE chunk_id = ?")
        .run(new Uint8Array([1, 2, 3, 4, 5]), initial[0]!.id);
      const corruptedRead = await repos.ragIndex.listDocumentChunkVectors(workspace.id, {
        modelKey: "text-embed-v1",
      });
      expect(corruptedRead[0]?.vector).toEqual([]);

      // Restore valid vector for stats test and add a trashed doc with indexed chunk
      await repos.ragIndex.upsertChunkEmbeddings(workspace.id, [
        { chunkId: initial[0]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec0 },
      ]);
      const trashChunks = await repos.ragIndex.replaceDocumentChunks(workspace.id, docTrash.id, [
        draftA,
      ]);
      await repos.ragIndex.upsertChunkEmbeddings(workspace.id, [
        { chunkId: trashChunks[0]!.id, modelKey: "text-embed-v1", dimensions: 4, vector: vec0 },
      ]);
      await repos.document.trashDocument(workspace.id, docTrash.id);

      // getEmbeddingIndexStats must exclude trashed document's chunks and embeddings
      const stats = await repos.ragIndex.getEmbeddingIndexStats(workspace.id, "text-embed-v1");
      expect(stats.totalChunks).toBe(2);
      expect(stats.indexedChunks).toBe(1);
      expect(stats.indexedDocuments).toBe(1);
      expect(stats.dimensions).toBe(4);
      expect(stats.lastIndexedAt).not.toBeNull();
    });
  });

  test("SqliteAttachmentRepo classifies 4 orphan reference cases accurately and strips htmlSource in artifact summaries", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;

      const attInDoc = asAttachmentId("att_ref_doc_body");
      const attInNote = asAttachmentId("att_ref_node_note");
      const attInTrashed = asAttachmentId("att_ref_trashed_doc");
      const attInDeletedNode = asAttachmentId("att_ref_deleted_node");
      const attBound = asAttachmentId("att_bound_to_doc");

      const docActive = await seedTestDocument(ctx, {
        kind: "article",
        title: "Active Article",
        contentMarkdown: `See ![diagram](/api/v1/attachments/${attInDoc}/download)`,
      });
      const docOutline = await seedTestDocument(ctx, {
        kind: "outline",
        title: "Active Outline",
      });
      await repos.outline.createOutlineNode(workspace.id, {
        documentId: docOutline.id,
        parentNodeId: null,
        contentMarkdown: "Node referencing attachment in note",
        noteMarkdown: `Attachment note: /api/v1/attachments/${attInNote}/download`,
      });
      const deletedNode = await repos.outline.createOutlineNode(workspace.id, {
        documentId: docOutline.id,
        parentNodeId: null,
        contentMarkdown: `Will be deleted /api/v1/attachments/${attInDeletedNode}/download`,
      });
      await repos.outline.softDeleteOutlineNode(workspace.id, docOutline.id, deletedNode.id);

      const docTrashed = await seedTestDocument(ctx, {
        kind: "article",
        title: "Trashed Article",
        contentMarkdown: `Trashed ref /api/v1/attachments/${attInTrashed}/download`,
      });
      await repos.document.trashDocument(workspace.id, docTrashed.id);

      for (const [id, documentId] of [
        [attInDoc, null],
        [attInNote, null],
        [attInTrashed, null],
        [attInDeletedNode, null],
        [attBound, docActive.id],
      ] as const) {
        await repos.attachment.createAttachment(workspace.id, {
          id,
          documentId,
          mimeType: "image/png",
          byteSize: 1024,
          sha256: `sha_${id}`,
          storageKey: `blobs/${id}.png`,
          filename: `${id}.png`,
        });
      }

      // Only attachments referenced solely by trashed doc or deleted outline node are orphans
      const orphans = await repos.attachment.findOrphanAttachments(workspace.id);
      expect(orphans.map((a) => a.id).sort()).toEqual([attInDeletedNode, attInTrashed].sort());

      // Artifact CRUD: list omits htmlSource, update increments version, soft delete hides by default
      const artifact = await repos.attachment.createDocumentArtifact(workspace.id, {
        documentId: docActive.id,
        title: "Latency Chart",
        htmlSource: "<html><body><canvas id='c'></canvas></body></html>",
        capabilities: { theme: true, network: "none" },
        sources: [],
        fallbackMarkdown: "| P99 | 12ms |",
        heightPx: 420,
        sha256: "sha_art_1",
      });
      expect(artifact.version).toBe(1);

      const summaries = await repos.attachment.listDocumentArtifactsByDocument(
        workspace.id,
        docActive.id,
      );
      expect(summaries).toHaveLength(1);
      expect("htmlSource" in summaries[0]!).toBe(false);
      expect(summaries[0]!.title).toBe("Latency Chart");

      const full = await repos.attachment.getDocumentArtifactById(workspace.id, artifact.id);
      expect(full?.htmlSource).toContain("<canvas");

      const updatedArt = await repos.attachment.updateDocumentArtifact(workspace.id, artifact.id, {
        title: "Latency Chart v2",
        htmlSource: "<html><body>v2</body></html>",
        sha256: "sha_art_2",
      });
      expect(updatedArt.version).toBe(2);

      await repos.attachment.softDeleteDocumentArtifact(workspace.id, artifact.id);
      expect(
        await repos.attachment.listDocumentArtifactsByDocument(workspace.id, docActive.id),
      ).toEqual([]);
      expect(
        await repos.attachment.getDocumentArtifactById(workspace.id, artifact.id, {
          includeDeleted: true,
        }),
      ).not.toBeNull();
    });
  });

  test("SqliteStorageStatsRepo respects visibleDocumentIds scoping and aggregates UNION ALL attention items", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const visibleArticle = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Visible Article",
        contentMarkdown: "1234567890", // 10 bytes
        tags: ["public"],
      });
      const visibleOutline = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "outline",
        title: "Visible Outline",
        tags: ["public"],
      });
      await seedTestOutlineNode(ctx, visibleOutline.id, {
        contentMarkdown: "Open task",
        checked: false,
      });
      await seedTestOutlineNode(ctx, visibleOutline.id, {
        contentMarkdown: "Done task",
        checked: true,
      });

      const hiddenArticle = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "article",
        title: "Hidden Secret",
        contentMarkdown: "X".repeat(500),
        tags: ["secret"],
      });

      const visChunks = await repos.ragIndex.replaceDocumentChunks(workspace.id, visibleArticle.id, [
        {
          chunkIndex: 0,
          headingPath: null,
          nodeId: null,
          tokenCount: 5,
          snippet: "s",
          contentText: "1234567890",
          contentHash: "h_vis",
        },
      ]);
      const hidChunks = await repos.ragIndex.replaceDocumentChunks(workspace.id, hiddenArticle.id, [
        {
          chunkIndex: 0,
          headingPath: null,
          nodeId: null,
          tokenCount: 5,
          snippet: "s",
          contentText: "secret",
          contentHash: "h_hid",
        },
      ]);
      await repos.ragIndex.upsertChunkEmbeddings(workspace.id, [
        { chunkId: visChunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [1, 2] }, // 8 bytes
        { chunkId: hidChunks[0]!.id, modelKey: "m1", dimensions: 4, vector: [1, 2, 3, 4] }, // 16 bytes
      ]);

      await repos.attachment.createAttachment(workspace.id, {
        documentId: visibleArticle.id,
        mimeType: "text/plain",
        byteSize: 100,
        sha256: "sha_vis",
        storageKey: "k_vis",
        filename: "vis.txt",
      });
      await repos.attachment.createAttachment(workspace.id, {
        documentId: hiddenArticle.id,
        mimeType: "text/plain",
        byteSize: 9000,
        sha256: "sha_hid",
        storageKey: "k_hid",
        filename: "hid.txt",
      });

      const scopedBuckets = await repos.storageStats.getStorageBuckets(workspace.id, {
        visibleDocumentIds: new Set([visibleArticle.id, visibleOutline.id]),
        quotaLimitBytes: 10_000,
      });
      expect(scopedBuckets.articleCount).toBe(1);
      expect(scopedBuckets.outlineCount).toBe(1);
      expect(scopedBuckets.totalDocumentCount).toBe(2);
      expect(scopedBuckets.indexedCount).toBe(1);
      expect(scopedBuckets.attachmentCount).toBe(1);
      expect(scopedBuckets.attachmentBytes).toBe(100);
      expect(scopedBuckets.buckets.find((b) => b.key === "articles")?.bytes).toBe(10);
      expect(scopedBuckets.buckets.find((b) => b.key === "outlines")?.bytes).toBeGreaterThan(0);
      expect(scopedBuckets.buckets.find((b) => b.key === "embeddings")?.bytes).toBe(8);

      // Summary documents SQL pushdown with outline task counts
      const summaryDocs = await repos.storageStats.getWorkspaceSummaryDocuments(workspace.id, {
        spaceIds: [DEFAULT_SPACE_IDS.research],
        tagAllowlist: ["public"],
      });
      expect(summaryDocs).toHaveLength(2);
      const outlineSummary = summaryDocs.find((d) => d.id === visibleOutline.id);
      expect(outlineSummary).toMatchObject({
        nodeCount: 2,
        openTaskCount: 1,
        completedTaskCount: 1,
      });

      // UNION ALL attention items: bindings (with pendingApproval detection) + active failed briefing runs only
      await repos.threadBinding.upsertThreadBinding(workspace.id, {
        documentId: visibleArticle.id,
        adeKind: "bb",
        externalThreadId: "thr_attn_1",
        title: "Needs Approval",
        status: "waiting_input",
        unreadResult: true,
        pendingApproval: {
          id: asApprovalId("apr_1"),
          action: "document.update",
          risk: "high",
          question: "Approve overwrite?",
        },
      });

      const job = await repos.briefing.createBriefingJob(
        workspace.id,
        createBriefingJobInputSchema.parse({
          name: "Daily Digest",
          cronExpr: "0 8 * * *",
          promptTemplate: "Summarize",
          target: {
            mode: "space_article",
            targetSpaceId: DEFAULT_SPACE_IDS.research,
            titleTemplate: "Digest {{date}}",
          },
        }),
      );
      await repos.briefing.createBriefingRun(workspace.id, {
        jobId: job.id,
        triggerKind: "manual",
        status: "failed",
        documentId: visibleArticle.id,
        errorMessage: "Timeout",
      });
      const dismissedRun = await repos.briefing.createBriefingRun(workspace.id, {
        jobId: job.id,
        triggerKind: "manual",
        status: "failed",
        errorMessage: "Old failure",
      });
      await repos.briefing.dismissBriefingRun(workspace.id, dismissedRun.id);
      await repos.briefing.createBriefingRun(workspace.id, {
        jobId: job.id,
        triggerKind: "manual",
        status: "succeeded",
      });

      const attention = await repos.storageStats.getWorkspaceAttentionItems(workspace.id);
      expect(attention).toHaveLength(2);
      expect(attention.find((item) => item.itemType === "binding")).toMatchObject({
        documentId: visibleArticle.id,
        status: "waiting_input",
        unreadResult: true,
        hasPendingApproval: true,
      });
      expect(attention.find((item) => item.itemType === "briefing")).toMatchObject({
        documentId: visibleArticle.id,
        status: "failed",
        unreadResult: false,
        hasPendingApproval: false,
      });
    });
  });
});
