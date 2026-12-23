import { afterEach, describe, expect, test } from "bun:test";
import { asAttachmentId, asSpaceId, InkadeError } from "@inkade/core";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import {
  applyInlineBlobRefs,
  assertAuthorizedCoverBlob,
  prepareInlineBlobRefs,
  prepareRestoreBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "./inline-blob-refs.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

async function expectNotFound(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(InkadeError);
  expect((error as InkadeError).code).toBe("NOT_FOUND");
}

describe("inline blob ref preparation", () => {
  test("tracks blob markers across explicit ids, current text, and previous text", async () => {
    const harness = await createTestApp({ prefix: "inkade-inline-prepare-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces = await kernel.getCachedWorkspaceSpaces(ws);
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "inline.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2]),
    });
    const blobId = uploaded.attachment.id;

    const empty = await prepareInlineBlobRefs(kernel, owner, [], spaces);
    expect(empty).toEqual({ authorizedBlobIds: [], hasBlobMarker: false });

    const explicit = await prepareInlineBlobRefs(kernel, owner, [], spaces, [blobId]);
    expect(explicit.hasBlobMarker).toBe(true);
    expect(explicit.authorizedBlobIds).toEqual([blobId]);

    const textMarker = await prepareInlineBlobRefs(
      kernel,
      owner,
      [`attachment:${blobId}`],
      spaces,
    );
    expect(textMarker.hasBlobMarker).toBe(true);
    expect(textMarker.authorizedBlobIds).toEqual([blobId]);

    const previousOnly = await prepareInlineBlobRefs(
      kernel,
      owner,
      ["no blob references here"],
      spaces,
      [],
      [`old attachment:${blobId}`],
    );
    expect(previousOnly.hasBlobMarker).toBe(true);
    expect(previousOnly.authorizedBlobIds).toEqual([]);

    const unrelatedPrevious = await prepareInlineBlobRefs(
      kernel,
      owner,
      ["still nothing"],
      spaces,
      [],
      ["plain previous text"],
    );
    expect(unrelatedPrevious).toEqual({ authorizedBlobIds: [], hasBlobMarker: false });

    const missing = await prepareInlineBlobRefs(
      kernel,
      owner,
      ["attachment:att_missing_inline_ref"],
      spaces,
    );
    expect(missing.hasBlobMarker).toBe(true);
    expect(missing.authorizedBlobIds).toEqual([]);
  });

  test("cover blobs fail closed while restore preflight clears tombstoned covers", async () => {
    const harness = await createTestApp({ prefix: "inkade-inline-cover-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces = await kernel.getCachedWorkspaceSpaces(ws);
    const upload = async (filename: string) =>
      (await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "image/png",
        bytes: new Uint8Array([1, 2, 3]),
      })).attachment.id;

    const liveCover = await upload("cover-live.png");
    await assertAuthorizedCoverBlob(kernel, owner, null, spaces);
    await assertAuthorizedCoverBlob(kernel, owner, undefined, spaces);
    await assertAuthorizedCoverBlob(kernel, owner, liveCover, spaces);
    await expectNotFound(
      assertAuthorizedCoverBlob(kernel, owner, asAttachmentId("att_missing_cover"), spaces),
    );
    const deletedCover = await upload("cover-deleted.png");
    await kernel.blob.deleteAttachment(ws, deletedCover);
    await expectNotFound(assertAuthorizedCoverBlob(kernel, owner, deletedCover, spaces));

    await kernel.object.createObjectType(ws, {
      typeId: "custom:cover_host",
      name: "Cover host",
      pluralName: "Cover hosts",
      capabilities: ["attachments"],
    });
    const liveHost = await kernel.object.createObject(ws, {
      typeId: "custom:cover_host",
      title: "Live cover host",
      spaceId: asSpaceId("spc_research"),
      coverBlobId: liveCover,
    });
    const liveRestore = await prepareRestoreBlobRefs(kernel, owner, liveHost.id, []);
    expect(liveRestore.coverBlobId).toBe(liveCover);

    const tombstonedHost = await kernel.object.createObject(ws, {
      typeId: "custom:cover_host",
      title: "Tombstoned cover host",
      spaceId: asSpaceId("spc_research"),
      coverBlobId: await upload("cover-tombstone.png"),
    });
    const tombstonedCover = tombstonedHost.coverBlobId;
    if (!tombstonedCover) throw new Error("expected cover blob");
    await kernel.blob.deleteAttachment(ws, tombstonedCover);
    kernel.sqlite
      .query("UPDATE objects SET cover_blob_id = ? WHERE id = ?")
      .run(tombstonedCover, tombstonedHost.id);
    const cleared = await prepareRestoreBlobRefs(kernel, owner, tombstonedHost.id, []);
    expect(cleared.coverBlobId).toBeNull();
    const stored = await kernel.object.getObjectById(ws, tombstonedHost.id);
    expect(stored?.coverBlobId).toBeNull();
  });

  test("reconcile re-verifies liveness and forwards role, space, and source ref", async () => {
    const harness = await createTestApp({ prefix: "inkade-inline-reconcile-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces = await kernel.getCachedWorkspaceSpaces(ws);
    const upload = async (filename: string) =>
      (await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "image/png",
        bytes: new Uint8Array([9, 8, 7]),
      })).attachment.id;
    await kernel.object.createObjectType(ws, {
      typeId: "custom:inline_host",
      name: "Inline host",
      pluralName: "Inline hosts",
      capabilities: ["attachments"],
    });
    const host = await kernel.object.createObject(ws, {
      typeId: "custom:inline_host",
      title: "Inline host",
      spaceId: asSpaceId("spc_research"),
    });

    const liveBlob = await upload("live-inline.png");
    const prepared = await prepareInlineBlobRefs(kernel, owner, [], spaces, [liveBlob]);
    await applyInlineBlobRefs(kernel, {
      workspaceId: ws,
      objectType: "custom:inline_host",
      objectId: host.id,
      prepared,
      sourceRefId: "cmt_inline_host",
      role: "primary",
      spaceId: asSpaceId("spc_research"),
    });
    const boundByRef = await kernel.blob.listObjectBlobs(ws, "custom:inline_host", host.id, {
      sourceRefId: "cmt_inline_host",
    });
    expect(boundByRef).toHaveLength(1);
    expect(boundByRef[0]?.role).toBe("primary");
    expect(boundByRef[0]?.blobId).toBe(liveBlob);

    const deletedBlob = await upload("deleted-inline.png");
    const deletedPrepared = await prepareInlineBlobRefs(kernel, owner, [], spaces, [deletedBlob]);
    await kernel.blob.deleteAttachment(ws, deletedBlob);
    await reconcileInlineBlobRefsInTx(kernel, {
      workspaceId: ws,
      objectType: "custom:inline_host",
      objectId: host.id,
      prepared: deletedPrepared,
      sourceRefId: "cmt_inline_deleted",
    });
    const boundDeleted = await kernel.blob.listObjectBlobs(ws, "custom:inline_host", host.id, {
      sourceRefId: "cmt_inline_deleted",
    });
    expect(boundDeleted).toHaveLength(0);

    const noMarker = await prepareInlineBlobRefs(kernel, owner, ["nothing"], spaces);
    await applyInlineBlobRefs(kernel, {
      workspaceId: ws,
      objectType: "custom:inline_host",
      objectId: host.id,
      prepared: noMarker,
    });
    const afterNoMarker = await kernel.blob.listObjectBlobs(ws, "custom:inline_host", host.id);
    expect(afterNoMarker).toHaveLength(1);
  });

  test("prepare rethrows infrastructure errors and leaves existing inline bindings untouched", async () => {
    const harness = await createTestApp({ prefix: "inkade-inline-infra-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const spaces = await kernel.getCachedWorkspaceSpaces(ws);
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "infra.png",
      mimeType: "image/png",
      bytes: new Uint8Array([4, 5, 6]),
    });
    const blobId = uploaded.attachment.id;
    await kernel.object.createObjectType(ws, {
      typeId: "custom:inline_infra_host",
      name: "Inline infra host",
      pluralName: "Inline infra hosts",
      capabilities: ["attachments"],
    });
    const host = await kernel.object.createObject(ws, {
      typeId: "custom:inline_infra_host",
      title: "Inline infra host",
      spaceId: asSpaceId("spc_research"),
    });
    const prepared = await prepareInlineBlobRefs(kernel, owner, [], spaces, [blobId]);
    await applyInlineBlobRefs(kernel, {
      workspaceId: ws,
      objectType: "custom:inline_infra_host",
      objectId: host.id,
      prepared,
      sourceRefId: "cmt_infra_host",
    });
    const originalGetAttachment = kernel.blob.getAttachmentById.bind(kernel.blob);
    kernel.blob.getAttachmentById = async (workspaceId, attachmentId, options) => {
      if (attachmentId === blobId) throw new Error("simulated database failure");
      return originalGetAttachment(workspaceId, attachmentId, options);
    };
    try {
      let caught: unknown = null;
      try {
        await prepareInlineBlobRefs(kernel, owner, [`attachment:${blobId}`], spaces);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(Error);
      expect((caught as Error).message).toBe("simulated database failure");
    } finally {
      kernel.blob.getAttachmentById = originalGetAttachment;
    }
    const stillBound = await kernel.blob.listObjectBlobs(ws, "custom:inline_infra_host", host.id, {
      sourceRefId: "cmt_infra_host",
    });
    expect(stillBound.map((binding) => binding.blobId)).toEqual([blobId]);
  });
});
