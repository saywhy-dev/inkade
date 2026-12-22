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
  quarantineAndSyncPendingUnlink,
} from "./blob-unlink-ops.ts";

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
  test("quarantineAndSyncPendingUnlink records failed unlinks and clears pending entries on success", async () => {
    const harness = await createTestApp({ prefix: "inkade-unlink-sync-", inMemory: true });
    const root = makeAttachmentsRoot();
    const wsId = asWorkspaceId("ws_default");
    const key = `${wsId}/sha256/aa/file.bin`;
    const absPath = join(root, key);
    mkdirSync(dirname(absPath), { recursive: true });
    writeFileSync(absPath, new Uint8Array([1, 2, 3]));

    const spy = spyOn(blobWorkspaceLock, "quarantineAndUnlinkBlob").mockResolvedValueOnce({
      quarantinePath: ".quarantine/stuck-1",
      unlinked: false,
      errorCode: "EACCES",
    });
    try {
      await quarantineAndSyncPendingUnlink(
        harness.instance.kernel,
        root,
        wsId,
        key,
        "2026-12-22T00:00:00.000Z",
      );
      const pending = await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId);
      expect(pending).toHaveLength(1);
      expect(pending[0]?.storageKey).toBe(key);
      expect(pending[0]?.lastErrorCode).toBe("EACCES");
    } finally {
      spy.mockRestore();
    }

    await quarantineAndSyncPendingUnlink(
      harness.instance.kernel,
      root,
      wsId,
      key,
      "2026-12-22T00:05:00.000Z",
    );
    expect(existsSync(absPath)).toBe(false);
    expect(await harness.instance.kernel.blob.listPendingBlobUnlinks(wsId)).toEqual([]);
  });

  test("deleteBlobsByStorageKeysOp respects blank/duplicate keys, forceUnlink, actorKey draft ownership, and live rows", async () => {
    const harness = await createTestApp({ prefix: "inkade-delete-blobs-", inMemory: true });
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = blobWorkspaceLock.resolveAttachmentsRoot(harness.dataDir);
    const deps = {
      kernel: harness.instance.kernel,
      attachmentsRoot,
      nowIso: () => "2026-12-22T00:10:00.000Z",
    };

    // Blank keys and keys without workspace prefix are ignored safely.
    await deleteBlobsByStorageKeysOp(deps, ["", "   ", "/leading-slash"]);

    // forceUnlink quarantines and removes the physical file immediately.
    const forcedKey = `${owner.workspaceId}/sha256/bb/forced.bin`;
    const forcedPath = join(attachmentsRoot, forcedKey);
    mkdirSync(dirname(forcedPath), { recursive: true });
    writeFileSync(forcedPath, new Uint8Array([9, 8, 7]));
    await deleteBlobsByStorageKeysOp(deps, [forcedKey, forcedKey], { forceUnlink: true });
    expect(existsSync(forcedPath)).toBe(false);

    // Upload a draft attachment owned by the caller, then delete it via matching actorKey.
    const uploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "draft.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("draft-unlink-payload"),
    });
    const draftPath = join(attachmentsRoot, uploaded.attachment.storageKey);
    expect(existsSync(draftPath)).toBe(true);

    // Non-matching actorKey keeps both row and file alive and cancels pre-commit intent entries.
    await harness.instance.kernel.blob.recordPendingBlobUnlink(
      owner.workspaceId,
      uploaded.attachment.storageKey,
      uploaded.attachment.storageKey,
      "2026-12-22T00:00:00.000Z",
      "PRE_COMMIT_INTENT",
    );
    await deleteBlobsByStorageKeysOp(deps, [uploaded.attachment.storageKey], {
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

    // Upload a second distinct draft and tombstone it so storageKey and deletedAt filters are both exercised.
    const otherUploaded = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "other.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("other-distinct-payload"),
    });
    const tombstoned = await harness.instance.services.attachment.uploadAttachment(owner, {
      filename: "tombstoned.txt",
      mimeType: "text/plain",
      bytes: new TextEncoder().encode("draft-unlink-payload"),
    });
    await harness.instance.kernel.blob.deleteAttachment(owner.workspaceId, tombstoned.attachment.id);
    expect(otherUploaded.attachment.storageKey).not.toBe(uploaded.attachment.storageKey);

    // Matching actorKey tombstones the still-draft row and unlinks the physical file.
    await deleteBlobsByStorageKeysOp(deps, [uploaded.attachment.storageKey], {
      actorKey: uploaded.attachment.uploadedByActorKey ?? owner.actorId,
    });
    expect(existsSync(draftPath)).toBe(false);
    expect(
      existsSync(join(attachmentsRoot, otherUploaded.attachment.storageKey)),
    ).toBe(true);
    expect(
      await harness.instance.kernel.blob.getAttachmentById(
        owner.workspaceId,
        otherUploaded.attachment.id,
      ),
    ).not.toBeNull();
    expect(
      await harness.instance.kernel.blob.getAttachmentById(
        owner.workspaceId,
        uploaded.attachment.id,
      ),
    ).toBeNull();
  });
});
