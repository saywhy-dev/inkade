import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { asAttachmentId, CORE_ENTITY_TYPES, type AttachmentId } from "@inkade/core";
import { createInkadeDbKernel, createSqliteDatabase, DEFAULT_SPACE_IDS, seedDefaultWorkspace } from "@inkade/db";
import { createExecutionContext } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../test/harness.ts";
import {
  drainPendingBlobUnlinksOp,
  executeTransactionalOrphanCleanup,
  isAttachmentReferencedByRecentReadableDocument,
  type AttachmentOrphanGcContext,
} from "./attachment-orphan-gc.ts";
import { createLocalBlobObjectStore } from "./blob/object-store.ts";
import {
  assertNonEmptyWritePrincipal,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";

registerAutoCleanup();

describe("services/attachment-orphan-gc unit boundaries", () => {
  test("isAttachmentReferencedByRecentReadableDocument enforces token boundaries and skips system_hidden/trashed docs", async () => {
    const harness = await createTestApp({ prefix: "inkade-orphan-gc-ref-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const targetId = asAttachmentId("att_target123");

    // Adjacent alphanumeric/underscore/hyphen characters must NOT match.
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Near Misses",
      contentMarkdown: [
        "att_target1230",
        "att_target1239",
        "att_target123A",
        "att_target123Z",
        "att_target123a",
        "att_target123z",
        "att_target123_extra",
        "att_target123-extra",
        "xatt_target123",
      ].join(" "),
    });

    // Hidden system doc containing the exact attachment ID must be skipped.
    const hiddenDoc = await harness.instance.kernel.proseTree.createDocument(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Hidden System Doc",
      contentMarkdown: "att_target123",
    });
    harness.instance.sqlite
      .query("UPDATE documents SET visibility = 'system_hidden' WHERE id = ?")
      .run(hiddenDoc.id);
    expect(
      (await harness.instance.kernel.proseTree.getDocumentById(owner.workspaceId, hiddenDoc.id))
        ?.visibility,
    ).toBe("system_hidden");

    // Trashed doc containing the exact attachment ID must be skipped.
    const trashedDoc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Trashed Doc",
      contentMarkdown: "att_target123",
    });
    await harness.instance.services.document.trashDocument(owner, trashedDoc.id);

    expect(
      await isAttachmentReferencedByRecentReadableDocument(harness.instance.kernel, owner, targetId),
    ).toBe(false);

    // Exact token at start/end of markdown (no surrounding char) matches.
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Exact Token Doc",
      contentMarkdown: "att_target123",
    });
    expect(
      await isAttachmentReferencedByRecentReadableDocument(harness.instance.kernel, owner, targetId),
    ).toBe(true);

    // Download URL match also counts even without standalone token boundaries.
    const urlTargetId = asAttachmentId("att_urlonly99");
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Download URL Doc",
      contentMarkdown: `![img](/api/v1/attachments/${urlTargetId}/download)`,
    });
    expect(
      await isAttachmentReferencedByRecentReadableDocument(harness.instance.kernel, owner, urlTargetId),
    ).toBe(true);
  });

  test("executeTransactionalOrphanCleanup skips disk unlink when zero keys are reclaimed", async () => {
    const harness = await createTestApp({ prefix: "inkade-orphan-gc-empty-", inMemory: true });
    const owner = makeOwnerPrincipal();
    let deleteCalls = 0;
    const ctx: AttachmentOrphanGcContext = {
      kernel: {
        tx: harness.instance.kernel.tx,
        blob: harness.instance.kernel.blob,
        searchRag: harness.instance.kernel.searchRag,
      },
      nowIso: () => "2026-12-22T00:00:00.000Z",
      draftLeaseExpiryIso: () => "2026-12-22T01:00:00.000Z",
      isUnrestrictedAdmin,
      resolvePrincipalActorKey,
      assertNonEmptyWritePrincipal,
      findAuthorizedOrphanCandidates: () => Promise.resolve([]),
      deleteBlobsByStorageKeys: () => {
        deleteCalls += 1;
        return Promise.resolve();
      },
    };
    let retryCalls = 0;
    const postCommit = createPostCommitQueue();
    const ctxWithRetry: AttachmentOrphanGcContext = {
      ...ctx,
      retryPendingUnlinks: () => {
        retryCalls += 1;
        return Promise.resolve();
      },
    };
    const outcome = await executeTransactionalOrphanCleanup(
      ctxWithRetry,
      owner,
      [],
      createExecutionContext({ transport: "rest", postCommit }),
    );
    expect(outcome).toEqual({
      deletedCount: 0,
      freedBytes: 0,
      deletedIds: [],
      skippedCount: 0,
      skippedIds: [],
    });
    expect(deleteCalls).toBe(0);
    // Under CommandPipeline (`postCommit` present), retryPendingUnlinks is deferred outside the tx
    // so `withWorkspaceBlobLock` never runs while holding the SQLite write lock.
    expect(retryCalls).toBe(0);
    expect(postCommit.pendingCounts().cleanups).toBe(1);
    await postCommit.flush({
      syncAudit: harness.instance.kernel.syncAudit,
      publish: () => undefined,
    });
    expect(retryCalls).toBe(1);
  });

  test("executeTransactionalOrphanCleanup cleans FTS inside tx, persists DO NOTHING intent, and self-heals on restart after simulated crash before PostCommitQueue.flush", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "inkade-orphan-gc-crash-"));
    const dbPath = join(tempDir, "inkade.db");
    const attachmentsRoot = join(tempDir, "attachments");
    const owner = makeOwnerPrincipal();
    const nowIso = "2026-12-23T12:00:00.000Z";
    const expiredLease = "2026-12-23T11:00:00.000Z";
    const initialBundle = createSqliteDatabase(dbPath);
    let initialClosed = false;
    let reopenedBundle: ReturnType<typeof createSqliteDatabase> | null = null;
    try {
      const kernel = createInkadeDbKernel(initialBundle.sqlite, initialBundle.db);
      await seedDefaultWorkspace(kernel, { dailyDate: "2026-12-23" });

      const orphan = await kernel.blob.createAttachment(owner.workspaceId, {
        id: asAttachmentId("att_srv_gc_crash_1"),
        mimeType: "text/plain",
        byteSize: 18,
        sha256: "eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee",
        storageKey: `${owner.workspaceId}/sha256/ee/orphan.txt`,
        filename: "orphan.txt",
        draftLeaseExpiresAt: expiredLease,
      });
      const orphanAbsPath = join(attachmentsRoot, orphan.storageKey);
      mkdirSync(dirname(orphanAbsPath), { recursive: true });
      writeFileSync(orphanAbsPath, new TextEncoder().encode("crash-orphan-bytes"));
      const hostDoc = await kernel.proseTree.createDocument(owner.workspaceId, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Host Doc",
        contentMarkdown: "host",
      });
      await kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `att:${orphan.id}:${hostDoc.id}`,
        workspaceId: owner.workspaceId,
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        entityId: hostDoc.id,
        scopeRootId: hostDoc.id,
        spaceId: hostDoc.spaceId,
        updatedAt: expiredLease,
        title: "orphan.txt",
        body: "ghost searchable payload 4242",
      });

      const quarantined = await kernel.blob.createAttachment(owner.workspaceId, {
        id: asAttachmentId("att_srv_gc_quar_1"),
        mimeType: "text/plain",
        byteSize: 12,
        sha256: "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff",
        storageKey: `${owner.workspaceId}/sha256/ff/quar.txt`,
        filename: "quar.txt",
        draftLeaseExpiresAt: expiredLease,
      });
      const existingQuarantinePath = ".quarantine/2026-12-23T10-00-00-keep";
      await kernel.blob.recordPendingBlobUnlink(
        owner.workspaceId,
        quarantined.storageKey,
        existingQuarantinePath,
        "2026-12-23T10:00:00.000Z",
        "EACCES",
      );

      const deleteFtsSpy = spyOn(kernel.searchRag, "deleteFtsByEntityKeyPrefix");
      const postCommit = createPostCommitQueue();
      const ctx: AttachmentOrphanGcContext = {
        kernel: { tx: kernel.tx, blob: kernel.blob, searchRag: kernel.searchRag },
        nowIso: () => nowIso,
        draftLeaseExpiryIso: () => "2026-12-23T13:00:00.000Z",
        isUnrestrictedAdmin,
        resolvePrincipalActorKey,
        assertNonEmptyWritePrincipal,
        findAuthorizedOrphanCandidates: () => Promise.resolve([orphan, quarantined]),
        deleteBlobsByStorageKeys: () => Promise.reject(new Error("should not flush before crash")),
      };

      const outcome = await executeTransactionalOrphanCleanup(
        ctx,
        owner,
        [orphan.id, quarantined.id],
        createExecutionContext({ transport: "rest", postCommit }),
      );
      expect([...outcome.deletedIds].sort()).toEqual([orphan.id, quarantined.id].sort());
      // Out-of-transaction async FTS deletion loop must be completely gone.
      expect(deleteFtsSpy).toHaveBeenCalledTimes(0);
      expect(postCommit.pendingCounts().cleanups).toBe(1);
      // Crash before `postCommit.flush()`: file still exists on disk.
      expect(existsSync(orphanAbsPath)).toBe(true);
      initialBundle.sqlite.close();
      initialClosed = true;

      // Reopen fresh handle to simulate restart recovery.
      reopenedBundle = createSqliteDatabase(dbPath);
      const reopenedKernel = createInkadeDbKernel(reopenedBundle.sqlite, reopenedBundle.db);
      const ghostRows = reopenedBundle.sqlite
        .query<{ cnt: number }, [string]>(
          "SELECT COUNT(*) AS cnt FROM search_fts WHERE entity_key LIKE ?",
        )
        .get(`att:${orphan.id}:%`);
      expect(Number(ghostRows?.cnt ?? 0)).toBe(0);

      const pendingBeforeHeal = await reopenedKernel.blob.listPendingBlobUnlinks(owner.workspaceId);
      expect(pendingBeforeHeal.find((entry) => entry.storageKey === orphan.storageKey)).toMatchObject({
        storageKey: orphan.storageKey,
        quarantinePath: orphan.storageKey,
        failedAt: nowIso,
        attempts: 1,
        lastErrorCode: null,
      });
      expect(pendingBeforeHeal.find((entry) => entry.storageKey === quarantined.storageKey)).toMatchObject({
        storageKey: quarantined.storageKey,
        quarantinePath: existingQuarantinePath,
        failedAt: "2026-12-23T10:00:00.000Z",
        attempts: 1,
        lastErrorCode: "EACCES",
      });

      await drainPendingBlobUnlinksOp(
        {
          kernel: reopenedKernel,
          blobStore: createLocalBlobObjectStore(attachmentsRoot),
          attachmentsRoot,
          nowIso: () => "2026-12-23T12:05:00.000Z",
        },
        "2026-12-23T12:05:00.000Z",
      );
      expect(existsSync(orphanAbsPath)).toBe(false);
      expect(
        (await reopenedKernel.blob.listPendingBlobUnlinks(owner.workspaceId)).find(
          (entry) => entry.storageKey === orphan.storageKey,
        ),
      ).toBeUndefined();
    } finally {
      reopenedBundle?.sqlite.close();
      if (!initialClosed) {
        initialBundle.sqlite.close();
      }
      rmSync(tempDir, { recursive: true, force: true });
    }
  });

  test("treats empty attachmentId as non-referenced instead of matching token boundary characters", async () => {
    const harness = await createTestApp({ prefix: "inkade-orphan-gc-empty-", inMemory: true });
    const owner = makeOwnerPrincipal();
    await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Boundary Doc",
      contentMarkdown: "# Heading with leading boundary char",
    });
    const referenced = await isAttachmentReferencedByRecentReadableDocument(
      harness.instance.kernel,
      owner,
      "" as AttachmentId,
    );
    expect(referenced).toBe(false);
  });
});
