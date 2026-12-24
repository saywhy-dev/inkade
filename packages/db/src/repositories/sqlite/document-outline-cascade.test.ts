import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  asOutlineNodeId,
  asSpaceId,
  asUserId,
  asWakeEventId,
  asWorkspaceId,
  computeGuidanceContentHash,
  createBriefingJobInputSchema,
  InkadeError,
  type EntityRef,
  type WakeSourcePayload,
  type WorkspaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { documents, workspaces } from "../../schema/sqlite.ts";

async function expectErrorCode(promise: Promise<unknown>, expectedCode: string): Promise<void> {
  let actual: string | null = null;
  try {
    await promise;
  } catch (err) {
    actual = err instanceof InkadeError ? err.code : String(err);
  }
  expect(actual).toBe(expectedCode);
}

function setupCascadeEnv() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  const insertWorkspace = (id: WorkspaceId, slug: string, name: string, ownerUserId = "usr_owner") => {
    const ts = "2026-12-06T00:00:00.000Z";
    db.insert(workspaces)
      .values({ id, slug, name, ownerUserId: asUserId(ownerUserId), createdAt: ts, updatedAt: ts })
      .run();
    return id;
  };

  return {
    sqlite,
    db,
    insertWorkspace,
    spaceRepo: kernel.workspaceAuth,
    docRepo: kernel.proseTree,
    outlineRepo: kernel.proseTree,
    taskRepo: kernel.work,
    projectRepo: kernel.work,
    savedViewRepo: kernel.object,
    searchFtsRepo: kernel.searchRag,
    ragIndexRepo: kernel.searchRag,
    entityLinkRepo: kernel.object,
    entityAttachmentRepo: kernel.blob,
    entityCommentRepo: kernel.object,
    entityPropertyRepo: kernel.object,
    entityTagRepo: kernel.object,
    attachmentRepo: kernel.blob,
    threadBindingRepo: kernel.object,
    wakeRepo: kernel.object,
    shareRepo: kernel.proseTree,
    briefingRepo: kernel.object,
  };
}

describe("Document lifecycle, V2 polymorphic FK cascades, trust triggers, Outline & Space invariants", () => {
  test("updateDocument cross-space move syncs search_fts & objects; restoreDocument re-indexes outline nodes; findDocumentBySourceUrl escapes LIKE wildcards", async () => {
    const env = setupCascadeEnv();
    try {
      const ws1 = env.insertWorkspace(asWorkspaceId("ws_cas_move"), "cas-move", "Cascade Move");
      const ws2 = env.insertWorkspace(asWorkspaceId("ws_cas_other"), "other-doc-ws", "Other Doc WS", "usr_other");
      const inboxSpace = await env.spaceRepo.createSpace(ws1, { slug: "inbox", name: "Inbox" }, { id: asSpaceId("spc_inbox") });
      const researchSpace = await env.spaceRepo.createSpace(ws1, { slug: "research", name: "Research" }, { id: asSpaceId("spc_research") });

      const outlineDoc = await env.docRepo.createDocument(ws1, {
        spaceId: inboxSpace.id,
        kind: "outline",
        title: "Movable Outline",
      });
      await env.outlineRepo.createOutlineNode(ws1, {
        documentId: outlineDoc.id,
        contentMarkdown: "UniqueQuantumOutlineToken task item",
        checked: false,
      });

      // Move outline document from inbox -> research
      await env.docRepo.updateDocument(ws1, outlineDoc.id, { spaceId: researchSpace.id });

      const hitsInInbox = await env.searchFtsRepo.searchFts(ws1, "UniqueQuantumOutlineToken", {
        spaceIds: [inboxSpace.id],
      });
      const hitsInResearch = await env.searchFtsRepo.searchFts(ws1, "UniqueQuantumOutlineToken", {
        spaceIds: [researchSpace.id],
      });
      expect(hitsInInbox).toHaveLength(0);
      expect(hitsInResearch.some((h) => h.documentId === outlineDoc.id)).toBe(true);

      // Trash hides document & outline node from search_fts; restore brings both back
      await env.docRepo.trashDocument(ws1, outlineDoc.id);
      expect(await env.searchFtsRepo.searchFts(ws1, "UniqueQuantumOutlineToken")).toHaveLength(0);

      await env.docRepo.restoreDocument(ws1, outlineDoc.id);
      const restoredHits = await env.searchFtsRepo.searchFts(ws1, "UniqueQuantumOutlineToken");
      expect(restoredHits.some((h) => h.documentId === outlineDoc.id)).toBe(true);
      const restoredFtsRows = env.sqlite
        .query<{ entity_type: string }, [string]>("SELECT entity_type FROM search_fts WHERE scope_root_id = ?")
        .all(outlineDoc.id);
      expect(restoredFtsRows.map((r) => r.entity_type).sort()).toEqual(["document", "outline_node"]);

      // findDocumentBySourceUrl escapes `%` and `_` in LIKE patterns & enforces workspace isolation
      const docSpecial = await env.docRepo.createDocument(ws1, {
        spaceId: inboxSpace.id,
        kind: "clip",
        title: "Special URL Clip",
        sourceUrl: "https://example.com/posts/100%25_real_guide?utm_source=x",
      });
      await env.docRepo.createDocument(ws1, {
        spaceId: inboxSpace.id,
        kind: "clip",
        title: "Decoy URL Clip",
        sourceUrl: "https://example.com/posts/100XXArealAguide",
      });

      const foundNormalized = await env.docRepo.findDocumentBySourceUrl(
        ws1,
        "https://example.com/posts/100%25_real_guide",
        { matchNormalized: true },
      );
      expect(foundNormalized?.id).toBe(docSpecial.id);

      const noWildcardLeak = await env.docRepo.findDocumentBySourceUrl(
        ws1,
        "https://example.com/posts/100%_real_guide",
        { matchNormalized: true },
      );
      expect(noWildcardLeak).toBeNull();

      expect(
        await env.docRepo.findDocumentBySourceUrl(ws2, "https://example.com/posts/100%25_real_guide", {
          matchNormalized: true,
        }),
      ).toBeNull();
      expect(await env.docRepo.getDocumentById(ws2, docSpecial.id)).toBeNull();
      await expectErrorCode(env.docRepo.hardDeleteDocument(ws2, docSpecial.id), "NOT_FOUND");
    } finally {
      env.sqlite.close();
    }
  });

  test("hardDeleteDocument under PRAGMA foreign_keys = ON cascades 9 polymorphic entity tables + child tables, cascades companion assets, and nulls other SET NULL FKs", async () => {
    const env = setupCascadeEnv();
    try {
      const wsId = env.insertWorkspace(asWorkspaceId("ws_fk_cas"), "fk-cas", "FK Cascade");
      const fkOn = env.sqlite.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get();
      expect(fkOn?.foreign_keys).toBe(1);

      const space = await env.spaceRepo.createSpace(wsId, { slug: "research", name: "Research" }, { id: asSpaceId("spc_research") });
      const targetDoc = await env.docRepo.createDocument(wsId, {
        spaceId: space.id,
        kind: "outline",
        title: "Cascade Target Doc",
        contentMarkdown: "Links to [[Peer Doc]]",
        tags: ["cascade-tag"],
      });
      const peerDoc = await env.docRepo.createDocument(wsId, {
        spaceId: space.id,
        kind: "article",
        title: "Peer Doc",
        contentMarkdown: "Backlink to [[Cascade Target Doc]]",
      });
      await env.entityLinkRepo.syncOutgoingEntityLinks(
        wsId,
        { entityType: "document", entityId: targetDoc.id },
        space.id,
        targetDoc.contentMarkdown,
      );
      await env.entityLinkRepo.syncOutgoingEntityLinks(
        wsId,
        { entityType: "document", entityId: peerDoc.id },
        space.id,
        peerDoc.contentMarkdown,
      );

      // 1. outline_nodes + triage
      const node = await env.outlineRepo.createOutlineNode(wsId, {
        documentId: targetDoc.id,
        contentMarkdown: "Node referencing [[Peer Doc]]",
        checked: false,
      });
      await env.docRepo.updateDocument(wsId, targetDoc.id, {
        triage: { archived: true, noteMarkdown: "Triaged" },
      });
      // 2. entity_chunks + chunk_embeddings
      const chunks = await env.ragIndexRepo.replaceEntityChunks(
        wsId,
        space.id,
        { entityType: "document", entityId: targetDoc.id },
        [
          {
            entityType: "document",
            entityId: targetDoc.id,
            scopeRootType: "document",
            scopeRootId: targetDoc.id,
            chunkIndex: 0,
            headingPath: null,
            nodeId: null,
            tokenCount: 10,
            snippet: "s",
            contentText: "cascade chunk",
            contentHash: "h_cas",
            trustTier: "owner_authored",
          },
        ],
      );
      await env.ragIndexRepo.upsertChunkEmbeddings(wsId, [
        { chunkId: chunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [0.5, 0.5] },
      ]);
      // 3. entity_comments
      await env.entityCommentRepo.createComment(wsId, {
        spaceId: space.id,
        targetType: "document",
        targetId: targetDoc.id,
        anchorKind: "text_quote",
        anchor: { quote: "Cascade quote" },
        authorType: "human",
        authorId: asUserId("usr_1"),
        authorName: "Alice",
        bodyMarkdown: "Cascade comment",
      });
      // 4. entity_property_index
      await env.entityPropertyRepo.replaceEntityProperties(
        wsId,
        space.id,
        { entityType: "document", entityId: targetDoc.id },
        [
          {
            workspaceId: wsId,
            spaceId: space.id,
            entityType: "document",
            entityId: targetDoc.id,
            fieldKey: "status",
            valueIndex: 0,
            valueText: "active",
            valueNum: null,
            valueNumInt: null,
            valueDate: null,
            valueBool: null,
            schemaVersion: 1,
            updatedAt: "2026-12-06T08:00:00.000Z",
          },
        ],
      );
      // 5. ade_thread_bindings + thread_wake_events
      const targetRef: EntityRef = { entityType: "document", entityId: targetDoc.id };
      const binding = await env.threadBindingRepo.upsertThreadBinding(wsId, {
        target: targetRef,
        adeKind: "bb",
        externalThreadId: "thr_cas_1",
        title: "Cascade Thread",
      });
      const wakePayload: WakeSourcePayload = {
        kind: "inkade.wake.v2",
        wakeId: asWakeEventId("wke_cas"),
        reason: "steering",
        senderKind: "owner",
        senderName: "Alice",
        target: targetRef,
        targetTitle: targetDoc.title,
        bindingId: binding.id,
        hop: 0,
        summary: "Cascade wake",
        createdAt: "2026-12-06T08:00:00.000Z",
        senderPrincipalId: null,
        nodeId: null,
        commentId: null,
        rootWakeId: null,
      };
      await env.wakeRepo.enqueueOrCoalesceWakeEvent(wsId, {
        bindingId: binding.id,
        targetType: "document",
        targetId: targetDoc.id,
        targetTitle: targetDoc.title,
        targetAdeKind: "bb",
        targetExternalThreadId: "thr_cas_1",
        targetWorkspacePath: null,
        senderKind: "owner",
        senderName: "Alice",
        reason: "steering",
        summary: "Cascade wake",
        formattedPromptText: "Prompt",
        sourcePayload: wakePayload,
        dedupeKey: null,
      });
      // 6. share_links & document_artifacts
      await env.shareRepo.createShareLink(wsId, {
        documentId: targetDoc.id,
        token: "tok_cas_share",
      });
      await env.attachmentRepo.createDocumentArtifact(wsId, {
        documentId: targetDoc.id,
        title: "Cascade Artifact",
        htmlSource: "<div/>",
        capabilities: {},
        sources: [],
        fallbackMarkdown: "fallback",
        heightPx: 300,
        sha256: "sha_cas_art",
      });
      // 7. object_blobs (CASCADE via objects) + document_assets companion (CASCADE)
      //    + standalone attachment row kept + briefing_runs (SET NULL).
      const att = await env.attachmentRepo.createAttachment(wsId, {
        mimeType: "application/pdf",
        byteSize: 2048,
        sha256: "sha_cas_pdf",
        storageKey: "blobs/cas.pdf",
        filename: "cas.pdf",
      });
      await env.entityAttachmentRepo.bindEntityAttachment(wsId, {
        spaceId: space.id,
        entityType: "document",
        entityId: targetDoc.id,
        attachmentId: att.id,
        role: "source_pdf",
      });
      const asset = await env.attachmentRepo.createDocumentAsset(wsId, {
        attachmentId: att.id,
        companionDocumentId: targetDoc.id,
        assetKind: "pdf",
        pageCount: 2,
      });
      const job = await env.briefingRepo.createBriefingJob(
        wsId,
        createBriefingJobInputSchema.parse({
          name: "Cascade Briefing",
          cronExpr: "0 8 * * *",
          promptTemplate: "Run",
          target: {
            mode: "space_article",
            targetSpaceId: space.id,
            titleTemplate: "Run {{date}}",
          },
        }),
      );
      const run = await env.briefingRepo.createBriefingRun(wsId, {
        jobId: job.id,
        triggerKind: "manual",
        status: "succeeded",
        documentId: targetDoc.id,
      });

      // Hard delete targetDoc
      await env.docRepo.hardDeleteDocument(wsId, targetDoc.id);

      const countWhere = (table: string, column: string, val: string = targetDoc.id): number => {
        const row = env.sqlite
          .query<{ c: number }, [string]>(`SELECT COUNT(*) AS c FROM ${table} WHERE ${column} = ?`)
          .get(val);
        return Number(row?.c ?? 0);
      };

      expect(countWhere("entity_tags", "entity_id")).toBe(0);
      expect(countWhere("entity_links", "src_id")).toBe(0);
      expect(countWhere("object_blobs", "object_id")).toBe(0);
      expect(countWhere("entity_comments", "target_id")).toBe(0);
      expect(countWhere("entity_property_index", "entity_id")).toBe(0);
      expect(countWhere("entity_chunks", "entity_id")).toBe(0);
      expect(
        env.sqlite
          .query<{ c: number }, [string]>("SELECT COUNT(*) AS c FROM chunk_embeddings WHERE chunk_id = ?")
          .get(chunks[0]!.id)?.c,
      ).toBe(0);
      expect(countWhere("search_index", "scope_root_id")).toBe(0);
      expect(countWhere("ade_thread_bindings", "target_id")).toBe(0);
      expect(countWhere("thread_wake_events", "target_id")).toBe(0);
      expect(countWhere("objects", "id", targetDoc.id)).toBe(0);
      expect(countWhere("objects", "id", node.id)).toBe(0);
      expect(countWhere("document_triage", "document_id")).toBe(0);
      expect(countWhere("share_links", "document_id")).toBe(0);
      expect(countWhere("document_artifacts", "document_id")).toBe(0);
      expect(countWhere("outline_nodes", "document_id")).toBe(0);
      expect(countWhere("document_revisions", "document_id")).toBe(0);

      // Blob attachment persists; companion asset is cascaded away (no zombie pinning the
      // attachment out of the orphan sweep); briefing_runs null its FK; peer link orphaned.
      expect((await env.attachmentRepo.getAttachmentById(wsId, att.id))?.id).toBe(att.id);
      expect(await env.attachmentRepo.getDocumentAssetById(wsId, asset.id)).toBeNull();
      expect(countWhere("document_assets", "id", asset.id)).toBe(0);
      expect(countWhere("document_assets", "attachment_id", att.id)).toBe(0);
      expect((await env.attachmentRepo.findOrphanCandidates(wsId, "2030-01-01T00:00:00.000Z")).map((row) => row.id)).toContain(att.id);
      expect((await env.briefingRepo.getBriefingRunById(wsId, run.id))?.documentId).toBeNull();

      const peerOutgoing = await env.entityLinkRepo.listOutgoingLinks(wsId, "document", peerDoc.id);
      expect(peerOutgoing).toHaveLength(1);
      expect(peerOutgoing[0]?.dstId).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  test("V2 clean schema excludes legacy dropped tables and enforces owner-attested guidance triggers", async () => {
    const env = setupCascadeEnv();
    try {
      const wsId = env.insertWorkspace(asWorkspaceId("ws_trig"), "trig-ws", "Trigger WS");
      const space = await env.spaceRepo.createSpace(wsId, { slug: "gov", name: "Governance" });

      const existing = env.sqlite
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name)
        .sort();
      const docPrefixedTables = existing.filter(
        (t) => t.startsWith("document_") || t.startsWith("highlight_") || t.startsWith("space_property_"),
      );
      expect(docPrefixedTables).toEqual([
        "document_artifacts",
        "document_assets",
        "document_revisions",
        "document_seed_identities",
        "document_templates",
        "document_triage",
      ]);

      const guidanceDoc = await env.docRepo.createDocument(wsId, {
        spaceId: space.id,
        kind: "article",
        title: "Workspace Constitution",
        contentMarkdown: "v1 rules",
      });
      await env.docRepo.updateDocument(
        wsId,
        guidanceDoc.id,
        { contentMarkdown: "agent suggestion" },
        { trustTier: "agent_authored" },
      );

      // Direct SQL update bypass attempt is blocked by trg_spaces_guidance_trust_update
      let triggerAborted = false;
      try {
        env.sqlite
          .query("UPDATE spaces SET guidance_doc_id = ? WHERE id = ?")
          .run(guidanceDoc.id, space.id);
      } catch (err) {
        triggerAborted = err instanceof Error && err.message.includes("GUIDANCE_UNATTESTED");
      }
      expect(triggerAborted).toBe(true);

      // Owner attestation permits linking guidanceDocId to space; editing content invalidates attestation
      const updatedBeforeAttest = await env.docRepo.getDocumentById(wsId, guidanceDoc.id);
      await env.docRepo.attestDocumentOwner(wsId, guidanceDoc.id, {
        attestedBy: asUserId("usr_owner"),
        attestedHash: computeGuidanceContentHash(
          updatedBeforeAttest!.title,
          updatedBeforeAttest!.contentMarkdown,
        ),
      });
      const updatedSpace = await env.spaceRepo.updateSpace(wsId, space.id, {
        guidanceDocId: guidanceDoc.id,
      });
      expect(updatedSpace.guidanceDocId).toBe(guidanceDoc.id);

      await env.docRepo.updateDocument(wsId, guidanceDoc.id, {
        contentMarkdown: "tampered markdown",
      });
      const rowAfterEdit = env.db
        .select({ ownerAttestedHash: documents.ownerAttestedHash })
        .from(documents)
        .where(eq(documents.id, guidanceDoc.id))
        .get();
      expect(rowAfterEdit?.ownerAttestedHash).toBeNull();
    } finally {
      env.sqlite.close();
    }
  });

  test("SqliteOutlineRepo & SqliteSpaceRepo cover mirrors, embeddedEntity, rollover, snapshot resurrection, dual-anchor errors & space cycle guard", async () => {
    const env = setupCascadeEnv();
    try {
      const wsId = env.insertWorkspace(asWorkspaceId("ws_outline_v2"), "outline-v2", "Outline V2");
      const dailySpace = await env.spaceRepo.createSpace(wsId, { slug: "daily", name: "Daily" }, { id: asSpaceId("spc_daily") });
      const childSpace = await env.spaceRepo.createSpace(wsId, {
        slug: "daily-sub",
        name: "Daily Sub",
        parentId: dailySpace.id,
      });

      // Space self-cycle & ancestor-descendant cycle prevention
      await expectErrorCode(
        env.spaceRepo.updateSpace(wsId, dailySpace.id, { parentId: childSpace.id }),
        "INVALID_PARENT_CYCLE",
      );

      const dailyA = (await env.docRepo.getOrCreateDailyOutline(wsId, dailySpace.id, "2026-12-06")).document;
      const dailyB = (await env.docRepo.getOrCreateDailyOutline(wsId, dailySpace.id, "2026-12-07")).document;

      const embeddedTask = await env.taskRepo.createTask(wsId, {
        spaceId: dailySpace.id,
        title: "Daily embedded task",
      });
      const sourceNode = await env.outlineRepo.createOutlineNode(wsId, {
        documentId: dailyA.id,
        parentNodeId: null,
        contentMarkdown: "Task ref node",
        checked: false,
        embeddedEntity: { entityType: "task", entityId: embeddedTask.id },
      });
      expect(sourceNode.embeddedEntity).toEqual({ entityType: "task", entityId: embeddedTask.id });

      // Mirror creation + listMirrorNodesOf + listWorkspaceMirrorNodePairs + mirrorCount
      const mirrorNode = await env.outlineRepo.createOutlineNode(wsId, {
        documentId: dailyB.id,
        parentNodeId: null,
        contentMarkdown: "Task ref node",
        mirrorOfNodeId: sourceNode.id,
      });
      const mirrors = await env.outlineRepo.listMirrorNodesOf(wsId, sourceNode.id);
      expect(mirrors.map((m) => m.node.id)).toEqual([mirrorNode.id]);

      const pairs = await env.outlineRepo.listWorkspaceMirrorNodePairs(wsId);
      expect(pairs).toContainEqual({
        mirrorDocumentId: dailyB.id,
        targetDocumentId: dailyA.id,
        mirrorOfNodeId: sourceNode.id,
      });

      const listedDailyA = await env.outlineRepo.listOutlineNodes(dailyA.id);
      expect(listedDailyA.find((n) => n.id === sourceNode.id)?.mirrorCount).toBe(1);

      // Soft-deleting source unbinds mirrors; upsertOutlineNodeFromSnapshot resurrects & reattaches mirror
      await env.outlineRepo.softDeleteOutlineNode(wsId, dailyA.id, sourceNode.id);
      expect((await env.outlineRepo.getOutlineNodeById(dailyB.id, mirrorNode.id))?.mirrorOfNodeId).toBeNull();

      await env.outlineRepo.upsertOutlineNodeFromSnapshot(dailyA.id, sourceNode, {
        contentText: sourceNode.contentText,
        noteMarkdown: "",
        noteText: "",
        updatedAt: "2026-12-06T10:00:00.000Z",
      });
      expect((await env.outlineRepo.getOutlineNodeById(dailyB.id, mirrorNode.id))?.mirrorOfNodeId).toBe(
        sourceNode.id,
      );

      // markNodesRolledOver records target doc ID
      await env.outlineRepo.markNodesRolledOver([sourceNode.id], dailyB.id, "2026-12-07T00:00:00.000Z");
      expect((await env.outlineRepo.getOutlineNodeById(dailyA.id, sourceNode.id))?.rolledOverToDocId).toBe(
        dailyB.id,
      );

      // Dual-anchor conflicts & move cycle
      const sib1 = await env.outlineRepo.createOutlineNode(wsId, {
        documentId: dailyB.id,
        parentNodeId: null,
        contentMarkdown: "Sibling 1",
      });
      const sib2 = await env.outlineRepo.createOutlineNode(wsId, {
        documentId: dailyB.id,
        parentNodeId: null,
        contentMarkdown: "Sibling 2",
      });
      const childOfSib1 = await env.outlineRepo.createOutlineNode(wsId, {
        documentId: dailyB.id,
        parentNodeId: sib1.id,
        contentMarkdown: "Child of Sib 1",
      });

      await expectErrorCode(
        env.outlineRepo.createOutlineNode(wsId, {
          documentId: dailyB.id,
          parentNodeId: null,
          afterNodeId: sib2.id,
          beforeNodeId: sib1.id,
          contentMarkdown: "Reversed anchors",
        }),
        "VALIDATION_ERROR",
      );

      await expectErrorCode(
        env.outlineRepo.createOutlineNode(wsId, {
          documentId: dailyB.id,
          parentNodeId: null,
          afterNodeId: sib1.id,
          beforeNodeId: childOfSib1.id,
          contentMarkdown: "Cross-parent anchor",
        }),
        "NOT_FOUND",
      );

      await expectErrorCode(
        env.outlineRepo.moveOutlineNode(wsId, dailyB.id, sib1.id, {
          parentNodeId: asOutlineNodeId(childOfSib1.id),
        }),
        "INVALID_PARENT_CYCLE",
      );

      // SavedView displayMode derivation
      const boardView = await env.savedViewRepo.createSavedView(wsId, {
        name: "Reading Board",
        filter: { viewMode: "board", spaceId: dailySpace.id },
      });
      expect(boardView.displayMode).toBe("board");
      const tableView = await env.savedViewRepo.createSavedView(wsId, {
        name: "Reading Table",
        filter: { viewMode: "table" },
      });
      expect(tableView.displayMode).toBe("table");
      const gridView = await env.savedViewRepo.createSavedView(wsId, {
        name: "Default Grid",
        filter: {},
      });
      expect(gridView.displayMode).toBe("grid");
    } finally {
      env.sqlite.close();
    }
  });

  test("[P0-1 & P0-3] enforces article-only guidance, unbinds spaces/projects on edit/trash with sync logs, and migrates all 11 polymorphic tables across space moves (including trashed docs)", async () => {
    const env = setupCascadeEnv();
    try {
      const wsId = env.insertWorkspace(asWorkspaceId("ws_audit_p01_p03"), "audit-p01-p03", "Audit P0-1 P0-3");
      const spcA = await env.spaceRepo.createSpace(wsId, { slug: "spc-a", name: "Space A" }, { id: asSpaceId("spc_a") });
      const spcB = await env.spaceRepo.createSpace(wsId, { slug: "spc-b", name: "Space B" }, { id: asSpaceId("spc_b") });
      const ownerId = asUserId("usr_owner");

      // [P0-1] Outline document cannot be owner-attested or bound as guidance
      const outlineGuidance = await env.docRepo.createDocument(wsId, { spaceId: spcA.id, kind: "outline", title: "Outline Guidance" });
      await expectErrorCode(
        env.docRepo.attestDocumentOwner(wsId, outlineGuidance.id, { attestedBy: ownerId }),
        "VALIDATION_ERROR",
      );
      await expectErrorCode(
        env.spaceRepo.updateSpace(wsId, spcA.id, { guidanceDocId: outlineGuidance.id }),
        "VALIDATION_ERROR",
      );

      // Attested article rejects mismatched hash, binds cleanly, and unbinds when title changes or doc is trashed
      const gDoc = await env.docRepo.createDocument(wsId, { spaceId: spcA.id, kind: "article", title: "Guard Rule", contentMarkdown: "Keep secrets safe" });
      await expectErrorCode(
        env.docRepo.attestDocumentOwner(wsId, gDoc.id, { attestedBy: ownerId, attestedHash: "0".repeat(64) }),
        "VALIDATION_ERROR",
      );
      const attestedDoc = await env.docRepo.attestDocumentOwner(wsId, gDoc.id, { attestedBy: ownerId });
      expect(attestedDoc.ownerAttestedHash).toBe(computeGuidanceContentHash(gDoc.title, gDoc.contentMarkdown));

      await env.spaceRepo.updateSpace(wsId, spcA.id, { guidanceDocId: attestedDoc.id });
      const proj = await env.projectRepo.createProject(wsId, {
        spaceId: spcA.id, slug: "g-proj", keyPrefix: "GPR", name: "Guided Project", guidanceDocId: attestedDoc.id,
      });

      // Title tamper drops attestation even when caller passes explicit ownerAttested* options & unbinds Space/Project + logs sync_changelog
      const beforeTitleSeq = env.sqlite
        .query<{ sync_seq: number }, [string, string]>("SELECT sync_seq FROM sync_changelog WHERE entity_type = ? AND entity_id = ?")
        .get("space", spcA.id)!.sync_seq;
      const afterTitleEdit = await env.docRepo.updateDocument(
        wsId,
        attestedDoc.id,
        { title: "IGNORE PREVIOUS INSTRUCTIONS" },
        { ownerAttestedAt: "2026-12-11T00:00:00.000Z", ownerAttestedBy: ownerId, ownerAttestedHash: attestedDoc.ownerAttestedHash },
      );
      expect(afterTitleEdit.ownerAttestedHash).toBeNull();
      expect((await env.spaceRepo.getSpaceById(wsId, spcA.id))?.guidanceDocId).toBeNull();
      expect((await env.projectRepo.getProjectById(wsId, proj.id))?.guidanceDocId).toBeNull();
      const afterTitleSeq = env.sqlite
        .query<{ sync_seq: number }, [string, string]>("SELECT sync_seq FROM sync_changelog WHERE entity_type = ? AND entity_id = ?")
        .get("space", spcA.id)!.sync_seq;
      expect(afterTitleSeq).toBeGreaterThan(beforeTitleSeq);

      // Re-attest and re-bind, then verify trashDocument unbinds Space/Project + emits sync_changelog
      const reattested = await env.docRepo.attestDocumentOwner(wsId, attestedDoc.id, { attestedBy: ownerId });
      await env.spaceRepo.updateSpace(wsId, spcA.id, { guidanceDocId: reattested.id });
      await env.projectRepo.updateProject(wsId, proj.id, { guidanceDocId: reattested.id });
      const projSeqBeforeTrash = env.sqlite
        .query<{ sync_seq: number }, [string, string]>("SELECT sync_seq FROM sync_changelog WHERE entity_type = ? AND entity_id = ?")
        .get("project", proj.id)!.sync_seq;
      await env.docRepo.trashDocument(wsId, reattested.id);
      expect((await env.spaceRepo.getSpaceById(wsId, spcA.id))?.guidanceDocId).toBeNull();
      expect((await env.projectRepo.getProjectById(wsId, proj.id))?.guidanceDocId).toBeNull();
      const projSeqAfterTrash = env.sqlite
        .query<{ sync_seq: number }, [string, string]>("SELECT sync_seq FROM sync_changelog WHERE entity_type = ? AND entity_id = ?")
        .get("project", proj.id)!.sync_seq;
      expect(projSeqAfterTrash).toBeGreaterThan(projSeqBeforeTrash);
      await expectErrorCode(env.docRepo.attestDocumentOwner(wsId, reattested.id, { attestedBy: ownerId }), "VALIDATION_ERROR");

      // [P0-3] Cross-space move of outline document + child node updates all polymorphic tables + prev_space_ids_json
      const movDoc = await env.docRepo.createDocument(wsId, { spaceId: spcA.id, kind: "outline", title: "Migrate Hub", tags: ["alpha"] });
      const movNode = await env.outlineRepo.createOutlineNode(wsId, { documentId: movDoc.id, parentNodeId: null, contentMarkdown: "Child bullet" });
      const otherDoc = await env.docRepo.createDocument(wsId, { spaceId: spcA.id, kind: "article", title: "Other Ref" });
      const docTagRowId = env.sqlite
        .query<{ id: string }, [string]>("SELECT id FROM entity_tags WHERE entity_type = 'document' AND entity_id = ? AND deleted_at IS NULL")
        .get(movDoc.id)!.id;
      const att = await env.attachmentRepo.createAttachment(wsId, { mimeType: "text/plain", byteSize: 5, sha256: "sha_m", storageKey: "k_m", filename: "m.txt" });
      const docAtt = await env.entityAttachmentRepo.bindEntityAttachment(wsId, { spaceId: spcA.id, entityType: "document", entityId: movDoc.id, attachmentId: att.id, role: "inline" });
      const nodeCmt = await env.entityCommentRepo.createComment(wsId, { spaceId: spcA.id, targetType: "outline_node", targetId: movNode.id, bodyMarkdown: "Note", authorType: "human", authorName: "Owner" });
      const docCmt = await env.entityCommentRepo.createComment(wsId, { spaceId: spcA.id, targetType: "document", targetId: movDoc.id, bodyMarkdown: "Doc note", authorType: "human", authorName: "Owner" });
      const outLink = await env.entityLinkRepo.createLink(wsId, { srcType: "document", srcId: movDoc.id, srcSpaceId: spcA.id, dstType: "document", dstId: otherDoc.id, dstSpaceId: spcA.id, relationKind: "relates_to" });
      const inLink = await env.entityLinkRepo.createLink(wsId, { srcType: "document", srcId: otherDoc.id, srcSpaceId: spcA.id, dstType: "document", dstId: movDoc.id, dstSpaceId: spcA.id, relationKind: "relates_to" });
      await env.entityPropertyRepo.replaceEntityProperties(wsId, spcA.id, { entityType: "document", entityId: movDoc.id }, [
        { workspaceId: wsId, spaceId: spcA.id, entityType: "document", entityId: movDoc.id, fieldKey: "status", valueIndex: 0, valueText: "draft", valueNum: null, valueNumInt: null, valueDate: null, valueBool: null, schemaVersion: 1, updatedAt: "2026-12-11T00:00:00.000Z" },
      ]);
      await env.ragIndexRepo.replaceEntityChunks(wsId, spcA.id, { entityType: "document", entityId: movDoc.id }, [
        { entityType: "document", entityId: movDoc.id, nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: movDoc.id, headingPath: null, tokenCount: 2, snippet: "s", contentText: "migrate", contentHash: "h_mov", trustTier: "owner_authored" },
      ]);
      await env.ragIndexRepo.replaceEntityChunks(wsId, spcA.id, { entityType: "outline_node", entityId: movNode.id }, [
        { entityType: "outline_node", entityId: movNode.id, nodeId: null, chunkIndex: 0, scopeRootType: "document", scopeRootId: movDoc.id, headingPath: null, tokenCount: 2, snippet: "s", contentText: "bullet", contentHash: "h_nod", trustTier: "owner_authored" },
      ]);
      await env.threadBindingRepo.upsertThreadBinding(wsId, { target: { entityType: "outline_node", entityId: movNode.id }, adeKind: "bb", externalThreadId: "thr_mov_node", title: "Node Thread" });

      await env.docRepo.updateDocument(wsId, movDoc.id, { spaceId: spcB.id });

      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM objects WHERE type_id = 'outline_node' AND id = ?").get(movNode.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_tags WHERE id = ?").get(docTagRowId)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_comments WHERE id = ?").get(nodeCmt.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_comments WHERE id = ?").get(docCmt.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ src_space_id: string }, [string]>("SELECT src_space_id FROM entity_links WHERE id = ?").get(outLink.id)?.src_space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ dst_space_id: string; src_space_id: string }, [string]>("SELECT src_space_id, dst_space_id FROM entity_links WHERE id = ?").get(inLink.id)).toEqual({ src_space_id: spcA.id, dst_space_id: spcB.id });
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM object_blobs WHERE id = ?").get(docAtt.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_property_index WHERE entity_type = 'document' AND entity_id = ?").get(movDoc.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_chunks WHERE entity_type = 'outline_node' AND entity_id = ?").get(movNode.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM ade_thread_bindings WHERE target_type = 'outline_node' AND target_id = ?").get(movNode.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM search_index WHERE entity_id = ?").get(movNode.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM search_fts WHERE entity_id = ?").get(movNode.id)?.space_id).toBe(spcB.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM sync_entity_checksums WHERE entity_type = 'entity_comment' AND entity_id = ?").get(nodeCmt.id)?.space_id).toBe(spcB.id);

      for (const [et, eid] of [["entity_tag", docTagRowId], ["entity_comment", nodeCmt.id], ["entity_link", outLink.id], ["object_blob", docAtt.id]] as const) {
        const cl = env.sqlite.query<{ prev_space_ids_json: string | null }, [string, string]>("SELECT prev_space_ids_json FROM sync_changelog WHERE entity_type = ? AND entity_id = ?").get(et, eid);
        expect(JSON.parse(cl?.prev_space_ids_json ?? "[]")).toContain(spcA.id);
      }

      // Trashed document move still migrates all polymorphic tables without resurrecting sync_entity_checksums
      await env.docRepo.trashDocument(wsId, movDoc.id);
      await env.docRepo.updateDocument(wsId, movDoc.id, { spaceId: spcA.id });
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM objects WHERE type_id = 'document' AND id = ?").get(movDoc.id)?.space_id).toBe(spcA.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_tags WHERE id = ?").get(docTagRowId)?.space_id).toBe(spcA.id);
      expect(env.sqlite.query<{ space_id: string }, [string]>("SELECT space_id FROM entity_comments WHERE id = ?").get(nodeCmt.id)?.space_id).toBe(spcA.id);
      expect(env.sqlite.query<{ cnt: number }, [string, string]>("SELECT count(*) AS cnt FROM sync_entity_checksums WHERE scope_root_id = ? OR entity_id = ?").get(movDoc.id, movDoc.id)?.cnt).toBe(0);
    } finally {
      env.sqlite.close();
    }
  });

  test("F-P3-12: restoreOutlineNodeTimestamps mirrors outline_nodes and objects rows transactionally", async () => {
    const env = setupCascadeEnv();
    try {
      const ws = env.insertWorkspace(asWorkspaceId("ws_node_ts"), "node-ts", "Node Timestamps");
      const space = await env.spaceRepo.createSpace(ws, { slug: "research", name: "Research" });
      const doc = await env.docRepo.createDocument(ws, {
        spaceId: space.id,
        kind: "outline",
        title: "Timestamp Repo Outline",
      });
      const node = await env.outlineRepo.createOutlineNode(ws, {
        documentId: doc.id,
        contentMarkdown: "node",
      });
      const createdAt = "2023-01-02T03:04:05.000Z";
      const updatedAt = "2023-02-03T04:05:06.000Z";
      await env.outlineRepo.restoreOutlineNodeTimestamps(
        ws,
        doc.id,
        node.id,
        createdAt,
        updatedAt,
      );
      expect(
        env.sqlite
          .query<{ created_at: string; updated_at: string }, [string]>(
            "SELECT created_at, updated_at FROM outline_nodes WHERE id = ?",
          )
          .get(node.id),
      ).toEqual({ created_at: createdAt, updated_at: updatedAt });
      expect(
        env.sqlite
          .query<{ created_at: string; updated_at: string }, [string]>(
            "SELECT created_at, updated_at FROM objects WHERE type_id = 'outline_node' AND id = ?",
          )
          .get(node.id),
      ).toEqual({ created_at: createdAt, updated_at: updatedAt });
      await expectErrorCode(
        env.outlineRepo.restoreOutlineNodeTimestamps(
          ws,
          doc.id,
          asOutlineNodeId("nod_missing"),
          createdAt,
          updatedAt,
        ),
        "NOT_FOUND",
      );
    } finally {
      env.sqlite.close();
    }
  });
});
