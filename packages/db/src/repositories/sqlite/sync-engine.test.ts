import { describe, expect, test } from "bun:test";
import { asSpaceId, ID_PREFIXES, createClientDeterministicId } from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { seedDefaultWorkspace } from "../../seed.ts";
import { createSqliteRepositories } from "./index.ts";

function setupDb() {
  const bundle = createSqliteDatabase(":memory:");
  const repos = createSqliteRepositories(bundle.sqlite, bundle.db);
  return { bundle, repos };
}

describe("0005_sync_engine migration, atomic repo sync tracking, and SyncRepo", () => {
  test("creates all 5 sync tables and document_highlights.anchor_status and records atomic changelog + overwrite compression", async () => {
    const { bundle, repos } = setupDb();
    try {
      const seeded = await seedDefaultWorkspace(repos);
      const wsId = seeded.workspace.id;
      const space = await repos.space.createSpace(wsId, { name: "Sync Lab" });

      const doc = await repos.document.createDocument(wsId, {
        spaceId: space.id,
        kind: "article",
        title: "Initial",
        contentMarkdown: "Hello world",
        tags: ["alpha"],
      });

      // Update same document 10 times — sync_changelog must overwrite-compress to 1 row!
      for (let i = 1; i <= 10; i += 1) {
        await repos.document.updateDocument(wsId, doc.id, {
          contentMarkdown: `Version ${i}`,
        });
      }

      const changelogRows = bundle.sqlite
        .query<{ cnt: number; max_seq: number }, [string, string]>(
          "SELECT COUNT(*) AS cnt, MAX(sync_seq) AS max_seq FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'document' AND entity_id = ?",
        )
        .get(wsId, doc.id);
      expect(changelogRows?.cnt).toBe(1);
      expect((changelogRows?.max_seq ?? 0) > 10).toBe(true);

      // Highlight anchorStatus defaults to "anchored" and updates cleanly
      const hl = await repos.revisionLink.createDocumentHighlight(wsId, doc.id, {
        quote: "Version 10",
        prefixContext: "",
        suffixContext: "",
        color: "amber",
        noteMarkdown: "note",
      });
      expect(hl.anchorStatus).toBe("anchored");
      const orphanedHl = await repos.revisionLink.updateDocumentHighlight(wsId, hl.id, {
        anchorStatus: "orphaned",
      });
      expect(orphanedHl.anchorStatus).toBe("orphaned");

      // Comment create + delete tracked
      const cmt = await repos.revisionLink.createHighlightComment(wsId, {
        highlightId: hl.id,
        documentId: doc.id,
        authorType: "human",
        authorName: "Owner",
        bodyMarkdown: "Looks good",
      });
      await repos.revisionLink.deleteHighlightComment(wsId, cmt.id);
      const delRow = bundle.sqlite
        .query<{ op: string }, [string, string]>(
          "SELECT op FROM sync_changelog WHERE workspace_id = ? AND entity_type = 'highlight_comment' AND entity_id = ?",
        )
        .get(wsId, cmt.id);
      expect(delRow?.op).toBe("del");

      // Attachment bindDocumentId + document asset strips extractedPages on sync hydrate
      const attId = createClientDeterministicId(ID_PREFIXES.attachment);
      const att = await repos.attachment.createAttachment(wsId, {
        id: attId,
        documentId: null,
        mimeType: "application/pdf",
        byteSize: 1024,
        sha256: "a".repeat(64),
        storageKey: "attachments/test.pdf",
        filename: "test.pdf",
      });
      const bound = await repos.attachment.bindDocumentId(wsId, att.id, doc.id);
      expect(bound?.documentId).toBe(doc.id);

      const asset = await repos.attachment.createDocumentAsset(wsId, {
        attachmentId: att.id,
        companionDocumentId: doc.id,
        assetKind: "pdf",
        pageCount: 2,
        extractedPages: [{ page: 1, text: "Huge extracted text that must not sync" }],
      });

      const hydratedAssets = await repos.sync.hydrateEntitiesForSync(
        wsId,
        { allowedSpaceIds: "*", principalKey: "user:owner" },
        [{ entityType: "document_asset", entityId: asset.id, syncSeq: 999 }],
      );
      expect(hydratedAssets.length).toBe(1);
      expect(
        (hydratedAssets[0]?.data as { extractedPages?: unknown }).extractedPages,
      ).toBeUndefined();
    } finally {
      bundle.sqlite.close();
    }
  });

  test("hard-delete and trash clear child sync_entity_checksums and restore re-indexes children", async () => {
    const { bundle, repos } = setupDb();
    try {
      const seeded = await seedDefaultWorkspace(repos);
      const wsId = seeded.workspace.id;
      const space = await repos.space.createSpace(wsId, { name: "Outline Space" });

      const doc = await repos.document.createDocument(wsId, {
        spaceId: space.id,
        kind: "outline",
        title: "Daily",
      });
      const node = await repos.outline.createOutlineNode(wsId, {
        documentId: doc.id,
        parentNodeId: null,
        contentMarkdown: "Task item",
        checked: false,
      });
      await repos.revisionLink.createDocumentHighlight(wsId, doc.id, {
        quote: "Task",
        prefixContext: "",
        suffixContext: "",
        color: "amber",
        noteMarkdown: "",
      });

      const countChecksumsForDoc = () =>
        bundle.sqlite
          .query<{ cnt: number }, [string, string]>(
            "SELECT COUNT(*) AS cnt FROM sync_entity_checksums WHERE workspace_id = ? AND document_id = ?",
          )
          .get(wsId, doc.id)?.cnt ?? 0;

      expect(countChecksumsForDoc()).toBe(3); // document + outline_node + highlight

      // Trash must mark document del and purge all child checksum rows
      await repos.document.trashDocument(wsId, doc.id);
      expect(countChecksumsForDoc()).toBe(0);

      // Restore must re-index document and all active children
      await repos.document.restoreDocument(wsId, doc.id);
      expect(countChecksumsForDoc()).toBe(3);

      // Hard delete must purge all child checksum rows despite ON DELETE CASCADE
      await repos.document.hardDeleteDocument(wsId, doc.id);
      expect(countChecksumsForDoc()).toBe(0);
      expect(node.id.startsWith("nod_")).toBe(true);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("enforces strict Scope Pushdown and user_preferences principal isolation in checksum buckets & hydrate", async () => {
    const { bundle, repos } = setupDb();
    try {
      const seeded = await seedDefaultWorkspace(repos);
      const wsId = seeded.workspace.id;
      const spAllowed = await repos.space.createSpace(wsId, { name: "Allowed" });
      const spDenied = await repos.space.createSpace(wsId, { name: "Denied" });

      const docAllowed = await repos.document.createDocument(wsId, {
        spaceId: spAllowed.id,
        kind: "article",
        title: "Visible",
        tags: ["public"],
      });
      const docDeniedSpace = await repos.document.createDocument(wsId, {
        spaceId: spDenied.id,
        kind: "article",
        title: "Hidden Space",
        tags: ["public"],
      });
      const docDeniedTag = await repos.document.createDocument(wsId, {
        spaceId: spAllowed.id,
        kind: "article",
        title: "Hidden Tag",
        tags: ["secret"],
      });

      await repos.preferences.upsertUserPreferences(wsId, "user:alice", {
        appearance: { accentPreset: "sage" },
      });
      await repos.preferences.upsertUserPreferences(wsId, "user:bob", {
        appearance: { accentPreset: "terracotta" },
      });

      const restrictedScope = {
        allowedSpaceIds: [asSpaceId(spAllowed.id)],
        allowedKinds: ["article" as const],
        tagAllowlist: ["public"],
        principalKey: "user:alice",
      };

      const roots = await repos.sync.listVisibleRootIds(wsId, restrictedScope);
      expect(roots.spaceIds).toEqual([spAllowed.id]);
      expect(roots.documentIds).toEqual([docAllowed.id]);
      expect(roots.documentIds).not.toContain(docDeniedSpace.id);
      expect(roots.documentIds).not.toContain(docDeniedTag.id);

      const prefBuckets = await repos.sync.computeScopedChecksumBuckets(wsId, restrictedScope, [
        "user_preferences",
      ]);
      const totalPrefs = prefBuckets.reduce((sum, b) => sum + b.count, 0);
      expect(totalPrefs).toBe(1);

      const hydratedPrefs = await repos.sync.hydrateEntitiesForSync(wsId, restrictedScope, [
        { entityType: "user_preferences", entityId: "user:alice", syncSeq: 1 },
        { entityType: "user_preferences", entityId: "user:bob", syncSeq: 2 },
      ]);
      expect(hydratedPrefs.map((h) => h.entityId)).toEqual(["user:alice"]);

      // Client ID alias + applied mutations round-trip
      await repos.sync.upsertClientAlias(wsId, {
        clientId: "cli_1",
        entityType: "document",
        clientEntityId: "doc_offline_temp_1234567890",
        canonicalEntityId: docAllowed.id,
      });
      expect(
        await repos.sync.resolveClientAlias(
          wsId,
          "cli_1",
          "document",
          "doc_offline_temp_1234567890",
        ),
      ).toBe(docAllowed.id);

      await repos.sync.saveAppliedMutation(wsId, {
        clientId: "cli_1",
        mutationId: "mut_1",
        clientSeq: 1,
        status: "applied",
        resultJson: JSON.stringify({ ok: true }),
      });
      const cached = await repos.sync.getAppliedMutation(wsId, "cli_1", "mut_1");
      expect(cached?.status).toBe("applied");
    } finally {
      bundle.sqlite.close();
    }
  });
});
