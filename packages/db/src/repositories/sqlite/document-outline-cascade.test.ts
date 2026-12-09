import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asAttachmentId,
  asDocumentId,
  asOutlineNodeId,
  asUserId,
  asWakeEventId,
  asWorkspaceId,
  createBriefingJobInputSchema,
  type WakeSourcePayload,
} from "@inkade/core";
import {
  createSqliteDatabase,
  createSqliteRepositories,
  DEFAULT_SPACE_IDS,
  resolveSqliteMigrationsFolder,
} from "../../index.ts";
import {
  expectInkadeError,
  seedTestDocument,
  seedTestOutlineNode,
  withTestDb,
} from "../../test-helpers/sqlite-harness.ts";

const LEGACY_0001_TAGS = ["0000_init", "0001_fts5"] as const;

function buildLegacy0001MigrationsDir(root: string): string {
  const source = resolveSqliteMigrationsFolder();
  const target = join(root, "drizzle-0001");
  mkdirSync(join(target, "meta"), { recursive: true });
  for (const tag of LEGACY_0001_TAGS) {
    writeFileSync(join(target, `${tag}.sql`), readFileSync(join(source, `${tag}.sql`)));
  }
  const journal = JSON.parse(readFileSync(join(source, "meta/_journal.json"), "utf8")) as {
    entries: { tag: string }[];
  };
  writeFileSync(
    join(target, "meta/_journal.json"),
    JSON.stringify({
      ...journal,
      entries: journal.entries.filter((e) =>
        (LEGACY_0001_TAGS as readonly string[]).includes(e.tag),
      ),
    }),
  );
  return target;
}

describe("Document lifecycle, 13-table FK cascades, 0001->0004 upgrade backfill, Outline & Workspace invariants", () => {
  test("updateDocument cross-space move syncs search_fts & document_tasks; restoreDocument re-indexes outline nodes; findDocumentBySourceUrl escapes LIKE wildcards", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace, sqlite } = ctx;
      const otherWs = await repos.workspace.ensureWorkspace({
        slug: "other-doc-ws",
        name: "Other Doc WS",
        ownerUserId: "usr_other",
      });

      const outlineDoc = await seedTestDocument(ctx, {
        spaceId: DEFAULT_SPACE_IDS.inbox,
        kind: "outline",
        title: "Movable Outline",
      });
      await seedTestOutlineNode(ctx, outlineDoc.id, {
        contentMarkdown: "UniqueQuantumOutlineToken task item",
        checked: false,
      });

      // Move outline document from inbox -> research
      await repos.document.updateDocument(workspace.id, outlineDoc.id, {
        spaceId: DEFAULT_SPACE_IDS.research,
      });

      // Both search_fts (document + outline_node) and document_tasks must move to research
      const hitsInInbox = await repos.searchFts.searchFts(workspace.id, "UniqueQuantumOutlineToken", {
        spaceIds: [DEFAULT_SPACE_IDS.inbox],
      });
      const hitsInResearch = await repos.searchFts.searchFts(
        workspace.id,
        "UniqueQuantumOutlineToken",
        { spaceIds: [DEFAULT_SPACE_IDS.research] },
      );
      expect(hitsInInbox).toHaveLength(0);
      expect(hitsInResearch.some((h) => h.documentId === outlineDoc.id)).toBe(true);

      const movedTasks = await repos.outline.listDocumentTasks(workspace.id, {
        spaceIds: [DEFAULT_SPACE_IDS.research],
      });
      expect(movedTasks.some((t) => t.task.docId === outlineDoc.id)).toBe(true);
      expect(
        (
          await repos.outline.listDocumentTasks(workspace.id, {
            spaceIds: [DEFAULT_SPACE_IDS.inbox],
          })
        ).some((t) => t.task.docId === outlineDoc.id),
      ).toBe(false);

      // Trash hides outline node from search_fts and tasks; restore brings both back
      await repos.document.trashDocument(workspace.id, outlineDoc.id);
      expect(
        await repos.searchFts.searchFts(workspace.id, "UniqueQuantumOutlineToken"),
      ).toHaveLength(0);
      expect(
        (await repos.outline.listDocumentTasks(workspace.id)).some((t) => t.task.docId === outlineDoc.id),
      ).toBe(false);

      await repos.document.restoreDocument(workspace.id, outlineDoc.id);
      const restoredHits = await repos.searchFts.searchFts(
        workspace.id,
        "UniqueQuantumOutlineToken",
      );
      expect(restoredHits.some((h) => h.documentId === outlineDoc.id)).toBe(true);
      const restoredFtsRows = sqlite
        .query<{ entity_type: string }, [string]>(
          "SELECT entity_type FROM search_fts WHERE document_id = ?",
        )
        .all(outlineDoc.id);
      expect(restoredFtsRows.map((r) => r.entity_type).sort()).toEqual(["document", "outline_node"]);

      // findDocumentBySourceUrl escapes `%` and `_` in LIKE patterns & enforces workspace isolation
      const docSpecial = await seedTestDocument(ctx, {
        kind: "clip",
        title: "Special URL Clip",
        sourceUrl: "https://example.com/posts/100%25_real_guide?utm_source=x",
      });
      await seedTestDocument(ctx, {
        kind: "clip",
        title: "Decoy URL Clip",
        sourceUrl: "https://example.com/posts/100XXArealAguide",
      });

      const foundNormalized = await repos.document.findDocumentBySourceUrl(
        workspace.id,
        "https://example.com/posts/100%25_real_guide",
        { matchNormalized: true },
      );
      expect(foundNormalized?.id).toBe(docSpecial.id);

      // Searching a non-existent wildcard-heavy URL must NOT accidentally match decoy or special doc
      const noWildcardLeak = await repos.document.findDocumentBySourceUrl(
        workspace.id,
        "https://example.com/posts/100%_real_guide",
        { matchNormalized: true },
      );
      expect(noWildcardLeak).toBeNull();

      // Cross-workspace isolation
      expect(
        await repos.document.findDocumentBySourceUrl(
          otherWs.id,
          "https://example.com/posts/100%25_real_guide",
          { matchNormalized: true },
        ),
      ).toBeNull();
      expect(await repos.document.getDocumentById(otherWs.id, docSpecial.id)).toBeNull();
      await expectInkadeError(
        repos.document.hardDeleteDocument(otherWs.id, docSpecial.id),
        "NOT_FOUND",
      );
    });
  });

  test("hardDeleteDocument under PRAGMA foreign_keys = ON cascades or nulls all dependent tables", async () => {
    await withTestDb(
      async (ctx) => {
        const { repos, workspace, sqlite } = ctx;
        const fkOn = sqlite.query<{ foreign_keys: number }, []>("PRAGMA foreign_keys").get();
        expect(fkOn?.foreign_keys).toBe(1);

        const targetDoc = await seedTestDocument(ctx, {
          kind: "outline",
          title: "Cascade Target Doc",
          contentMarkdown: "- [ ] Track cascade [[Peer Doc]]",
          tags: ["cascade-tag"],
        });
        const peerDoc = await seedTestDocument(ctx, {
          kind: "article",
          title: "Peer Doc",
          contentMarkdown: `Backlink to [[Cascade Target Doc]]`,
        });

        // 1. outline_nodes + document_tasks
        await seedTestOutlineNode(ctx, targetDoc.id, {
          contentMarkdown: "Task referencing [[Peer Doc]]",
          checked: false,
        });
        // 2. document_triage
        await repos.document.updateDocument(workspace.id, targetDoc.id, {
          triage: { archived: true, noteMarkdown: "Triaged" },
        });
        // 3. document_chunks + chunk_embeddings
        const chunks = await repos.ragIndex.replaceDocumentChunks(workspace.id, targetDoc.id, [
          {
            chunkIndex: 0,
            headingPath: null,
            nodeId: null,
            tokenCount: 10,
            snippet: "s",
            contentText: "cascade chunk",
            contentHash: "h_cas",
          },
        ]);
        await repos.ragIndex.upsertChunkEmbeddings(workspace.id, [
          { chunkId: chunks[0]!.id, modelKey: "m1", dimensions: 2, vector: [0.5, 0.5] },
        ]);
        // 4. document_highlights + highlight_comments
        const hl = await repos.revisionLink.createDocumentHighlight(workspace.id, targetDoc.id, {
          quote: "Cascade quote",
        });
        await repos.revisionLink.createHighlightComment(workspace.id, {
          highlightId: hl.id,
          documentId: targetDoc.id,
          authorType: "human",
          authorId: asUserId("usr_1"),
          authorName: "Alice",
          bodyMarkdown: "Cascade comment",
        });
        // 5. ade_thread_bindings + thread_wake_events
        const binding = await repos.threadBinding.upsertThreadBinding(workspace.id, {
          documentId: targetDoc.id,
          adeKind: "bb",
          externalThreadId: "thr_cas_1",
          title: "Cascade Thread",
        });
        const wakePayload: WakeSourcePayload = {
          kind: "inkade.wake.v1",
          wakeId: asWakeEventId("wke_cas"),
          reason: "steering",
          senderKind: "owner",
          senderName: "Alice",
          documentId: targetDoc.id,
          documentTitle: targetDoc.title,
          bindingId: binding.id,
          summary: "Cascade wake",
          createdAt: "2026-12-06T08:00:00.000Z",
        };
        await repos.wake.enqueueOrCoalesceWakeEvent(workspace.id, {
          bindingId: binding.id,
          documentId: targetDoc.id,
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
        // 6. share_links
        await repos.share.createShareLink(workspace.id, {
          documentId: targetDoc.id,
          token: "tok_cas_share",
        });
        // 7. document_artifacts
        await repos.attachment.createDocumentArtifact(workspace.id, {
          documentId: targetDoc.id,
          title: "Cascade Artifact",
          htmlSource: "<div/>",
          capabilities: {},
          sources: [],
          fallbackMarkdown: "fallback",
          heightPx: 300,
          sha256: "sha_cas_art",
        });
        // 8. document_yjs_states (historical table FK cascade)
        sqlite
          .query(
            "INSERT INTO document_yjs_states (document_id, workspace_id, state_base64, updated_at) VALUES (?, ?, ?, ?)",
          )
          .run(targetDoc.id, workspace.id, "AQID", "2026-12-06T08:00:00.000Z");
        // 9. SET NULL tables: attachments, document_assets, agent_briefing_runs, incoming document_links
        const att = await repos.attachment.createAttachment(workspace.id, {
          documentId: targetDoc.id,
          mimeType: "application/pdf",
          byteSize: 2048,
          sha256: "sha_cas_pdf",
          storageKey: "blobs/cas.pdf",
          filename: "cas.pdf",
        });
        const asset = await repos.attachment.createDocumentAsset(workspace.id, {
          attachmentId: att.id,
          companionDocumentId: targetDoc.id,
          assetKind: "pdf",
          pageCount: 2,
        });
        const job = await repos.briefing.createBriefingJob(
          workspace.id,
          createBriefingJobInputSchema.parse({
            name: "Cascade Briefing",
            cronExpr: "0 8 * * *",
            promptTemplate: "Run",
            target: {
              mode: "space_article",
              targetSpaceId: DEFAULT_SPACE_IDS.research,
              titleTemplate: "Run {{date}}",
            },
          }),
        );
        const run = await repos.briefing.createBriefingRun(workspace.id, {
          jobId: job.id,
          triggerKind: "manual",
          status: "succeeded",
          documentId: targetDoc.id,
        });

        // Hard delete targetDoc
        await repos.document.hardDeleteDocument(workspace.id, targetDoc.id);

        const countWhere = (table: string, column: string): number => {
          const row = sqlite
            .query<{ c: number }, [string]>(`SELECT COUNT(*) AS c FROM ${table} WHERE ${column} = ?`)
            .get(targetDoc.id);
          return Number(row?.c ?? 0);
        };

        // Verify all CASCADE tables are cleanly zeroed
        expect(countWhere("document_tags", "document_id")).toBe(0);
        expect(countWhere("document_links", "source_document_id")).toBe(0);
        expect(countWhere("document_chunks", "doc_id")).toBe(0);
        expect(
          sqlite
            .query<{ c: number }, [string]>("SELECT COUNT(*) AS c FROM chunk_embeddings WHERE chunk_id = ?")
            .get(chunks[0]!.id)?.c,
        ).toBe(0);
        expect(countWhere("document_triage", "document_id")).toBe(0);
        expect(countWhere("document_tasks", "doc_id")).toBe(0);
        expect(countWhere("document_highlights", "document_id")).toBe(0);
        expect(countWhere("highlight_comments", "document_id")).toBe(0);
        expect(countWhere("ade_thread_bindings", "document_id")).toBe(0);
        expect(countWhere("share_links", "document_id")).toBe(0);
        expect(countWhere("document_artifacts", "document_id")).toBe(0);
        expect(countWhere("thread_wake_events", "document_id")).toBe(0);
        expect(countWhere("outline_nodes", "document_id")).toBe(0);
        expect(countWhere("document_revisions", "document_id")).toBe(0);
        expect(countWhere("document_yjs_states", "document_id")).toBe(0);

        // Verify all ON DELETE SET NULL tables keep their rows with nulled FK
        expect((await repos.attachment.getAttachmentById(workspace.id, att.id))?.documentId).toBeNull();
        expect(
          (await repos.attachment.getDocumentAssetById(workspace.id, asset.id))?.companionDocumentId,
        ).toBeNull();
        expect((await repos.briefing.getBriefingRunById(workspace.id, run.id))?.documentId).toBeNull();

        const peerOutgoing = await repos.revisionLink.listOutgoingLinks(workspace.id, peerDoc.id);
        expect(peerOutgoing).toHaveLength(1);
        expect(peerOutgoing[0]?.targetDocumentId).toBeNull();
      },
      { foreignKeys: true },
    );
  });

  test("0001 -> 0004 migration upgrades populated legacy database and backfills defaults cleanly", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-0001-0004-backfill-"));
    const dbFile = join(dir, "inkade.db");
    try {
      const legacy = createSqliteDatabase(dbFile, {
        migrationsFolder: buildLegacy0001MigrationsDir(dir),
      });
      legacy.sqlite.exec(`
        INSERT INTO workspaces (id, slug, name, owner_user_id, created_at, updated_at)
          VALUES ('ws_upg', 'upg', 'Upgrade WS', 'usr_owner', 't0', 't0');
        INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at)
          VALUES ('spc_upg', 'ws_upg', 'research', 'Research', 't0', 't0');
        INSERT INTO documents (id, workspace_id, space_id, kind, title, slug, created_at, updated_at)
          VALUES ('doc_upg_1', 'ws_upg', 'spc_upg', 'article', 'Legacy Doc', 'legacy-doc', 't0', 't0');
        INSERT INTO document_triage (document_id, workspace_id, archived, marked_unread, updated_at)
          VALUES ('doc_upg_1', 'ws_upg', 1, 0, 't0');
        INSERT INTO context_packs (id, workspace_id, slug, name, description, rules_json, max_tokens, created_at, updated_at)
          VALUES ('pack_upg_1', 'ws_upg', 'legacy-pack', 'Legacy Pack', '', '{"excludeSystem":true,"summaryOnlyDocIds":["doc_upg_1"]}', 12000, 't0', 't0');
        INSERT INTO attachments (id, workspace_id, document_id, mime_type, byte_size, sha256, storage_key, filename, created_at)
          VALUES ('att_upg_1', 'ws_upg', 'doc_upg_1', 'application/pdf', 512, 'sha1', 'k1', 'legacy.pdf', 't0');
      `);
      legacy.sqlite.close();

      // Upgrade in place through 0002 -> 0003 -> 0004 and read via real repositories
      const upgraded = createSqliteDatabase(dbFile);
      try {
        const repos = createSqliteRepositories(upgraded.sqlite, upgraded.db);

        const doc = await repos.document.getDocumentById(asWorkspaceId("ws_upg"), asDocumentId("doc_upg_1"));
        expect(doc?.triage).toMatchObject({
          archived: true,
          noteMarkdown: null,
        });

        // 0004 backfills summary_only_doc_ids_json/excluded_doc_ids_json to '[]' while mapper falls back to rules_json
        const pack = await repos.contextPack.getContextPackById(asWorkspaceId("ws_upg"), "pack_upg_1");
        expect(pack?.rules.summaryOnlyDocIds).toEqual([asDocumentId("doc_upg_1")]);

        const att = await repos.attachment.getAttachmentById(asWorkspaceId("ws_upg"), asAttachmentId("att_upg_1"));
        expect(att).toMatchObject({
          extractedText: null,
          extractionStatus: "none",
        });

        // Verify 0004 highlight indexes were created
        const indexes = upgraded.sqlite
          .query<{ name: string }, []>(
            "SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_document_highlights_%'",
          )
          .all()
          .map((r) => r.name);
        expect(indexes).toContain("idx_document_highlights_workspace_status_updated");
        expect(indexes).toContain("idx_document_highlights_workspace_color_updated");
      } finally {
        upgraded.sqlite.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("SqliteOutlineRepo covers mirrors, rollover, daily task inheritance, snapshot resurrection, and dual-anchor errors", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace } = ctx;
      const dailyA = (
        await repos.document.getOrCreateDailyOutline(
          workspace.id,
          DEFAULT_SPACE_IDS.daily,
          "2026-12-06",
        )
      ).document;
      const dailyB = (
        await repos.document.getOrCreateDailyOutline(
          workspace.id,
          DEFAULT_SPACE_IDS.daily,
          "2026-12-07",
        )
      ).document;

      // Converting a plain note in a daily outline into a task inherits doc.dailyDate
      const plainNode = await repos.outline.createOutlineNode(workspace.id, {
        documentId: dailyA.id,
        parentNodeId: null,
        contentMarkdown: "Promote me to task",
        checked: null,
      });
      expect(plainNode.scheduledDate ?? null).toBeNull();

      const promoted = await repos.outline.updateOutlineNode(workspace.id, dailyA.id, plainNode.id, {
        checked: false,
      });
      expect(promoted.scheduledDate).toBe("2026-12-06");

      // Mirror creation across documents + listMirrorNodesOf + listWorkspaceMirrorNodePairs + mirrorCount
      const mirrorNode = await repos.outline.createOutlineNode(workspace.id, {
        documentId: dailyB.id,
        parentNodeId: null,
        contentMarkdown: "Promote me to task",
        mirrorOfNodeId: plainNode.id,
      });
      const mirrors = await repos.outline.listMirrorNodesOf(workspace.id, plainNode.id);
      expect(mirrors.map((m) => m.node.id)).toEqual([mirrorNode.id]);

      const pairs = await repos.outline.listWorkspaceMirrorNodePairs(workspace.id);
      expect(pairs).toContainEqual({
        mirrorDocumentId: dailyB.id,
        targetDocumentId: dailyA.id,
        mirrorOfNodeId: plainNode.id,
      });

      const listedDailyA = await repos.outline.listOutlineNodes(dailyA.id);
      expect(listedDailyA.find((n) => n.id === plainNode.id)?.mirrorCount).toBe(1);

      // Soft-deleting source unbinds mirrors; upsertOutlineNodeFromSnapshot resurrects & reattaches mirror
      await repos.outline.softDeleteOutlineNode(workspace.id, dailyA.id, plainNode.id);
      expect((await repos.outline.getOutlineNodeById(dailyB.id, mirrorNode.id))?.mirrorOfNodeId).toBeNull();

      await repos.outline.upsertOutlineNodeFromSnapshot(dailyA.id, promoted, {
        contentText: promoted.contentText,
        noteMarkdown: "",
        noteText: "",
        updatedAt: "2026-12-06T10:00:00.000Z",
      });
      expect((await repos.outline.getOutlineNodeById(dailyB.id, mirrorNode.id))?.mirrorOfNodeId).toBe(
        plainNode.id,
      );

      // markNodesRolledOver records target doc ID
      await repos.outline.markNodesRolledOver([plainNode.id], dailyB.id, "2026-12-07T00:00:00.000Z");
      expect(
        (await repos.outline.getOutlineNodeById(dailyA.id, plainNode.id))?.rolledOverToDocId,
      ).toBe(dailyB.id);

      // Dual-anchor conflicts: reversed sibling anchors -> VALIDATION_ERROR; cross-parent anchor -> NOT_FOUND
      const sib1 = await repos.outline.createOutlineNode(workspace.id, {
        documentId: dailyB.id,
        parentNodeId: null,
        contentMarkdown: "Sibling 1",
      });
      const sib2 = await repos.outline.createOutlineNode(workspace.id, {
        documentId: dailyB.id,
        parentNodeId: null,
        contentMarkdown: "Sibling 2",
      });
      const childOfSib1 = await repos.outline.createOutlineNode(workspace.id, {
        documentId: dailyB.id,
        parentNodeId: sib1.id,
        contentMarkdown: "Child of Sib 1",
      });

      await expectInkadeError(
        repos.outline.createOutlineNode(workspace.id, {
          documentId: dailyB.id,
          parentNodeId: null,
          afterNodeId: sib2.id,
          beforeNodeId: sib1.id,
          contentMarkdown: "Reversed anchors",
        }),
        "VALIDATION_ERROR",
      );

      await expectInkadeError(
        repos.outline.createOutlineNode(workspace.id, {
          documentId: dailyB.id,
          parentNodeId: null,
          afterNodeId: sib1.id,
          beforeNodeId: childOfSib1.id,
          contentMarkdown: "Cross-parent anchor",
        }),
        "NOT_FOUND",
      );

      await expectInkadeError(
        repos.outline.moveOutlineNode(workspace.id, dailyB.id, sib1.id, {
          parentNodeId: asOutlineNodeId(childOfSib1.id),
        }),
        "INVALID_PARENT_CYCLE",
      );
    });
  });

  test("SqliteWorkspaceRepo enforces exclusive isDefaultDaily reset, SavedView displayMode derivation, and hasRegisteredUsers", async () => {
    await withTestDb(async (ctx) => {
      const { repos, workspace, sqlite } = ctx;

      expect(await repos.workspace.hasRegisteredUsers()).toBe(false);
      sqlite.exec(
        `INSERT INTO users (id, name, email, email_verified, created_at, updated_at)
         VALUES ('usr_reg_1', 'Ada', 'ada@example.com', 1, '2026-12-06T00:00:00.000Z', '2026-12-06T00:00:00.000Z')`,
      );
      expect(await repos.workspace.hasRegisteredUsers()).toBe(true);

      // Exclusive isDefaultDaily on create & update
      const tpl1 = await repos.workspace.createDocumentTemplate(workspace.id, {
        name: "Daily Template A",
        kind: "outline",
        contentMarkdown: "- Top 3 priorities",
        isDefaultDaily: true,
      });
      expect((await repos.workspace.getDefaultDailyTemplate(workspace.id))?.id).toBe(tpl1.id);

      const tpl2 = await repos.workspace.createDocumentTemplate(workspace.id, {
        name: "Daily Template B",
        kind: "outline",
        contentMarkdown: "- Deep work block",
        isDefaultDaily: true,
      });
      expect((await repos.workspace.getDefaultDailyTemplate(workspace.id))?.id).toBe(tpl2.id);
      expect((await repos.workspace.getDocumentTemplateById(workspace.id, tpl1.id))?.isDefaultDaily).toBe(
        false,
      );

      // Promoting tpl1 back via update resets tpl2
      await repos.workspace.updateDocumentTemplate(workspace.id, tpl1.id, {
        isDefaultDaily: true,
      });
      expect((await repos.workspace.getDefaultDailyTemplate(workspace.id))?.id).toBe(tpl1.id);
      expect((await repos.workspace.getDocumentTemplateById(workspace.id, tpl2.id))?.isDefaultDaily).toBe(
        false,
      );

      // SavedView derives displayMode from filter.viewMode when displayMode omitted
      const boardView = await repos.workspace.createSavedView(workspace.id, {
        name: "Reading Board",
        filter: { viewMode: "board", spaceId: DEFAULT_SPACE_IDS.research },
      });
      expect(boardView.displayMode).toBe("board");

      const tableView = await repos.workspace.createSavedView(workspace.id, {
        name: "Reading Table",
        filter: { viewMode: "table" },
      });
      expect(tableView.displayMode).toBe("table");

      const defaultGridView = await repos.workspace.createSavedView(workspace.id, {
        name: "Default Grid",
        filter: {},
      });
      expect(defaultGridView.displayMode).toBe("grid");
    });
  });
});
