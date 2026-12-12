import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asSpaceId,
  asUserId,
  asWorkspaceId,
  type AttachmentId,
} from "@inkade/core";
import { createSqliteDatabase } from "../../client.ts";
import { documents, spaces, workspaces } from "../../schema/sqlite.ts";
import { createSqliteAttachmentRepo } from "./attachment.repo.ts";
import { registerEntityRootSync } from "./entity-root.repo.ts";
import { createSqliteEntityAttachmentRepo } from "./entity-attachment.repo.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";
import { SqliteTransactionRunner } from "./transaction.ts";

const TS = "2026-12-10T00:00:00.000Z";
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
  const ctx: SqliteRepoContext = { sqlite, db, tx: new SqliteTransactionRunner(sqlite) };
  db.insert(workspaces)
    .values({ id: WS_ID, slug: "personal", name: "Personal", ownerUserId: asUserId("usr_owner"), createdAt: TS, updatedAt: TS })
    .run();
  db.insert(spaces)
    .values({ id: SPC_ID, workspaceId: WS_ID, slug: "inbox", name: "Inbox", createdAt: TS, updatedAt: TS })
    .run();
  return {
    sqlite,
    db,
    attachment: createSqliteAttachmentRepo(ctx),
    entityAttachment: createSqliteEntityAttachmentRepo(ctx),
  };
}

function seedDocument(bundle: ReturnType<typeof setupBundle>, documentId: string): void {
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
  registerEntityRootSync(bundle.db, {
    entityType: "document",
    entityId: documentId,
    workspaceId: WS_ID,
    spaceId: SPC_ID,
    trashedAt: null,
  });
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

describe("SqliteAttachmentRepo draft lease and orphan reclamation contract (P0-06)", () => {
  test("findOrphanCandidates only returns rows whose draft lease expired, and claims remove them from the sweep", async () => {
    const bundle = setupBundle();
    try {
      const liveDraft = await upload(bundle, { draftLeaseExpiresAt: "2027-01-01T00:00:00.000Z" });
      const expiredDraft = await upload(bundle, { draftLeaseExpiresAt: "2026-12-10T00:00:00.000Z" });
      const leasedAtBoundary = await upload(bundle, { draftLeaseExpiresAt: TS });
      const noLease = await upload(bundle);

      const nowIso = TS;
      const candidates = await bundle.attachment.findOrphanCandidates(WS_ID, nowIso);
      const ids = candidates.map((row) => row.id).sort();
      expect(ids).toEqual([expiredDraft.id, leasedAtBoundary.id, noLease.id].sort());
      expect(ids).not.toContain(liveDraft.id);

      const claimed = await bundle.attachment.claimAttachment(WS_ID, expiredDraft.id);
      expect(claimed.draftLeaseExpiresAt).toBeNull();

      const afterClaim = await bundle.attachment.findOrphanCandidates(WS_ID, "2030-01-01T00:00:00.000Z");
      expect(afterClaim.map((row) => row.id)).not.toContain(expiredDraft.id);
    } finally {
      bundle.sqlite.close();
    }
  });

  test("claiming a missing or reclaimed attachment fails closed with a machine-readable status", async () => {
    const bundle = setupBundle();
    try {
      const missing = nextId();
      await expectRejected(bundle.attachment.claimAttachment(WS_ID, missing), {
        code: "NOT_FOUND",
        details: { attachmentStatus: "missing" },
      });

      const reclaimed = await upload(bundle);
      const [row] = await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [reclaimed.id]);
      expect(row?.id).toBe(reclaimed.id);
      await expectRejected(bundle.attachment.claimAttachment(WS_ID, reclaimed.id), {
        code: "CONFLICT",
        details: { attachmentStatus: "reclaimed" },
      });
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
      await bundle.attachment.claimAttachment(WS_ID, previewed.id);

      const reclaimed = await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [previewed.id, unclaimed.id]);
      expect(reclaimed.map((row) => row.id)).toEqual([unclaimed.id]);
      expect(reclaimed[0]?.deletedAt).toBe(TS);

      const repeat = await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [previewed.id, unclaimed.id]);
      expect(repeat).toEqual([]);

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
      expect(claimed?.claimedAt).toBeTruthy();
      expect(await bundle.attachment.findOrphanCandidates(WS_ID, "2030-01-01T00:00:00.000Z")).toEqual([]);

      await bundle.entityAttachment.unbindEntityAttachment(WS_ID, attachment.id, {
        entityType: "document",
        entityId: "doc_claim_release",
      });
      const released = await bundle.attachment.getAttachmentById(WS_ID, attachment.id);
      expect(released?.claimedAt).toBeNull();
      const sweepable = await bundle.attachment.findOrphanCandidates(WS_ID, "2030-01-01T00:00:00.000Z");
      expect(sweepable.map((row) => row.id)).toEqual([attachment.id]);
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

      await bundle.attachment.claimAttachment(WS_ID, draft.id);
      expect(await bundle.attachment.renewDraftLease(WS_ID, draft.id, "2027-03-03T00:00:00.000Z")).toBeNull();

      const reclaimed = await upload(bundle);
      await bundle.attachment.reclaimOrphanCandidates(WS_ID, TS, [reclaimed.id]);
      expect(await bundle.attachment.renewDraftLease(WS_ID, reclaimed.id, "2027-03-03T00:00:00.000Z")).toBeNull();
    } finally {
      bundle.sqlite.close();
    }
  });
});
