import { describe, expect, test } from "bun:test";
import type { Database } from "bun:sqlite";
import {
  asAttachmentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type AttachmentId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { spaces, workspaces } from "../../schema/sqlite.ts";
import { reconcileInlineBlobRefsSync } from "./helpers/inline-blob-refs.ts";
import { seedBuiltInObjectTypesSync } from "./helpers/object-types-seed.ts";
import {
  syncObjectRootTitleTrustSync,
  syncObjectRootTrashStateSync,
  upsertObjectRootSync,
} from "./helpers/objects-root.ts";
import { hydrateAttachmentEntities } from "./sync-hydrate-documents.ts";
import { reconcileSyncChecksumsSync } from "./sync-hydrate-core.ts";

const WS = asWorkspaceId("ws_v32_blobs");
const SPACE = asSpaceId("spc_v32_blobs");
const PAST = "2020-01-01T00:00:00.000Z";
const NOW = "2026-06-01T00:00:00.000Z";
const FUTURE = "2099-01-01T00:00:00.000Z";

interface Ctx {
  readonly sqlite: Database;
  readonly kernel: ReturnType<typeof createInkadeDbKernel>;
  close(): void;
}

function setup(): Ctx {
  const bundle = createSqliteDatabase(":memory:");
  const ts = NOW;
  bundle.db
    .insert(workspaces)
    .values({ id: WS, slug: "v32-blobs", name: "V32 Blobs", ownerUserId: asUserId("usr_owner"), createdAt: ts, updatedAt: ts })
    .run();
  seedBuiltInObjectTypesSync(bundle.db, WS, ts);
  bundle.db
    .insert(spaces)
    .values({ id: SPACE, workspaceId: WS, slug: "v32", name: "V32", createdAt: ts, updatedAt: ts })
    .run();
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  return { sqlite: bundle.sqlite, kernel, close: () => bundle.sqlite.close() };
}

async function upload(
  ctx: Ctx,
  id: string,
  overrides: { readonly storageKey?: string; readonly lease?: string | null; readonly actor?: string | null; readonly byteSize?: number } = {},
): Promise<AttachmentId> {
  const attachmentId = asAttachmentId(id);
  await ctx.kernel.blob.createAttachment(WS, {
    id: attachmentId,
    mimeType: "image/png",
    byteSize: overrides.byteSize ?? 1024,
    sha256: `sha_${id}`,
    storageKey: overrides.storageKey ?? `blobs/${id}.png`,
    filename: `${id}.png`,
    uploadedByActorKey: overrides.actor ?? null,
    draftLeaseExpiresAt: overrides.lease === undefined ? PAST : overrides.lease,
  });
  return attachmentId;
}

function countRows(sqlite: Database, table: string, id: string): number {
  return Number(
    sqlite.query<{ c: number }, [string]>(`SELECT COUNT(*) AS c FROM ${table} WHERE id = ?`).get(id)?.c ?? 0,
  );
}

describe("V3.2 BlobStore — tombstones, single-SQL GC, bindings and sync safety", () => {
  test("lease expiry, zero prose scans, trash protection across sweeps, and hard-delete reclamation", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE, kind: "article", title: "Blob host", contentMarkdown: "body",
      });
      const blobId = await upload(ctx, "att_lease");
      await ctx.kernel.blob.bindObjectBlob(WS, {
        objectType: "document", objectId: doc.id, blobId, role: "inline", source: "inline_ref",
      });

      let proseQueries = 0;
      const originalQuery = ctx.sqlite.query.bind(ctx.sqlite);
      ctx.sqlite.query = ((sql: string) => {
        if (/\b(documents|outline_nodes|tasks|entity_comments)\b/i.test(sql) && /^\s*select/i.test(sql)) {
          proseQueries += 1;
        }
        return originalQuery(sql);
      });

      proseQueries = 0;
      const before = await ctx.kernel.blob.findOrphanCandidates(WS, NOW);
      expect(before.map((row) => row.id)).not.toContain(blobId);
      expect(proseQueries).toBe(0);

      // Trash keeps deleted_at NULL: multiple GC rounds must preserve bytes and bindings.
      await ctx.kernel.proseTree.trashDocument(WS, doc.id);
      for (let i = 0; i < 3; i += 1) {
        const reclaimed = await ctx.kernel.blob.reclaimOrphanCandidates(WS, NOW, [blobId]);
        expect(reclaimed).toEqual({ reclaimed: [], releasableStorageKeys: [], freedBytes: 0 });
      }
      expect(await ctx.kernel.blob.getAttachmentById(WS, blobId)).not.toBeNull();
      await ctx.kernel.proseTree.restoreDocument(WS, doc.id);
      expect(String((await ctx.kernel.blob.listObjectBlobsByBlob(WS, blobId))[0]?.objectId)).toBe(doc.id);

      await ctx.kernel.proseTree.hardDeleteDocument(WS, doc.id);
      proseQueries = 0;
      const reclaimed = await ctx.kernel.blob.reclaimOrphanCandidates(WS, NOW, [blobId]);
      expect(reclaimed.reclaimed.map((row) => row.id)).toContain(blobId);
      expect(reclaimed.freedBytes).toBe(1024);
      expect((await ctx.kernel.blob.getAttachmentById(WS, blobId, { includeDeleted: true }))?.deletedAt).toBe(NOW);
      expect(proseQueries).toBe(0);
    } finally {
      ctx.close();
    }
  });

  test("shared storage key is released once and freedBytes is deduplicated", async () => {
    const ctx = setup();
    try {
      const first = await upload(ctx, "att_share_a", { storageKey: "blobs/shared.png" });
      const second = await upload(ctx, "att_share_b", { storageKey: "blobs/shared.png" });
      const partial = await ctx.kernel.blob.reclaimOrphanCandidates(WS, NOW, [first]);
      expect(Array.isArray(partial)).toBe(false);
      expect(partial.reclaimed.map((row) => row.id)).toEqual([first]);
      expect(partial.releasableStorageKeys).toEqual([]);
      expect(partial.freedBytes).toBe(0);
      const full = await ctx.kernel.blob.reclaimOrphanCandidates(WS, NOW, [first, second]);
      expect(full.reclaimed.map((row) => row.id)).toEqual([second]);
      expect(full.releasableStorageKeys).toEqual(["blobs/shared.png"]);
      expect(full.freedBytes).toBe(1024);
    } finally {
      ctx.close();
    }
  });

  test("deleteAttachment is tombstone-only and atomically clears objects.cover_blob_id", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE, kind: "article", title: "Cover host", contentMarkdown: "body",
      });
      const blobId = await upload(ctx, "att_cover", { lease: null });
      syncObjectRootTitleTrustSync(ctx.kernel.db, WS, "document", doc.id, { coverBlobId: blobId });
      expect(
        ctx.sqlite.query<{ cover_blob_id: string }, [string]>(
          "SELECT cover_blob_id FROM objects WHERE id = ?",
        ).get(doc.id)?.cover_blob_id,
      ).toBe(blobId);

      const result = await ctx.kernel.blob.deleteAttachment(WS, blobId);
      expect(result.releasableStorageKey).toBe("blobs/att_cover.png");
      expect(countRows(ctx.sqlite, "blobs", blobId)).toBe(1);
      expect(
        ctx.sqlite.query<{ deleted_at: string | null }, [string]>(
          "SELECT deleted_at FROM blobs WHERE id = ?",
        ).get(blobId)?.deleted_at,
      ).toBeTruthy();
      expect(
        ctx.sqlite.query<{ cover_blob_id: string | null }, [string]>(
          "SELECT cover_blob_id FROM objects WHERE id = ?",
        ).get(doc.id)?.cover_blob_id,
      ).toBeNull();
    } finally {
      ctx.close();
    }
  });

  test("pending_blob_unlinks retries idempotently and never unlinks a re-uploaded generation", async () => {
    const ctx = setup();
    try {
      const blobId = await upload(ctx, "att_reupload", { storageKey: "blobs/re.png" });
      await ctx.kernel.blob.recordPendingBlobUnlink(WS, "blobs/re.png", ".quarantine/re.png", NOW, "EIO");
      await ctx.kernel.blob.incrementPendingBlobUnlinkAttempt(WS, "blobs/re.png", FUTURE, "EIO");
      expect((await ctx.kernel.blob.listPendingBlobUnlinks(WS))[0]?.attempts).toBe(2);

      // A fresh live row with the same physical key must survive any later sweep.
      await upload(ctx, "att_reupload_new", { storageKey: "blobs/re.png" });
      const reclaimed = await ctx.kernel.blob.reclaimOrphanCandidates(WS, NOW, [blobId]);
      expect(reclaimed.reclaimed.map((row) => row.id)).toContain(blobId);
      expect(reclaimed.releasableStorageKeys).toEqual([]);
      await ctx.kernel.blob.deletePendingBlobUnlink(WS, "blobs/re.png");
      expect(await ctx.kernel.blob.listPendingBlobUnlinks(WS)).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  test("inline_ref reconciliation protects explicit bindings, isolates siblings and foreign leases", async () => {
    const ctx = setup();
    try {
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE, kind: "article", title: "Inline host", contentMarkdown: "body",
      });
      const mine = await upload(ctx, "att_mine", { actor: "actor_a" });
      const theirs = await upload(ctx, "att_theirs", { actor: "actor_b" });
      const stale = await upload(ctx, "att_stale", { actor: "actor_a" });
      await ctx.kernel.blob.bindObjectBlob(WS, {
        objectType: "document", objectId: doc.id, blobId: stale,
        role: "inline", source: "inline_ref", sourceRefId: "cmt_1",
      });
      await ctx.kernel.blob.bindObjectBlob(WS, {
        objectType: "document", objectId: doc.id, blobId: mine,
        role: "cover", source: "explicit",
      });

      const ctxRepo = { sqlite: ctx.sqlite, db: ctx.kernel.db, tx: ctx.kernel.tx };
      const result = reconcileInlineBlobRefsSync(ctxRepo, {
        workspaceId: WS, objectType: "document", objectId: doc.id,
        authorizedBlobIds: [mine, theirs], callerActorKey: "actor_a",
        sourceRefId: "cmt_1", spaceId: SPACE,
      });
      expect(result.added).toBe(2);
      expect(result.retired).toBe(1);
      expect(result.leasesCleared).toBe(1);

      const leaseOf = (id: string) =>
        ctx.sqlite.query<{ lease: string | null }, [string]>(
          "SELECT draft_lease_expires_at AS lease FROM blobs WHERE id = ?",
        ).get(id)?.lease;
      expect(leaseOf(mine)).toBeNull();
      expect(leaseOf(theirs)).toBe(PAST);

      const bindings = await ctx.kernel.blob.listObjectBlobs(WS, "document", doc.id);
      expect(bindings.find((row) => row.blobId === mine && row.source === "explicit")?.role).toBe("cover");
      expect(bindings.find((row) => row.blobId === stale)?.deletedAt).not.toBeNull();
      expect((await ctx.kernel.blob.listObjectBlobs(WS, "document", "doc_parent", { sourceRefId: "cmt_2" }))).toEqual([]);
    } finally {
      ctx.close();
    }
  });

  test("Sync V2 backfill and hydration never resurrect tombstoned blobs", async () => {
    const ctx = setup();
    try {
      const blobId = await upload(ctx, "att_tombstone", { lease: null });
      const scope = {
        principalKey: "usr_owner", allowedSpaceIds: "*" as const,
      };
      expect(hydrateAttachmentEntities({ ctx: { sqlite: ctx.sqlite, db: ctx.kernel.db, tx: ctx.kernel.tx }, workspaceId: WS, scope }, new Map([[blobId, 1]]))).toHaveLength(1);

      await ctx.kernel.blob.deleteAttachment(WS, blobId);
      expect(hydrateAttachmentEntities({ ctx: { sqlite: ctx.sqlite, db: ctx.kernel.db, tx: ctx.kernel.tx }, workspaceId: WS, scope }, new Map([[blobId, 1]]))).toEqual([]);

      const reconciliation = reconcileSyncChecksumsSync(ctx.sqlite, WS);
      expect(reconciliation.added).toBeGreaterThanOrEqual(0);
      expect(
        ctx.sqlite.query<{ c: number }, [string]>(
          "SELECT COUNT(*) AS c FROM sync_entity_checksums WHERE workspace_id = ? AND entity_type = 'attachment_meta'",
        ).get(WS)?.c ?? 0,
      ).toBe(0);
    } finally {
      ctx.close();
    }
  });
});

describe("V3.2 inline refs, seeds, and object-root headers", () => {
  test("reconcile updates role and space without duplicating the inline binding", async () => {
    const ctx = setup();
    try {
      const secondSpace = asSpaceId("spc_v32_blobs_second");
      ctx.sqlite
        .query("INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(secondSpace, WS, "v32-second", "V32 Second", NOW, NOW);
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE, kind: "article", title: "Role host", contentMarkdown: "body",
      });
      const blobId = await upload(ctx, "att_role", { actor: "actor_role" });
      const ctxRepo = { sqlite: ctx.sqlite, db: ctx.kernel.db, tx: ctx.kernel.tx };
      const base = {
        workspaceId: WS,
        objectType: "document" as const,
        objectId: doc.id,
        authorizedBlobIds: [blobId],
        sourceRefId: "cmt_role",
      };

      expect(reconcileInlineBlobRefsSync(ctxRepo, { ...base, role: "inline", spaceId: SPACE }).added).toBe(1);
      expect(reconcileInlineBlobRefsSync(ctxRepo, { ...base, role: "primary" }).updated).toBe(1);
      expect(reconcileInlineBlobRefsSync(ctxRepo, { ...base, role: "primary", spaceId: secondSpace }).updated).toBe(1);

      const rows = await ctx.kernel.blob.listObjectBlobs(WS, "document", doc.id, { sourceRefId: "cmt_role" });
      expect(rows).toHaveLength(1);
      expect(rows[0]?.role).toBe("primary");
      expect(rows[0]?.spaceId).toBe(secondSpace);
    } finally {
      ctx.close();
    }
  });

  test("built-in seed is idempotent and root headers preserve unspecified fields", async () => {
    const ctx = setup();
    try {
      expect(seedBuiltInObjectTypesSync(ctx.kernel.db, WS, NOW)).toBe(0);
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE, kind: "article", title: "Header host", contentMarkdown: "body",
      });
      upsertObjectRootSync(ctx.kernel.db, {
        workspaceId: WS,
        entityType: "document",
        entityId: doc.id,
        spaceId: SPACE,
        title: "Original title",
        summary: "Original summary",
        icon: "star",
        trustTier: "external_ingest",
      });
      upsertObjectRootSync(ctx.kernel.db, {
        workspaceId: WS,
        entityType: "document",
        entityId: doc.id,
        spaceId: SPACE,
        title: "Renamed title",
      });
      const header = ctx.sqlite
        .query<{ title: string; summary: string; icon: string; trust_tier: string }, [string]>(
          "SELECT title, summary, icon, trust_tier FROM objects WHERE id = ?",
        )
        .get(doc.id);
      expect(header?.title).toBe("Renamed title");
      expect(header?.summary).toBe("Original summary");
      expect(header?.icon).toBe("star");
      expect(header?.trust_tier).toBe("external_ingest");

      const versionOf = (): number =>
        ctx.sqlite
          .query<{ version: number }, [string]>("SELECT version FROM objects WHERE id = ?")
          .get(doc.id)?.version ?? -1;
      const deletedAtOf = (): string | null =>
        ctx.sqlite
          .query<{ deleted_at: string | null }, [string]>("SELECT deleted_at FROM objects WHERE id = ?")
          .get(doc.id)?.deleted_at ?? null;
      const setVersion = (version: number): void => {
        ctx.sqlite.query("UPDATE objects SET version = ? WHERE id = ?").run(version, doc.id);
      };
      setVersion(5);
      syncObjectRootTrashStateSync(ctx.kernel.db, WS, "document", doc.id, NOW, NOW);
      expect(versionOf()).toBe(1);
      expect(deletedAtOf()).toBe(NOW);
      setVersion(5);
      syncObjectRootTrashStateSync(ctx.kernel.db, WS, "document", doc.id, null);
      expect(versionOf()).toBe(5);
      expect(deletedAtOf()).toBe(NOW);
      setVersion(5);
      syncObjectRootTrashStateSync(ctx.kernel.db, WS, "document", doc.id, null, null);
      expect(versionOf()).toBe(5);
      expect(deletedAtOf()).toBeNull();
    } finally {
      ctx.close();
    }
  });
});

describe("V3.2 attachment-ops and entity-attachment-ops edge contracts", () => {
  test("derivatives, missing-blob extraction, asset/artifact partial patches, and sync visibility", async () => {
    const ctx = setup();
    try {
      expect(await ctx.kernel.blob.listAttachments(WS)).toEqual([]);
      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE, kind: "article", title: "Asset & Artifact Host", contentMarkdown: "body",
      });
      const blobId = await upload(ctx, "att_extract", { lease: null });

      expect(
        await ctx.kernel.blob.updateAttachmentExtraction(WS, asAttachmentId("att_missing"), "x", "ready"),
      ).toBeNull();
      const extracted = await ctx.kernel.blob.updateAttachmentExtraction(WS, blobId, "Extracted hello", "ready");
      expect(extracted?.extractedText).toBe("Extracted hello");
      expect(extracted?.extractionStatus).toBe("ready");

      const listed = await ctx.kernel.blob.listAttachments(WS);
      expect(listed).toHaveLength(1);
      expect(listed[0]?.extractedText).toBe("Extracted hello");

      expect(await ctx.kernel.blob.listDocumentAssets(WS)).toEqual([]);
      const asset = await ctx.kernel.blob.createDocumentAsset(WS, {
        attachmentId: blobId,
        companionDocumentId: doc.id,
        assetKind: "pdf",
        pageCount: 1,
        extractedPages: [{ page: 1, text: "p1" }],
      });
      expect((await ctx.kernel.blob.listDocumentAssets(WS)).map((a) => a.id)).toEqual([asset.id]);
      const syncMeta = (entityType: string, entityId: string, op: string) =>
        ctx.sqlite
          .query<{ visibility: string | null; entity_subtype: string | null }, [string, string, string]>(
            "SELECT visibility, entity_subtype FROM sync_changelog WHERE entity_type = ? AND entity_id = ? AND op = ? ORDER BY sync_seq DESC LIMIT 1",
          )
          .get(entityType, entityId, op);
      const syncVisibility = (entityType: string, entityId: string, op: string): string | null | undefined =>
        syncMeta(entityType, entityId, op)?.visibility;
      const syncSubtype = (entityType: string, entityId: string, op: string): string | null | undefined =>
        syncMeta(entityType, entityId, op)?.entity_subtype;

      expect(syncVisibility("document_asset", asset.id, "put")).toBe("user");
      expect(syncSubtype("document_asset", asset.id, "put")).toBe("article");
      const assetV2 = await ctx.kernel.blob.updateDocumentAsset(WS, asset.id, {
        extractedPages: [{ page: 1, text: "p1-v2" }, { page: 2, text: "p2" }],
      });
      expect(assetV2.extractedPages).toEqual([{ page: 1, text: "p1-v2" }, { page: 2, text: "p2" }]);
      const assetPageOnly = await ctx.kernel.blob.updateDocumentAsset(WS, asset.id, { pageCount: 2 });
      expect(assetPageOnly.pageCount).toBe(2);
      expect(assetPageOnly.extractedPages).toEqual([{ page: 1, text: "p1-v2" }, { page: 2, text: "p2" }]);
      await ctx.kernel.blob.deleteDocumentAsset(WS, asset.id);
      expect(syncVisibility("document_asset", asset.id, "del")).toBeNull();
      expect(syncSubtype("document_asset", asset.id, "del")).toBeNull();

      const art = await ctx.kernel.blob.createDocumentArtifact(WS, {
        documentId: doc.id,
        title: "Art 1",
        htmlSource: "<p>v1</p>",
        capabilities: {},
        sources: [],
        fallbackMarkdown: "v1",
        heightPx: 120,
        sha256: "sha_v1",
      });
      expect(syncVisibility("document_artifact", art.id, "put")).toBe("user");
      expect(syncSubtype("document_artifact", art.id, "put")).toBe("article");
      const artHtml = await ctx.kernel.blob.updateDocumentArtifact(WS, art.id, { htmlSource: "<p>v2</p>" });
      expect(artHtml.htmlSource).toBe("<p>v2</p>");
      const artTitleOnly = await ctx.kernel.blob.updateDocumentArtifact(WS, art.id, { title: "Art 2" });
      expect(artTitleOnly.title).toBe("Art 2");
      expect(artTitleOnly.htmlSource).toBe("<p>v2</p>");
      await ctx.kernel.blob.softDeleteDocumentArtifact(WS, art.id);
      expect(syncVisibility("document_artifact", art.id, "del")).toBeNull();
      expect(syncSubtype("document_artifact", art.id, "del")).toBeNull();
    } finally {
      ctx.close();
    }
  });

  test("entity bindings sync filter, comment inline sourceRefId, space update, includeDeleted, excludeSourceRefIds, tombstone cover, and lease actor", async () => {
    const ctx = setup();
    try {
      const secondSpace = asSpaceId("spc_v32_blobs_2");
      ctx.sqlite
        .query("INSERT INTO spaces (id, workspace_id, slug, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)")
        .run(secondSpace, WS, "v32-2", "V32 2", NOW, NOW);

      const doc = await ctx.kernel.proseTree.createDocument(WS, {
        spaceId: SPACE, kind: "article", title: "Binding Host", contentMarkdown: "body",
      });
      const comment = await ctx.kernel.object.createComment(WS, {
        spaceId: SPACE,
        targetType: "document",
        targetId: doc.id,
        bodyMarkdown: "Comment with image",
        authorType: "human",
        authorName: "Owner",
      });
      ctx.sqlite
        .query("INSERT INTO objects (workspace_id, type_id, id, created_at, updated_at) VALUES (?, 'entity_property_index', 'epi_host_1', ?, ?)")
        .run(WS, NOW, NOW);

      const blobA = await upload(ctx, "att_bind_a", { lease: null });
      const blobComment = await upload(ctx, "att_bind_comment", { lease: null });
      const blobExplicit = await upload(ctx, "att_bind_explicit", { lease: null });
      const blobLease = await upload(ctx, "att_bind_lease", { lease: FUTURE, actor: "actor_x" });

      await ctx.kernel.blob.bindObjectBlob(WS, {
        objectType: "document",
        objectId: doc.id,
        blobId: blobA,
        spaceId: SPACE,
        source: "inline_ref",
        sourceRefId: "sec_1",
      });
      await ctx.kernel.blob.bindObjectBlob(WS, {
        objectType: "entity_property_index",
        objectId: "epi_host_1",
        blobId: blobA,
      });
      expect(
        ctx.sqlite
          .query<{ c: number }, [string]>(
            "SELECT COUNT(*) AS c FROM sync_changelog WHERE entity_type = 'object_blob' AND scope_root_type = 'document' AND scope_root_id = ?",
          )
          .get(doc.id)?.c ?? 0,
      ).toBe(1);
      expect(
        ctx.sqlite
          .query<{ c: number }, []>(
            "SELECT COUNT(*) AS c FROM sync_changelog WHERE entity_type = 'object_blob' AND scope_root_id = 'epi_host_1'",
          )
          .get()?.c ?? 0,
      ).toBe(0);

      const commentBinding = await ctx.kernel.blob.bindObjectBlob(WS, {
        objectType: "entity_comment",
        objectId: comment.id,
        blobId: blobComment,
        source: "inline_ref",
      });
      expect(commentBinding.objectType).toBe("document");
      expect(String(commentBinding.objectId)).toBe(doc.id);
      expect(commentBinding.sourceRefId).toBe(comment.id);

      const filteredEmptyExcl = await ctx.kernel.blob.listObjectBlobs(WS, "document", doc.id, {
        excludeSourceRefIds: [],
      });
      expect(filteredEmptyExcl.map((row) => row.sourceRefId)).toContain("sec_1");

      const boundFirst = await ctx.kernel.blob.bindEntityAttachment(WS, {
        spaceId: SPACE,
        entityType: "document",
        entityId: doc.id,
        attachmentId: blobExplicit,
        role: "attachment",
      });
      const boundMoved = await ctx.kernel.blob.bindEntityAttachment(WS, {
        spaceId: secondSpace,
        entityType: "document",
        entityId: doc.id,
        attachmentId: blobExplicit,
        role: "attachment",
      });
      expect(boundMoved.id).toBe(boundFirst.id);
      expect(boundMoved.spaceId).toBe(secondSpace);

      await ctx.kernel.blob.unbindEntityAttachment(WS, blobExplicit, { entityType: "document", entityId: doc.id });
      expect(await ctx.kernel.blob.listBindingsForAttachment(WS, blobExplicit)).toEqual([]);
      const allBindings = await ctx.kernel.blob.listBindingsForAttachment(WS, blobExplicit, { includeDeleted: true });
      expect(allBindings).toHaveLength(1);
      expect(allBindings[0]?.deletedAt).not.toBeNull();

      syncObjectRootTitleTrustSync(ctx.kernel.db, WS, "document", doc.id, { coverBlobId: blobA });
      expect(ctx.kernel.blob.clearTombstonedCoverBlob(WS, blobA)).toBe(false);
      await ctx.kernel.blob.deleteAttachment(WS, blobA);
      ctx.sqlite.query("UPDATE objects SET cover_blob_id = ? WHERE id = ?").run(blobA, doc.id);
      expect(ctx.kernel.blob.clearTombstonedCoverBlob(WS, blobA)).toBe(true);
      expect(
        ctx.sqlite.query<{ cover_blob_id: string | null }, [string]>("SELECT cover_blob_id FROM objects WHERE id = ?").get(doc.id)?.cover_blob_id,
      ).toBeNull();

      ctx.kernel.blob.reconcileInlineBlobRefs({
        workspaceId: WS,
        objectType: "document",
        objectId: doc.id,
        authorizedBlobIds: [blobLease],
        sourceRefId: "sec_lease",
      });
      expect(
        ctx.sqlite.query<{ lease: string | null }, [string]>("SELECT draft_lease_expires_at AS lease FROM blobs WHERE id = ?").get(blobLease)?.lease,
      ).toBe(FUTURE);
      const cleared = ctx.kernel.blob.reconcileInlineBlobRefs({
        workspaceId: WS,
        objectType: "document",
        objectId: doc.id,
        authorizedBlobIds: [blobLease],
        sourceRefId: "sec_lease",
        callerActorKey: "actor_x",
      });
      expect(cleared.leasesCleared).toBe(1);
      expect(
        ctx.sqlite.query<{ lease: string | null }, [string]>("SELECT draft_lease_expires_at AS lease FROM blobs WHERE id = ?").get(blobLease)?.lease,
      ).toBeNull();
    } finally {
      ctx.close();
    }
  });
});
