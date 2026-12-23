import { describe, expect, test } from "bun:test";
import { asAttachmentId, asSpaceId, asWorkspaceId, CORE_ENTITY_TYPES } from "@inkade/core";
import {
  assertQueryPlan,
  runWithFaultInjection,
  withFileBackedRecoveryDb,
} from "../../../../test-helpers/consistency-harness.ts";

describe("blob attachment-ops O(1) lookups and crash-safe orphan GC", () => {
  test("countLiveAttachmentsByStorageKey, listLiveAttachmentsByStorageKey, and listPendingBlobUnlinksByStorageKey use indexed O(1) plans and skip derivatives", async () => {
    await withFileBackedRecoveryDb(async (ctx) => {
      const wsId = ctx.workspace.id;
      const otherWs = await ctx.kernel.workspaceAuth.createWorkspace({
        slug: "other-blob-ws",
        name: "Other Blob WS",
        ownerUserId: ctx.workspace.ownerUserId,
      });
      const sharedKey = `${wsId}/sha256/aa/shared.bin`;
      const otherKey = `${wsId}/sha256/bb/other.bin`;
      const foreignKey = `${otherWs.id}/sha256/aa/shared.bin`;

      const liveA = await ctx.kernel.blob.createAttachment(wsId, {
        id: asAttachmentId("att_idx_live_a"),
        mimeType: "text/plain",
        byteSize: 10,
        sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        storageKey: sharedKey,
        filename: "live-a.txt",
      });
      await ctx.kernel.blob.updateAttachmentExtraction(wsId, liveA.id, "heavy extracted text", "ready");
      const liveB = await ctx.kernel.blob.createAttachment(wsId, {
        id: asAttachmentId("att_idx_live_b"),
        mimeType: "text/plain",
        byteSize: 10,
        sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        storageKey: sharedKey,
        filename: "live-b.txt",
      });
      const tombstoned = await ctx.kernel.blob.createAttachment(wsId, {
        id: asAttachmentId("att_idx_tomb"),
        mimeType: "text/plain",
        byteSize: 10,
        sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        storageKey: sharedKey,
        filename: "tomb.txt",
      });
      await ctx.kernel.blob.deleteAttachment(wsId, tombstoned.id);
      await ctx.kernel.blob.createAttachment(wsId, {
        id: asAttachmentId("att_idx_other"),
        mimeType: "text/plain",
        byteSize: 12,
        sha256: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
        storageKey: otherKey,
        filename: "other.txt",
      });
      await ctx.kernel.blob.createAttachment(otherWs.id, {
        id: asAttachmentId("att_idx_foreign"),
        mimeType: "text/plain",
        byteSize: 10,
        sha256: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
        storageKey: foreignKey,
        filename: "foreign.txt",
      });

      expect(await ctx.kernel.blob.countLiveAttachmentsByStorageKey(wsId, sharedKey)).toBe(2);
      const listed = await ctx.kernel.blob.listLiveAttachmentsByStorageKey(wsId, sharedKey);
      expect(listed.map((row) => row.id).sort()).toEqual([liveA.id, liveB.id].sort());
      // Must skip loading `blob_derivatives` (`extracted_text`).
      expect(listed.find((row) => row.id === liveA.id)?.extractedText).toBeNull();

      await ctx.kernel.blob.recordPendingBlobUnlink(
        wsId,
        sharedKey,
        sharedKey,
        "2026-12-23T00:00:00.000Z",
        "PRE_COMMIT_INTENT",
      );
      await ctx.kernel.blob.recordPendingBlobUnlink(
        wsId,
        otherKey,
        ".quarantine/other-1",
        "2026-12-23T00:01:00.000Z",
        "EACCES",
      );
      await ctx.kernel.blob.recordPendingBlobUnlink(
        otherWs.id,
        foreignKey,
        foreignKey,
        "2026-12-23T00:02:00.000Z",
        "PRE_COMMIT_INTENT",
      );

      const pendingForShared = await ctx.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, sharedKey);
      expect(pendingForShared).toHaveLength(1);
      expect(pendingForShared[0]?.storageKey).toBe(sharedKey);
      expect(await ctx.kernel.blob.listPendingBlobUnlinksByStorageKey(asWorkspaceId("ws_missing"), sharedKey)).toEqual([]);

      assertQueryPlan(
        ctx.sqlite,
        "SELECT COUNT(*) AS cnt FROM blobs WHERE workspace_id = ? AND storage_key = ? AND deleted_at IS NULL",
        [wsId, sharedKey],
        { mustUseIndex: ["idx_blobs_ws_storage_key"], mustNotFullScanTables: ["blobs"] },
      );
      assertQueryPlan(
        ctx.sqlite,
        "SELECT id FROM blobs WHERE workspace_id = ? AND storage_key = ? AND deleted_at IS NULL",
        [wsId, sharedKey],
        { mustUseIndex: ["idx_blobs_ws_storage_key"], mustNotFullScanTables: ["blobs"] },
      );
      assertQueryPlan(
        ctx.sqlite,
        "SELECT storage_key FROM pending_blob_unlinks WHERE workspace_id = ? AND storage_key = ?",
        [wsId, sharedKey],
        { mustNotFullScanTables: ["pending_blob_unlinks"] },
      );
    });
  });

  test("reclaimOrphanCandidates atomically removes att:<id>:* FTS entries, writes DO NOTHING unlink intent, and preserves existing .quarantine/* rows across crash/reopen", async () => {
    await withFileBackedRecoveryDb(async (ctx) => {
      const wsId = ctx.workspace.id;
      const nowIso = "2026-12-23T12:00:00.000Z";
      const expiredLease = "2026-12-23T11:00:00.000Z";

      const orphan = await ctx.kernel.blob.createAttachment(wsId, {
        id: asAttachmentId("att_gc_crash_1"),
        mimeType: "text/plain",
        byteSize: 42,
        sha256: "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
        storageKey: `${wsId}/sha256/cc/orphan.txt`,
        filename: "orphan.txt",
        draftLeaseExpiresAt: expiredLease,
      });
      const hostDoc = await ctx.kernel.proseTree.createDocument(wsId, {
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        title: "Host Doc",
        contentMarkdown: "host",
      });
      await ctx.kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `att:${orphan.id}:${hostDoc.id}`,
        workspaceId: wsId,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: hostDoc.id,
        scopeRootId: hostDoc.id,
        spaceId: hostDoc.spaceId,
        updatedAt: expiredLease,
        title: "orphan.txt",
        body: "ghost orphan searchable token xyzzy987",
      });

      const quarantined = await ctx.kernel.blob.createAttachment(wsId, {
        id: asAttachmentId("att_gc_quar_1"),
        mimeType: "text/plain",
        byteSize: 21,
        sha256: "dddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddddd",
        storageKey: `${wsId}/sha256/dd/quar.txt`,
        filename: "quar.txt",
        draftLeaseExpiresAt: expiredLease,
      });
      const existingQuarantinePath = ".quarantine/2026-12-23T10-00-00-existing";
      await ctx.kernel.blob.recordPendingBlobUnlink(
        wsId,
        quarantined.storageKey,
        existingQuarantinePath,
        "2026-12-23T10:00:00.000Z",
        "EACCES",
      );
      await ctx.kernel.blob.incrementPendingBlobUnlinkAttempt(
        wsId,
        quarantined.storageKey,
        "2026-12-23T10:05:00.000Z",
        "EPERM",
      );

      const faultOutcome = await runWithFaultInjection(
        async (fault) => {
          const reclaimed = await ctx.kernel.tx.runInTx(() =>
            ctx.kernel.blob.reclaimOrphanCandidates(wsId, nowIso, [orphan.id, quarantined.id]),
          );
          expect(reclaimed.reclaimed.map((row) => row.id).sort()).toEqual(
            [orphan.id, quarantined.id].sort(),
          );
          fault.checkpoint("after_commit_before_post_commit_flush");
        },
        { failAtPhase: "after_commit_before_post_commit_flush" },
      );
      expect(faultOutcome.triggered).toBe(true);

      const reopened = ctx.reopen({ closePrevious: { persistWal: true } });
      expect(reopened.quickCheck).toBe("ok");

      const ghostFts = reopened.sqlite
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM search_fts WHERE entity_key LIKE ?",
        )
        .get(`att:${orphan.id}:%`);
      expect(Number(ghostFts?.cnt ?? 0)).toBe(0);

      const ghostMap = reopened.sqlite
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM search_fts_rowid_map WHERE entity_key LIKE ?",
        )
        .get(`att:${orphan.id}:%`);
      expect(Number(ghostMap?.cnt ?? 0)).toBe(0);

      const pendingAfterCrash = await reopened.kernel.blob.listPendingBlobUnlinks(wsId);
      const orphanIntent = pendingAfterCrash.find((entry) => entry.storageKey === orphan.storageKey);
      expect(orphanIntent).toMatchObject({
        storageKey: orphan.storageKey,
        quarantinePath: orphan.storageKey,
        failedAt: nowIso,
        attempts: 1,
        lastErrorCode: null,
      });

      const preservedQuarantine = pendingAfterCrash.find(
        (entry) => entry.storageKey === quarantined.storageKey,
      );
      expect(preservedQuarantine).toMatchObject({
        storageKey: quarantined.storageKey,
        quarantinePath: existingQuarantinePath,
        failedAt: "2026-12-23T10:05:00.000Z",
        attempts: 2,
        lastErrorCode: "EPERM",
      });

      const intentOwner = reopened.sqlite
        .query<{ workspace_id: string }, [string]>(
          "SELECT workspace_id FROM pending_blob_unlinks WHERE storage_key = ?",
        )
        .get(orphan.storageKey);
      expect(intentOwner?.workspace_id).toBe(wsId);
    });
  });
});
