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
});
