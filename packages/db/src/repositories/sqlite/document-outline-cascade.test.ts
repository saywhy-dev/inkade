import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  asOutlineNodeId,
  asSpaceId,
  asUserId,
  asWakeEventId,
  asWorkspaceId,
  createBriefingJobInputSchema,
  InkadeError,
  type EntityRef,
  type WakeSourcePayload,
  type WorkspaceId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { documents, workspaces } from "../../schema/sqlite.ts";
import { createSqliteAttachmentRepo } from "./attachment.repo.ts";
import { createSqliteBriefingRepo } from "./briefing.repo.ts";
import { createSqliteDocumentRepo } from "./document.repo.ts";
import { createSqliteEntityAttachmentRepo } from "./entity-attachment.repo.ts";
import { createSqliteEntityCommentRepo } from "./entity-comment.repo.ts";
import { createSqliteEntityLinkRepo } from "./entity-link.repo.ts";
import { createSqliteEntityPropertyRepo } from "./entity-property.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { createSqliteOutlineRepo } from "./outline.repo.ts";
import { createSqliteProjectRepo } from "./project.repo.ts";
import { createSqliteRagIndexRepo } from "./rag-index.repo.ts";
import { createSqliteSavedViewRepo } from "./saved-view.repo.ts";
import { createSqliteSearchFtsRepo } from "./search-fts.repo.ts";
import { createSqliteShareRepo } from "./share.repo.ts";
import { createSqliteSpaceRepo } from "./space.repo.ts";
import { createSqliteTaskRepo } from "./task.repo.ts";
import { createSqliteThreadBindingRepo } from "./thread-binding.repo.ts";
import { SqliteTransactionRunner } from "./transaction.ts";
import { createSqliteWakeRepo } from "./wake.repo.ts";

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
  const ctx: SqliteRepoContext = {
    sqlite,
    db,
    tx: new SqliteTransactionRunner(sqlite),
  };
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
    spaceRepo: createSqliteSpaceRepo(ctx),
    docRepo: createSqliteDocumentRepo(ctx),
    outlineRepo: createSqliteOutlineRepo(ctx),
    taskRepo: createSqliteTaskRepo(ctx),
    projectRepo: createSqliteProjectRepo(ctx),
    savedViewRepo: createSqliteSavedViewRepo(ctx),
    searchFtsRepo: createSqliteSearchFtsRepo(ctx),
    ragIndexRepo: createSqliteRagIndexRepo(ctx),
    entityLinkRepo: createSqliteEntityLinkRepo(ctx),
    entityAttachmentRepo: createSqliteEntityAttachmentRepo(ctx),
    entityCommentRepo: createSqliteEntityCommentRepo(ctx),
    entityPropertyRepo: createSqliteEntityPropertyRepo(ctx),
    attachmentRepo: createSqliteAttachmentRepo(ctx),
    threadBindingRepo: createSqliteThreadBindingRepo(ctx),
    wakeRepo: createSqliteWakeRepo(ctx),
    shareRepo: createSqliteShareRepo(ctx),
    briefingRepo: createSqliteBriefingRepo(ctx),
  };
}

describe("Document lifecycle, V2 polymorphic FK cascades, trust triggers, Outline & Space invariants", () => {
  test("updateDocument cross-space move syncs search_fts & entity_roots; restoreDocument re-indexes outline nodes; findDocumentBySourceUrl escapes LIKE wildcards", async () => {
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

  test("hardDeleteDocument under PRAGMA foreign_keys = ON cascades 9 polymorphic entity tables + child tables and nulls SET NULL FKs", async () => {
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
      // 7. entity_attachments (CASCADE) + standalone attachments/document_assets/briefing_runs (SET NULL)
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
      expect(countWhere("entity_attachments", "entity_id")).toBe(0);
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
      expect(countWhere("entity_roots", "entity_id", targetDoc.id)).toBe(0);
      expect(countWhere("entity_roots", "entity_id", node.id)).toBe(0);
      expect(countWhere("document_triage", "document_id")).toBe(0);
      expect(countWhere("share_links", "document_id")).toBe(0);
      expect(countWhere("document_artifacts", "document_id")).toBe(0);
      expect(countWhere("outline_nodes", "document_id")).toBe(0);
      expect(countWhere("document_revisions", "document_id")).toBe(0);

      // Blob attachment persists; document_assets & briefing_runs null FK; peer link orphaned
      expect((await env.attachmentRepo.getAttachmentById(wsId, att.id))?.id).toBe(att.id);
      expect((await env.attachmentRepo.getDocumentAssetById(wsId, asset.id))?.companionDocumentId).toBeNull();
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

      const droppedTables = [
        "document_tags",
        "document_links",
        "document_tasks",
        "document_highlights",
        "highlight_comments",
        "document_chunks",
        "space_property_schemas",
      ];
      const existing = env.sqlite
        .query<{ name: string }, []>("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((r) => r.name);
      for (const legacyTable of droppedTables) {
        expect(existing).not.toContain(legacyTable);
      }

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
      await env.docRepo.attestDocumentOwner(wsId, guidanceDoc.id, {
        attestedBy: asUserId("usr_owner"),
        attestedHash: "sha256:v1",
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
});
