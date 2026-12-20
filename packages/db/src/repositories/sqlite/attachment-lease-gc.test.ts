import { describe, expect, test } from "bun:test";
import { eq } from "drizzle-orm";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type AttachmentId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { createInkadeDbKernel } from "./index.ts";
import { documents, spaces, workspaces } from "../../schema/sqlite.ts";
import { upsertObjectRootSync } from "./helpers/objects-root.ts";

const TS = "2026-12-10T00:00:00.000Z";
const FAR_FUTURE = "2030-01-01T00:00:00.000Z";
const WS_ID = asWorkspaceId("ws_default");
const SPC_ID = asSpaceId("spc_inbox");

async function expectRejected(promise: Promise<unknown>, expected: Record<string, unknown>): Promise<void> {
  try {
    await promise;
  } catch (error) {
    expect(error).toMatchObject(expected);
    return;
  }
  throw new Error("Expected promise to reject");
}

function setupBundle() {
  const { sqlite, db } = createSqliteDatabase(":memory:");
  const kernel = createInkadeDbKernel(sqlite, db);
  db.insert(workspaces)
    .values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS })
    .run();
  db.insert(spaces)
    .values({ id: SPC_ID, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS })
    .run();
  return {
    sqlite,
    db,
    attachment: kernel.blob,
    document: kernel.proseTree,
    entityAttachment: kernel.blob,
  };
}

function seedDocument(bundle: ReturnType<typeof setupBundle>, documentId: string): void {
  upsertObjectRootSync(bundle.db, {
    entityType: "document",
    entityId: documentId,
    workspaceId: WS_ID,
    spaceId: SPC_ID,
    trashedAt: null,
  });
  bundle.db
    .insert(documents)
    .values({
      id: documentId,
      workspaceId: WS_ID,
      spaceId: SPC_ID,
      kind: "article",
      visibility: "user",
      title: documentId,
      slug: documentId,
      contentMarkdown: "",
      contentText: "",
      createdAt: TS,
      updatedAt: TS,
    })
    .run();
}

function countRows(bundle: ReturnType<typeof setupBundle>, table: string, attachmentId: AttachmentId): number {
  const row = bundle.sqlite
    .query<{ c: number }, [string]>(`SELECT COUNT(*) AS c FROM ${table} WHERE ${table === "object_blobs" ? "blob_id" : "attachment_id"} = ?`)
    .get(attachmentId);
  return Number(row?.c ?? 0);
}

let seq = 0;
function nextId(): AttachmentId {
  seq += 1;
  return asAttachmentId(`att_lease_${seq.toString().padStart(8, "0")}`);
}

async function upload(
  bundle: ReturnType<typeof setupBundle>,
  options?: { readonly id?: AttachmentId | undefined; readonly draftLeaseExpiresAt?: string | null | undefined },
) {
  const id = options?.id ?? nextId();
  return bundle.attachment.createAttachment(WS_ID, {
    id,
    mimeType: "text/plain",
    byteSize: 11,
    sha256: `sha_${id}`,
    storageKey: `blobs/${id}.txt`,
    filename: `${id}.txt`,
    draftLeaseExpiresAt: options?.draftLeaseExpiresAt ?? null,
  });
}

async function orphanIds(bundle: ReturnType<typeof setupBundle>): Promise<string[]> {
  const rows = await bundle.attachment.findOrphanCandidates(WS_ID, FAR_FUTURE);
  return rows.map((row) => row.id);
}

describe("SqliteAttachmentRepo draft lease and orphan reclamation contract (P0-06)", () => {
  test("findOrphanCandidates only returns rows whose draft lease expired, and a document_asset claim removes them from the sweep", async () => {
    const bundle = setupBundle();
    try {
      const liveDraft = await upload(bundle, { draftLeaseExpiresAt: "2027-01-01T00:00:00.000Z" });
      const expiredDraft = await upload(bundle, { draftLeaseExpiresAt: "2026-12-10T00:00:00.000Z" });
      const leasedAtBoundary = await upload(bundle, { draftLeaseExpiresAt: TS });
      const noLease = await upload(bundle);

      const candidates = await bundle.attachment.findOrphanCandidates(WS_ID, TS);
      const ids = candidates.map((row) => row.id).sort();
      expect(ids).toEqual([expiredDraft.id, leasedAtBoundary.id, noLease.id].sort());
      expect(ids).not.toContain(liveDraft.id);

      // A real reference (document_assets) is what claims the row: the lease is cleared atomically.
      await bundle.attachment.createDocumentAsset(WS_ID, {
        attachmentId: expiredDraft.id,
        assetKind: "pdf",
      });
      const claimed = await bundle.attachment.getAttachmentById(WS_ID, expiredDraft.id);
      expect(claimed?.draftLeaseExpiresAt).toBeNull();

      const afterClaim = await bundle.attachment.findOrphanCandidates(WS_ID, FAR_FUTURE);
      expect(afterClaim.map((row) => row.id)).not.toContain(expiredDraft.id);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("claiming a missing or reclaimed attachment fails closed with a machine-readable status", async () => {
    const bundle = setupBundle();
    try {
      const missing = nextId();
      await expectRejected(
        bundle.attachment.createDocumentAsset(WS_ID, { attachmentId: missing, assetKind: "pdf" }),
        { code: "NOT_FOUND", details: { attachmentStatus: "missing" } },
      );

      const reclaimed = await upload(bundle);
      const result = await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [reclaimed.id]);
      expect(result.reclaimed[0]?.id).toBe(reclaimed.id);
      await expectRejected(
        bundle.attachment.createDocumentAsset(WS_ID, { attachmentId: reclaimed.id, assetKind: "pdf" }),
        { code: "CONFLICT", details: { attachmentStatus: "reclaimed" } },
      );
    } finally {
      bundle.sqlite.close();
    }
  });

  test("reclaim re-verifies inside the transaction: a row claimed after the preview is skipped and repeated sweeps are idempotent", async () => {
    const bundle = setupBundle();
    try {
      const previewed = await upload(bundle);
      const unclaimed = await upload(bundle);
      const preview = await bundle.attachment.findOrphanCandidates(WS_ID, TS);
      expect(preview.map((row) => row.id).sort()).toEqual([previewed.id, unclaimed.id].sort());

      // A concurrent writer claims one of the previewed candidates before the sweep executes.
      await bundle.attachment.createDocumentAsset(WS_ID, {
        attachmentId: previewed.id,
        assetKind: "pdf",
      });

      const reclaimed = await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [previewed.id, unclaimed.id]);
      expect(reclaimed.reclaimed.map((row) => row.id)).toEqual([unclaimed.id]);
      expect(reclaimed.reclaimed[0]?.deletedAt).toBe(TS);

      const repeat = await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [previewed.id, unclaimed.id]);
      expect(repeat).toEqual({ reclaimed: [], releasableStorageKeys: [], freedBytes: 0 });

      // Tombstoned rows disappear from every read path but stay auditable internally.
      expect(await bundle.attachment.getAttachmentById(WS_ID, unclaimed.id)).toBeNull();
      expect(await bundle.attachment.getAttachmentById(WS_ID, unclaimed.id, { includeDeleted: true })).not.toBeNull();
      const listed = await bundle.attachment.listAttachments(WS_ID);
      expect(listed.map((row) => row.id)).not.toContain(unclaimed.id);
      const orphanPreview = await bundle.attachment.listAttachments(WS_ID, { orphanOnly: true });
      expect(orphanPreview.map((row) => row.id)).toEqual([]);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("re-uploading a reclaimed deterministic id revives the row instead of dead-ending on a primary-key clash", async () => {
    const bundle = setupBundle();
    try {
      const id = nextId();
      await upload(bundle, { id });
      await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [id]);

      const revived = await bundle.attachment.createAttachment(WS_ID, {
        id,
        mimeType: "text/plain",
        byteSize: 22,
        sha256: "sha_revived",
        storageKey: `blobs/${id}.txt`,
        filename: "revived.txt",
        draftLeaseExpiresAt: "2027-01-01T00:00:00.000Z",
      });
      expect(revived.id).toBe(id);
      expect(revived.deletedAt).toBeNull();
      expect(revived.draftLeaseExpiresAt).toBe("2027-01-01T00:00:00.000Z");
      expect(revived.byteSize).toBe(22);

      await expectRejected(
        bundle.attachment.createAttachment(WS_ID, {
          id,
          mimeType: "text/plain",
          byteSize: 1,
          sha256: "sha_dup",
          storageKey: "blobs/dup.txt",
          filename: "dup.txt",
        }),
        { code: "CONFLICT" },
      );
    } finally {
      bundle.sqlite.close();
    }
  });

  test("binding claims the attachment and unbinding the last reference releases it back to the sweep", async () => {
    const bundle = setupBundle();
    try {
      seedDocument(bundle, "doc_claim_release");
      const attachment = await upload(bundle, { draftLeaseExpiresAt: "2027-01-01T00:00:00.000Z" });

      await bundle.entityAttachment.bindEntityAttachment(WS_ID, {
        spaceId: SPC_ID,
        entityType: "document",
        entityId: "doc_claim_release",
        attachmentId: attachment.id,
        role: "inline",
      });
      const claimed = await bundle.attachment.getAttachmentById(WS_ID, attachment.id);
      expect(claimed?.draftLeaseExpiresAt).toBeNull();
      expect(await orphanIds(bundle)).toEqual([]);

      await bundle.entityAttachment.unbindEntityAttachment(WS_ID, attachment.id, {
        entityType: "document",
        entityId: "doc_claim_release",
      });
      const released = await bundle.attachment.getAttachmentById(WS_ID, attachment.id);
      expect(released?.draftLeaseExpiresAt).toBeNull();
      expect(await orphanIds(bundle)).toEqual([attachment.id]);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("renewDraftLease extends an unclaimed lease but refuses a claimed or reclaimed row", async () => {
    const bundle = setupBundle();
    try {
      const draft = await upload(bundle, { draftLeaseExpiresAt: TS });
      const renewed = await bundle.attachment.renewDraftLease(WS_ID, draft.id, "2027-02-02T00:00:00.000Z");
      expect(renewed?.draftLeaseExpiresAt).toBe("2027-02-02T00:00:00.000Z");

      // Claiming clears the lease, which is exactly what makes renewDraftLease fail closed.
      await bundle.attachment.createDocumentAsset(WS_ID, { attachmentId: draft.id, assetKind: "pdf" });
      expect(await bundle.attachment.renewDraftLease(WS_ID, draft.id, "2027-03-03T00:00:00.000Z")).toBeNull();

      const reclaimed = await upload(bundle);
      await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [reclaimed.id]);
      expect(await bundle.attachment.renewDraftLease(WS_ID, reclaimed.id, "2027-03-03T00:00:00.000Z")).toBeNull();
    } finally {
      bundle.sqlite.close();
    }
  });

  test("deleting the last document asset releases the attachment back to the orphan sweep", async () => {
    const bundle = setupBundle();
    try {
      const attachment = await upload(bundle);
      const asset = await bundle.attachment.createDocumentAsset(WS_ID, {
        attachmentId: attachment.id,
        assetKind: "pdf",
      });
      expect(await orphanIds(bundle)).toEqual([]);

      await bundle.attachment.deleteDocumentAsset(WS_ID, asset.id);

      expect(countRows(bundle, "document_assets", attachment.id)).toBe(0);
      expect(await orphanIds(bundle)).toEqual([attachment.id]);
      const result = await bundle.attachment.reclaimOrphanCandidates(WS_ID, FAR_FUTURE, [attachment.id]);
      expect(result.reclaimed[0]?.id).toBe(attachment.id);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("hard-deleting a companion document cascades its asset row and releases the attachment", async () => {
    const bundle = setupBundle();
    try {
      seedDocument(bundle, "doc_companion_hard_delete");
      const attachment = await upload(bundle);
      await bundle.attachment.createDocumentAsset(WS_ID, {
        attachmentId: attachment.id,
        companionDocumentId: asDocumentId("doc_companion_hard_delete"),
        assetKind: "pdf",
        pageCount: 1,
      });
      expect(countRows(bundle, "document_assets", attachment.id)).toBe(1);
      expect(await orphanIds(bundle)).toEqual([]);

      await bundle.document.hardDeleteDocument(WS_ID, asDocumentId("doc_companion_hard_delete"));

      // ON DELETE cascade removes the zombie asset row that used to pin the attachment forever.
      expect(countRows(bundle, "document_assets", attachment.id)).toBe(0);
      expect(await orphanIds(bundle)).toEqual([attachment.id]);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("hard-deleting a bound document cascades object_blobs and releases the attachment", async () => {
    const bundle = setupBundle();
    try {
      seedDocument(bundle, "doc_binding_hard_delete");
      const attachment = await upload(bundle);
      await bundle.entityAttachment.bindEntityAttachment(WS_ID, {
        spaceId: SPC_ID,
        entityType: "document",
        entityId: "doc_binding_hard_delete",
        attachmentId: attachment.id,
        role: "inline",
      });
      expect(countRows(bundle, "object_blobs", attachment.id)).toBe(1);
      expect(await orphanIds(bundle)).toEqual([]);

      await bundle.document.hardDeleteDocument(WS_ID, asDocumentId("doc_binding_hard_delete"));

      expect(countRows(bundle, "object_blobs", attachment.id)).toBe(0);
      expect(await orphanIds(bundle)).toEqual([attachment.id]);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("a markdown reference written between preview and reclaim is re-checked inside the write transaction (TOCTOU guard)", async () => {
    const bundle = setupBundle();
    try {
      seedDocument(bundle, "doc_toctou");
      const attachment = await upload(bundle);
      const preview = await bundle.attachment.findOrphanCandidates(WS_ID, TS);
      expect(preview.map((row) => row.id)).toEqual([attachment.id]);

      // A concurrent writer commits an authorized inline_ref binding after the preview.
      bundle.db
        .update(documents)
        .set({ contentMarkdown: `![shot](attachment:${attachment.id})`, updatedAt: TS })
        .where(eq(documents.id, "doc_toctou"))
        .run();
      await bundle.entityAttachment.bindObjectBlob(WS_ID, {
        objectType: "document", objectId: "doc_toctou", blobId: attachment.id,
        role: "inline", source: "inline_ref",
      });

      const reclaimed = await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [attachment.id]);
      expect(reclaimed).toEqual({ reclaimed: [], releasableStorageKeys: [], freedBytes: 0 });
      expect(await bundle.attachment.getAttachmentById(WS_ID, attachment.id)).not.toBeNull();
      expect(await orphanIds(bundle)).toEqual([]);
    } finally {
      bundle.sqlite.close();
    }
  });
});

