import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { asWorkspaceId } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createTestApp, makeOwnerPrincipal, registerAutoCleanup } from "../../test/harness.ts";
import * as blobWorkspaceLock from "../blob-workspace-lock.ts";
import {
  deleteBlobsByStorageKeysOp,
  releaseBlobIfUnreferenced,
  releaseBlobOnRollback,
} from "./blob-unlink-ops.ts";
import { retryPendingBlobUnlinksWithIntent } from "../attachment-orphan-gc.ts";
import { createLocalBlobObjectStore, type BlobObjectStore } from "./object-store.ts";

registerAutoCleanup();

const tempRoots: string[] = [];

function makeAttachmentsRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "inkade-blob-unlink-"));
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  while (tempRoots.length > 0) {
    rmSync(tempRoots.pop()!, { recursive: true, force: true });
  }
});

describe("services/blob/blob-unlink-ops", () => {
  test("releaseBlobIfUnreferenced records failed unlinks and clears pending entries on success", async () => {
    const harness = await createTestApp({ prefix: "inkade-unlink-sync-", inMemory: true });
    const root = makeAttachmentsRoot();
    const wsId = asWorkspaceId("ws_default");
    const key = `${wsId}/sha256/aa/file.bin`;
    const absPath = join(root, key);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, new Uint8Array([1, 2, 3]));
    const deps = {
      kernel: harness.instance.kernel,
      blobStore: createLocalBlobObjectStore(root),
      attachmentsRoot: root,
      nowIso: () => "2026-12-22T00:00:00.000Z",
    };

    const spy = spyOn(blobWorkspaceLock, "quarantineAndUnlinkBlob").mockResolvedValueOnce({
      quarantinePath: ".quarantine/stuck-1",
      unlinked: false,
      errorCode: "EACCES",
    });
    try {
      await releaseBlobIfUnreferenced(deps, wsId, key);
      const pending = await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.storageKey).toBe(key);
      expect(pending[0]?.lastErrorCode).toBe("EACCES");
    } finally {
      spy.mockRestore();
    }

    await releaseBlobIfUnreferenced(
      { ...deps, nowIso: () => "2026-12-22T00:05:00.000Z" },
      wsId,
      key,
    );
    expect(existsSync(absPath)).toBe(false);
    expect(await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId)).toEqual([]);
  });

  test("deleteBlobsByStorageKeysOp respects blank/invalid keys, precise attachmentIds, actorKey draft ownership, and live rows", async () => {
    const harness = await createTestApp({ prefix: "inkade-delete-blobs-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = blobWorkspaceLock.resolveAttachmentsRoot(harness.dataDir);
    const warnings: unknown[] = [];
    const deps = {
      kernel: harness.instance.kernel,
      blobStore: createLocalBlobObjectStore(attachmentsRoot),
      attachmentsRoot,
      nowIso: () => "2026-12-22T00:10:00.000Z",
      logger: { warn: (...args: unknown[]) => warnings.push(args) } as unknown as import("../../logger.ts").ServerLogger,
    };

    // Blank keys are skipped; invalid keys are skipped with a warning (never silently).
    await deleteBlobsByStorageKeysOp(deps, ["", "   ", "/leading-slash", "bad%key"]);
    expect(warnings.length).toBeGreaterThanOrEqual(2);

    // Two drafts by the same actor sharing one content-addressed key.
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "draft.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("draft-unlink-payload"),
    });
    const sibling = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "sibling.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("draft-unlink-payload"),
    });
    expect(sibling.attachment.id).not.toBe(uploaded.attachment.id);
    expect(sibling.attachment.storageKey).toBe(uploaded.attachment.storageKey);
    const draftPath = join(attachmentsRoot, uploaded.attachment.storageKey);
    expect(existsSync(draftPath)).toBe(true);

    // Precise attachmentIds cleanup tombstones only the requested draft; the sibling draft keeps the file alive.
    await deleteBlobsByStorageKeysOp(deps, [uploaded.attachment.storageKey], {
      attachmentIds: [uploaded.attachment.id],
    });
    expect(
      await harness.instance.kernel.blob.getAttachmentById(owner.workspaceId, uploaded.attachment.id),
    ).toBeNull();
    expect(
      await harness.instance.kernel.blob.getAttachmentById(owner.workspaceId, sibling.attachment.id),
    ).not.toBeNull();
    expect(existsSync(draftPath)).toBe(true);

    // Non-matching actorKey keeps the sibling row and file alive and cancels pre-commit intent entries.
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      sibling.attachment.storageKey,
      sibling.attachment.storageKey,
      "2026-12-22T00:00:00.000Z",
      "PRE_COMMIT_INTENT",
    );
    await deleteBlobsByStorageKeysOp(deps, [sibling.attachment.storageKey], {
      actorKey: "actor:someone-else",
    });
    expect(existsSync(draftPath)).toBe(true);
    expect(await harness.instance.kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);

    // Claimed (non-draft) attachment survives even when the same actorKey triggers rollback cleanup.
    const doc = await harness.instance.services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Claimed Blob Guard",
      contentMarkdown: "body",
    });
    const claimed = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "claimed.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("claimed-unlink-payload"),
      bindTarget: { entityType: "document", entityId: doc.id, role: "inline" },
    });
    const claimedPath = join(attachmentsRoot, claimed.attachment.storageKey);
    await deleteBlobsByStorageKeysOp(deps, [claimed.attachment.storageKey], {
      actorKey: claimed.attachment.uploadedByActorKey ?? owner.actorId,
    });
    expect(existsSync(claimedPath)).toBe(true);

    // Upload a distinct draft and tombstone it so storageKey and deletedAt filters are both exercised.
    const otherUploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "other.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("other-distinct-payload"),
    });
    await harness.instance.kernel.blob.deleteAttachment(owner.workspaceId, otherUploaded.attachment.id);
    expect(otherUploaded.attachment.storageKey).not.toBe(uploaded.attachment.storageKey);

    // Matching actorKey tombstones the remaining draft row and unlinks the physical file.
    await deleteBlobsByStorageKeysOp(deps, [sibling.attachment.storageKey], {
      actorKey: sibling.attachment.uploadedByActorKey ?? owner.actorId,
    });
    expect(existsSync(draftPath)).toBe(false);
    expect(
      await harness.instance.kernel.blob.getAttachmentById(owner.workspaceId, sibling.attachment.id),
    ).toBeNull();
  });

  test("non-local stores never bypass the liveRef re-check", async () => {
    const harness = await createTestApp({ prefix: "inkade-delete-blobs-s3-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = blobWorkspaceLock.resolveAttachmentsRoot(harness.dataDir);
    const localStore = createLocalBlobObjectStore(attachmentsRoot);
    const deletedKeys: string[] = [];
    const s3LikeStore: BlobObjectStore = {
      driver: "s3",
      putIfAbsent: (key, bytes, contentType) => localStore.putIfAbsent(key, bytes, contentType),
      getBytes: (key, maxBytes) => localStore.getBytes(key, maxBytes),
      openReadStream: (key, range) => localStore.openReadStream(key, range),
      head: (key) => localStore.head(key),
      deleteObject: async (key) => {
        deletedKeys.push(key);
        await localStore.deleteObject(key);
      },
    };
    const deps = {
      kernel: harness.instance.kernel,
      blobStore: s3LikeStore,
      attachmentsRoot,
      nowIso: () => "2026-12-22T00:20:00.000Z",
    };
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "live-s3.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("live-s3-payload"),
    });
    await deleteBlobsByStorageKeysOp(deps, [uploaded.attachment.storageKey]);
    expect(deletedKeys).toEqual([]);
    expect(await localStore.head(uploaded.attachment.storageKey)).not.toBeNull();

    // A pending pre-commit intent for a live key is cancelled instead of deleting the live object.
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      uploaded.attachment.storageKey,
      uploaded.attachment.storageKey,
      "2026-12-22T00:21:00.000Z",
      "PRE_COMMIT_INTENT",
    );
    await retryPendingBlobUnlinksWithIntent(
      deps,
      owner.workspaceId,
      "2026-12-22T00:22:00.000Z",
    );
    expect(deletedKeys).toEqual([]);
    expect(await localStore.head(uploaded.attachment.storageKey)).not.toBeNull();
    expect(await harness.instance.kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);
  });

  test("retryPendingBlobUnlinksWithIntent increments attempts when release fails and rejects non-quarantine paths", async () => {
    const harness = await createTestApp({ prefix: "inkade-unlink-retry-attempts-", inMemory: true });
    const root = makeAttachmentsRoot();
    const wsId = asWorkspaceId("ws_default");
    const key = `${wsId}/sha256/aa/retry.bin`;
    const absPath = join(root, key);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, new Uint8Array([1, 2, 3]));
    const deps = {
      kernel: harness.instance.kernel,
      blobStore: createLocalBlobObjectStore(root),
      attachmentsRoot: root,
      nowIso: () => "2026-12-22T00:00:00.000Z",
    };
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      wsId,
      key,
      key,
      "2026-12-22T00:00:00.000Z",
      "PRE_COMMIT_INTENT",
    );
    const spy = spyOn(blobWorkspaceLock, "quarantineAndUnlinkBlob").mockResolvedValueOnce({
      quarantinePath: ".quarantine/stuck-1",
      unlinked: false,
      errorCode: "EACCES",
    });
    try {
      await retryPendingBlobUnlinksWithIntent(deps, wsId, "2026-12-22T00:05:00.000Z");
    } finally {
      spy.mockRestore();
    }
    const pendingAfterFailure = await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId);
    expect(pendingAfterFailure).toHaveLength(1);
    expect(pendingAfterFailure[0]?.attempts).toBe(2);
    expect(pendingAfterFailure[0]?.quarantinePath).toBe(".quarantine/stuck-1");
    expect(pendingAfterFailure[0]?.lastErrorCode).toBe("EACCES");

    // A ledger row with a non-.quarantine path must never be passed to deleteObject.
    const badKey = `${wsId}/sha256/bb/bad.bin`;
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      wsId,
      badKey,
      "../outside.txt",
      "2026-12-22T00:00:00.000Z",
      "EIO",
    );
    const deletedKeys: string[] = [];
    const spyStore: BlobObjectStore = {
      driver: "local",
      putIfAbsent: (k, bytes, contentType) => deps.blobStore.putIfAbsent(k, bytes, contentType),
      getBytes: (k, max) => deps.blobStore.getBytes(k, max),
      openReadStream: (k, range) => deps.blobStore.openReadStream(k, range),
      head: (k) => deps.blobStore.head(k),
      deleteObject: async (k) => {
        deletedKeys.push(k);
        await deps.blobStore.deleteObject(k);
      },
    };
    await retryPendingBlobUnlinksWithIntent(
      { ...deps, blobStore: spyStore },
      wsId,
      "2026-12-22T00:10:00.000Z",
    );
    expect(deletedKeys).not.toContain("../outside.txt");
    const badPending = (await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId)).find(
      (entry) => entry.storageKey === badKey,
    );
    expect(badPending?.attempts).toBe(2);
    expect(badPending?.lastErrorCode).toBe("INVALID_QUARANTINE_PATH");
  });

  test("release and rollback paths use O(1) storageKey queries instead of workspace-wide list scans", async () => {
    const harness = await createTestApp({ prefix: "inkade-unlink-o1-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = blobWorkspaceLock.resolveAttachmentsRoot(harness.dataDir);
    const deps = {
      kernel: harness.instance.kernel,
      blobStore: createLocalBlobObjectStore(attachmentsRoot),
      attachmentsRoot,
      nowIso: () => "2026-12-23T00:00:00.000Z",
    };

    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "o1-draft.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("o1-draft-payload"),
    });
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      uploaded.attachment.storageKey,
      uploaded.attachment.storageKey,
      "2026-12-23T00:00:00.000Z",
      "PRE_COMMIT_INTENT",
    );

    const listAttachmentsSpy = spyOn(harness.instance.kernel.blob, "listAttachments");
    const listPendingSpy = spyOn(harness.instance.kernel.blob, "listPendingBlobUnlinks");
    const countLiveSpy = spyOn(harness.instance.kernel.blob, "countLiveAttachmentsByStorageKey");
    const listLiveByKeySpy = spyOn(harness.instance.kernel.blob, "listLiveAttachmentsByStorageKey");
    const listPendingByKeySpy = spyOn(
      harness.instance.kernel.blob,
      "listPendingBlobUnlinksByStorageKey",
    );
    try {
      // Empty attachmentIds selector must not scan live rows even when actorKey is provided.
      await deleteBlobsByStorageKeysOp(deps, [uploaded.attachment.storageKey], {
        attachmentIds: [],
        actorKey: uploaded.attachment.uploadedByActorKey ?? owner.actorId,
      });
      expect(listLiveByKeySpy).toHaveBeenCalledTimes(0);
      expect(countLiveSpy).toHaveBeenCalledTimes(1);
      expect(listPendingByKeySpy).toHaveBeenCalledTimes(1);

      // Re-record pre-commit intent, then delete the draft by exact attachmentId.
      await harness.instance.kernel.blob.recordPendingBlobUnlink(
        owner.workspaceId,
        uploaded.attachment.storageKey,
        uploaded.attachment.storageKey,
        "2026-12-23T00:01:00.000Z",
        "PRE_COMMIT_INTENT",
      );
      await deleteBlobsByStorageKeysOp(deps, [uploaded.attachment.storageKey], {
        attachmentIds: [uploaded.attachment.id],
      });
      expect(listLiveByKeySpy).toHaveBeenCalledTimes(1);
      expect(countLiveSpy).toHaveBeenCalledTimes(2);
      expect(listAttachmentsSpy).toHaveBeenCalledTimes(0);
      expect(listPendingSpy).toHaveBeenCalledTimes(0);
      expect(existsSync(join(attachmentsRoot, uploaded.attachment.storageKey))).toBe(false);
    } finally {
      listAttachmentsSpy.mockRestore();
      listPendingSpy.mockRestore();
      countLiveSpy.mockRestore();
      listLiveByKeySpy.mockRestore();
      listPendingByKeySpy.mockRestore();
    }

    expect(await harness.instance.kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);
  });

  test("preserves .quarantine rows when live, records errno vs fallback codes, and rethrows under retryPendingBlobUnlinksWithIntent", async () => {
    const harness = await createTestApp({ prefix: "inkade-unlink-mutants-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = blobWorkspaceLock.resolveAttachmentsRoot(harness.dataDir);
    const localStore = createLocalBlobObjectStore(attachmentsRoot);
    const localDeps = {
      kernel: harness.instance.kernel,
      blobStore: localStore,
      attachmentsRoot,
      nowIso: () => "2026-12-23T01:00:00.000Z",
    };

    // Live row with a .quarantine/* pending ledger entry must NOT be cancelled.
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "quar-live.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("quar-live-payload"),
    });
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      uploaded.attachment.storageKey,
      ".quarantine/keep-me",
      "2026-12-23T00:50:00.000Z",
      "EACCES",
    );
    await releaseBlobIfUnreferenced(localDeps, owner.workspaceId, uploaded.attachment.storageKey);
    const kept = await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(
      owner.workspaceId,
      uploaded.attachment.storageKey,
    );
    expect(kept).toHaveLength(1);
    expect(kept[0]?.quarantinePath).toBe(".quarantine/keep-me");

    // Local quarantineAndUnlinkBlob throws: test explicit errno, empty errno, and onFailure=rethrow.
    const wsId = asWorkspaceId("ws_default");
    const errKey = `${wsId}/sha256/cc/throw.bin`;
    const errSpy = spyOn(blobWorkspaceLock, "quarantineAndUnlinkBlob");
    try {
      errSpy.mockRejectedValueOnce(Object.assign(new Error("cross device"), { code: "EXDEV" }));
      await releaseBlobIfUnreferenced(localDeps, wsId, errKey);
      expect(
        (await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, errKey))[0]
          ?.lastErrorCode,
      ).toBe("EXDEV");

      errSpy.mockRejectedValueOnce(Object.assign(new Error("empty code"), { code: "" }));
      await releaseBlobIfUnreferenced(localDeps, wsId, errKey);
      expect(
        (await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, errKey))[0]
          ?.lastErrorCode,
      ).toBe("UNLINK_FAILED");

      // Under retryPendingBlobUnlinksWithIntent (onFailure: "rethrow"), throw increments attempts.
      errSpy.mockRejectedValueOnce(Object.assign(new Error("perm"), { code: "EPERM" }));
      await retryPendingBlobUnlinksWithIntent(localDeps, wsId, "2026-12-23T01:05:00.000Z");
      const afterLocalRetry =
        await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, errKey);
      expect(afterLocalRetry[0]?.attempts).toBe(2);
      expect(afterLocalRetry[0]?.lastErrorCode).toBe("EPERM");
    } finally {
      errSpy.mockRestore();
    }

    // Non-local deleteObject throw under retryPendingBlobUnlinksWithIntent rethrows and increments attempts.
    const s3Key = `${wsId}/sha256/dd/s3fail.bin`;
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      wsId,
      s3Key,
      s3Key,
      "2026-12-23T01:00:00.000Z",
      "PRE_COMMIT_INTENT",
    );
    const failingS3Store: BlobObjectStore = {
      driver: "s3",
      putIfAbsent: (k, bytes, contentType) => localStore.putIfAbsent(k, bytes, contentType),
      getBytes: (k, max) => localStore.getBytes(k, max),
      openReadStream: (k, range) => localStore.openReadStream(k, range),
      head: (k) => localStore.head(k),
      deleteObject: () => Promise.reject(Object.assign(new Error("s3 boom"), { code: "EIO" })),
    };
    await retryPendingBlobUnlinksWithIntent(
      { ...localDeps, blobStore: failingS3Store },
      wsId,
      "2026-12-23T01:10:00.000Z",
    );
    const afterS3Retry =
      await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, s3Key);
    expect(afterS3Retry[0]?.attempts).toBe(2);
    expect(afterS3Retry[0]?.lastErrorCode).toBe("EIO");
  });

  test("preserves existing .quarantine/* ledger entries, avoids clobbering with a second quarantine, and drains canonical on retry", async () => {
    const harness = await createTestApp({ prefix: "inkade-preserve-quarantine-", inMemory: true });
    const root = makeAttachmentsRoot();
    const wsId = asWorkspaceId("ws_default");
    const key = `${wsId}/sha256/ee/preserve.bin`;
    const canonicalAbs = join(root, key);
    mkdirSync(dirname(canonicalAbs), { recursive: true });
    writeFileSync(canonicalAbs, new Uint8Array([7, 8, 9]));
    const quarantinedPath = ".quarantine/1700000000000-old-gen";
    const quarantinedAbs = join(root, quarantinedPath);
    mkdirSync(dirname(quarantinedAbs), { recursive: true });
    writeFileSync(quarantinedAbs, new Uint8Array([1, 2, 3]));
    const localStore = createLocalBlobObjectStore(root);
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      wsId,
      key,
      quarantinedPath,
      "2026-12-23T00:00:00.000Z",
      "EACCES",
    );

    const selectiveStore: BlobObjectStore = {
      ...localStore,
      deleteObject: async (relativeKey) => {
        if (relativeKey === quarantinedPath) {
          throw Object.assign(new Error("quarantine locked"), { code: "EBUSY" });
        }
        return localStore.deleteObject(relativeKey);
      },
    };
    const deps = {
      kernel: harness.instance.kernel,
      blobStore: selectiveStore,
      attachmentsRoot: root,
      nowIso: () => "2026-12-23T00:05:00.000Z",
    };

    // P1-2-A: When .quarantine/A cannot unlink during a canonical release, canonical stays intact
    // (no .quarantine/B pile-up), .quarantine/A is detached into its own durable row, and canonical
    // is tracked under `key` as a canonical intent row so neither generation is ever lost.
    await releaseBlobIfUnreferenced(deps, wsId, key);
    expect(existsSync(canonicalAbs)).toBe(true);
    expect(existsSync(quarantinedAbs)).toBe(true);
    const detachedAfterRelease =
      await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, quarantinedPath);
    expect(detachedAfterRelease).toHaveLength(1);
    expect(detachedAfterRelease[0]?.quarantinePath).toBe(quarantinedPath);
    expect(detachedAfterRelease[0]?.lastErrorCode).toBe("EBUSY");
    const canonicalAfterRelease =
      await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, key);
    expect(canonicalAfterRelease).toHaveLength(1);
    expect(canonicalAfterRelease[0]?.quarantinePath).toBe(key);
    expect(canonicalAfterRelease[0]?.lastErrorCode).toBe("EBUSY");

    // P1-2-C: releaseBlobOnRollback catch detaches an existing .quarantine/* row into its own PK
    // while recording canonical intent on `key` rather than overwriting or losing either entry.
    const rollbackQuarantinePath = ".quarantine/1700000000001-rollback-gen";
    const rollbackQuarantineAbs = join(root, rollbackQuarantinePath);
    writeFileSync(rollbackQuarantineAbs, new Uint8Array([4, 5, 6]));
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      wsId,
      key,
      rollbackQuarantinePath,
      "2026-12-23T00:06:00.000Z",
      "EACCES",
    );
    const countSpy = spyOn(
      harness.instance.kernel.blob,
      "countLiveAttachmentsByStorageKey",
    ).mockRejectedValueOnce(Object.assign(new Error("db busy"), { code: "SQLITE_BUSY" }));
    try {
      await releaseBlobOnRollback(deps, wsId, key);
    } finally {
      countSpy.mockRestore();
    }
    const detachedRollback =
      await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(
        wsId,
        rollbackQuarantinePath,
      );
    expect(detachedRollback).toHaveLength(1);
    expect(detachedRollback[0]?.quarantinePath).toBe(rollbackQuarantinePath);
    expect(detachedRollback[0]?.lastErrorCode).toBe("SQLITE_BUSY");
    const canonicalAfterRollback =
      await harness.instance.kernel.blob.listPendingBlobUnlinksByStorageKey(wsId, key);
    expect(canonicalAfterRollback).toHaveLength(1);
    expect(canonicalAfterRollback[0]?.quarantinePath).toBe(key);
    expect(canonicalAfterRollback[0]?.lastErrorCode).toBe("SQLITE_BUSY");

    // P2-2: If retry deletes the detached .quarantine/* rows and then canonical release hits a DB
    // error before unlinking canonical, the canonical intent row stays tracked (no orphan window).
    const retryDbFailSpy = spyOn(
      harness.instance.kernel.blob,
      "countLiveAttachmentsByStorageKey",
    ).mockRejectedValueOnce(Object.assign(new Error("transient db err"), { code: "SQLITE_BUSY" }));
    try {
      await retryPendingBlobUnlinksWithIntent(
        { ...deps, blobStore: localStore },
        wsId,
        "2026-12-23T00:08:00.000Z",
      );
    } finally {
      retryDbFailSpy.mockRestore();
    }
    expect(existsSync(quarantinedAbs)).toBe(false);
    expect(existsSync(rollbackQuarantineAbs)).toBe(false);
    expect(existsSync(canonicalAbs)).toBe(true);
    const afterPartialRetry =
      await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId);
    expect(afterPartialRetry).toHaveLength(1);
    expect(afterPartialRetry[0]?.storageKey).toBe(key);
    expect(afterPartialRetry[0]?.quarantinePath).toBe(key);
    expect(afterPartialRetry[0]?.lastErrorCode).toBe("SQLITE_BUSY");

    // P1-2-B: Subsequent retry drains the waiting canonical file and clears the ledger.
    await retryPendingBlobUnlinksWithIntent(
      { ...deps, blobStore: localStore },
      wsId,
      "2026-12-23T00:10:00.000Z",
    );
    expect(existsSync(quarantinedAbs)).toBe(false);
    expect(existsSync(rollbackQuarantineAbs)).toBe(false);
    expect(existsSync(canonicalAbs)).toBe(false);
    expect(await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId)).toEqual([]);
  });
});
