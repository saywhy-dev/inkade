import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asAttachmentId,
  asSpaceId,
  InkadeError,
  type EntityAttachmentRecord,
  type Space,
  type TokenScope,
} from "@inkade/core";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import type { Principal } from "../types.ts";
import {
  assertCanBindExistingAttachment,
  canReadCoverBlobHost,
  canReadEntityAttachmentBinding,
  purgeDocumentAttachmentFts,
} from "./attachment-binding-auth.ts";

afterEach(cleanupAllTestServers);
registerAutoCleanup();

function tokenPrincipal(
  workspaceId: Principal["workspaceId"],
  scope: Partial<TokenScope>,
): Principal {
  const tokenId = asApiTokenId("tok_attachment_binding");
  return {
    kind: "token",
    tokenId,
    tokenName: "attachment-binding",
    workspaceId,
    scope: {
      permission: "read",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
      ...scope,
    },
    actorType: "agent",
    actorId: tokenId,
  };
}

function agentWriterPrincipal(workspaceId: Principal["workspaceId"]): Principal {
  const tokenId = asApiTokenId("tok_attachment_binding_writer");
  return {
    kind: "token",
    tokenId,
    tokenName: "attachment-binding-writer",
    workspaceId,
    scope: {
      permission: "write",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      denyHardDelete: true,
    },
    actorType: "agent",
    actorId: tokenId,
  };
}

async function expectNotFound(promise: Promise<unknown>): Promise<void> {
  const error = await promise.then(
    () => null,
    (err: unknown) => err,
  );
  expect(error).toBeInstanceOf(InkadeError);
  expect((error as InkadeError).code).toBe("NOT_FOUND");
}

describe("attachment binding authorization", () => {
  test("deleted bindings, inline comment refs, and deleted comments fail closed", async () => {
    const harness = await createTestApp({ prefix: "inkade-binding-auth-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const doc = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Binding auth doc",
      contentMarkdown: "body",
    });
    const inboxDoc = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_inbox"),
      kind: "article",
      title: "Inbox doc",
      contentMarkdown: "body",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "binding.png",
      mimeType: "image/png",
      bytes: new Uint8Array([1, 2, 3]),
    });
    const blobId = uploaded.attachment.id;
    await kernel.blob.bindObjectBlob(owner.workspaceId, {
      objectType: "document",
      objectId: doc.id,
      blobId,
      role: "inline",
      source: "inline_ref",
    });
    const binding = (await kernel.blob.listBindingsForAttachment(owner.workspaceId, blobId))[0]!;

    expect(await canReadEntityAttachmentBinding(kernel, owner, binding, spaces)).toBe(true);
    const restricted = tokenPrincipal(owner.workspaceId, { spaceIds: [asSpaceId("spc_inbox")] });
    expect(await canReadEntityAttachmentBinding(kernel, restricted, binding, spaces)).toBe(false);

    await kernel.blob.unbindObjectBlobs(owner.workspaceId, "document", doc.id, { blobId });
    const deletedBinding = (
      await kernel.blob.listBindingsForAttachment(owner.workspaceId, blobId, {
        includeDeleted: true,
      })
    )[0]!;
    expect(await canReadEntityAttachmentBinding(kernel, owner, deletedBinding, spaces)).toBe(false);
    expect(
      await canReadEntityAttachmentBinding(kernel, owner, deletedBinding, spaces, {
        allowDeletedBinding: true,
      }),
    ).toBe(true);

    const comment = await services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: doc.id,
      bodyMarkdown: "Comment on binding doc",
    });
    const commentBinding: EntityAttachmentRecord = {
      ...binding,
      entityType: "entity_comment",
      entityId: comment.id,
    };
    expect(await canReadEntityAttachmentBinding(kernel, owner, commentBinding, spaces)).toBe(true);

    const inboxComment = await services.entityComment.createComment(owner, {
      targetType: "document",
      targetId: inboxDoc.id,
      bodyMarkdown: "Comment on inbox doc",
    });
    await kernel.blob.bindObjectBlob(owner.workspaceId, {
      objectType: "document",
      objectId: doc.id,
      blobId,
      role: "inline",
      source: "inline_ref",
      sourceRefId: inboxComment.id,
    });
    const inboxObjectRow = (
      await kernel.blob.listObjectBlobs(owner.workspaceId, "document", doc.id, {
        sourceRefId: inboxComment.id,
      })
    )[0]!;
    const inboxRefBinding = (
      await kernel.blob.listBindingsForAttachment(owner.workspaceId, blobId)
    ).find((row) => row.id === inboxObjectRow.id)!;
    const researchReader = tokenPrincipal(owner.workspaceId, { spaceIds: [asSpaceId("spc_research")] });
    expect(
      await canReadEntityAttachmentBinding(kernel, researchReader, inboxRefBinding, spaces),
    ).toBe(false);
    expect(await canReadEntityAttachmentBinding(kernel, owner, inboxRefBinding, spaces)).toBe(true);

    await kernel.object.deleteComment(owner.workspaceId, inboxComment.id);
    expect(await canReadEntityAttachmentBinding(kernel, owner, inboxRefBinding, spaces)).toBe(false);
    await kernel.object.deleteComment(owner.workspaceId, comment.id);
    expect(await canReadEntityAttachmentBinding(kernel, owner, commentBinding, spaces)).toBe(false);

    const agentComment = await services.entityComment.createComment(
      agentWriterPrincipal(owner.workspaceId),
      {
        targetType: "document",
        targetId: doc.id,
        bodyMarkdown: "Agent comment",
      },
    );
    await kernel.blob.bindObjectBlob(owner.workspaceId, {
      objectType: "document",
      objectId: doc.id,
      blobId,
      role: "inline",
      source: "inline_ref",
      sourceRefId: agentComment.id,
    });
    const agentObjectRow = (
      await kernel.blob.listObjectBlobs(owner.workspaceId, "document", doc.id, {
        sourceRefId: agentComment.id,
      })
    )[0]!;
    const agentRefBinding = (
      await kernel.blob.listBindingsForAttachment(owner.workspaceId, blobId)
    ).find((row) => row.id === agentObjectRow.id)!;
    const ownerTierReader = tokenPrincipal(owner.workspaceId, {
      spaceIds: [asSpaceId("spc_research")],
      allowedTrustTiers: ["owner_authored"],
    });
    expect(
      await canReadEntityAttachmentBinding(kernel, ownerTierReader, agentRefBinding, spaces),
    ).toBe(false);
  });

  test("binding an existing attachment requires a readable binding or the uploader actor", async () => {
    const harness = await createTestApp({ prefix: "inkade-binding-auth-2-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    const doc = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Bind existing doc",
      contentMarkdown: "body",
    });
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "existing.png",
      mimeType: "image/png",
      bytes: new Uint8Array([4, 5, 6]),
    });
    const blobId = uploaded.attachment.id;
    await kernel.blob.bindObjectBlob(owner.workspaceId, {
      objectType: "document",
      objectId: doc.id,
      blobId,
      role: "primary",
      source: "explicit",
    });
    const binding = (await kernel.blob.listBindingsForAttachment(owner.workspaceId, blobId))[0]!;

    const reader = tokenPrincipal(owner.workspaceId, { spaceIds: [asSpaceId("spc_research")] });
    await assertCanBindExistingAttachment(kernel, reader, uploaded.attachment, spaces);
    const outsider = tokenPrincipal(owner.workspaceId, { spaceIds: [asSpaceId("spc_inbox")] });
    await expectNotFound(
      assertCanBindExistingAttachment(kernel, outsider, uploaded.attachment, spaces),
    );

    await kernel.blob.unbindObjectBlobs(owner.workspaceId, "document", doc.id, { blobId });
    expect(binding.deletedAt).toBeNull();
    await assertCanBindExistingAttachment(kernel, reader, uploaded.attachment, spaces);

    const readerTokenId = reader.kind === "token" ? reader.tokenId : asApiTokenId("tok_none");
    await kernel.blob.createAttachment(owner.workspaceId, {
      id: asAttachmentId("att_token_owned"),
      mimeType: "image/png",
      byteSize: 3,
      sha256: "sha_token_owned",
      storageKey: "blobs/att_token_owned.png",
      filename: "token-owned.png",
      uploadedByActorKey: `token:${readerTokenId}`,
      draftLeaseExpiresAt: null,
    });
    const tokenOwnedRecord = await kernel.blob.getAttachmentById(
      owner.workspaceId,
      asAttachmentId("att_token_owned"),
    );
    if (!tokenOwnedRecord) throw new Error("token-owned attachment must exist");
    await assertCanBindExistingAttachment(kernel, reader, tokenOwnedRecord, spaces);

    const strangeRecord = {
      ...tokenOwnedRecord,
      uploadedByActorKey: "token:tok_someone_else",
    };
    await expectNotFound(
      assertCanBindExistingAttachment(kernel, reader, strangeRecord, spaces),
    );

    const unowned = await kernel.blob.createAttachment(owner.workspaceId, {
      id: asAttachmentId("att_unowned"),
      mimeType: "image/png",
      byteSize: 3,
      sha256: "sha_unowned",
      storageKey: "blobs/att_unowned.png",
      filename: "unowned.png",
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
    });
    await expectNotFound(assertCanBindExistingAttachment(kernel, reader, unowned, spaces));
  });

  test("P1-4: standalone cover_blob_id grants read/list/rebind only within host object scope", async () => {
    const harness = await createTestApp({ prefix: "inkade-binding-cover-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const spaces: readonly Space[] = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    await kernel.object.createObjectType(owner.workspaceId, {
      typeId: "custom:cover_scope_asset",
      name: "Cover scope asset",
      pluralName: "Cover scope assets",
      capabilities: ["scope", "attachments", "trustTier"],
    });

    const coverBytes = new Uint8Array([7, 8, 9, 10]);
    const uploaded = await services.attachment.uploadAttachment(owner, {
      filename: "cover-only.png",
      mimeType: "image/png",
      bytes: coverBytes,
    });
    const researchObj = await services.objects.createObject(owner, {
      typeId: "custom:cover_scope_asset",
      spaceId: asSpaceId("spc_research"),
      title: "Research cover object",
      coverBlobId: uploaded.attachment.id,
      trustTier: "owner_authored",
    });

    const researchReader = tokenPrincipal(owner.workspaceId, {
      spaceIds: [asSpaceId("spc_research")],
      allowedTrustTiers: ["owner_authored"],
    });
    const inboxReader = tokenPrincipal(owner.workspaceId, {
      spaceIds: [asSpaceId("spc_inbox")],
    });
    const noAttachmentMetaReader = tokenPrincipal(owner.workspaceId, {
      spaceIds: [asSpaceId("spc_research")],
      allowedEntityTypes: ["custom:cover_scope_asset"],
    });

    expect(await canReadCoverBlobHost(kernel, researchReader, uploaded.attachment.id, spaces)).toBe(true);
    expect(await canReadCoverBlobHost(kernel, inboxReader, uploaded.attachment.id, spaces)).toBe(false);
    expect(
      await canReadCoverBlobHost(kernel, noAttachmentMetaReader, uploaded.attachment.id, spaces),
    ).toBe(false);

    const fetched = await services.attachment.getAttachment(researchReader, uploaded.attachment.id);
    expect(fetched.id).toBe(uploaded.attachment.id);
    const listed = await services.attachment.listAttachments(researchReader);
    expect(listed.some((item) => item.id === uploaded.attachment.id)).toBe(true);
    await assertCanBindExistingAttachment(kernel, researchReader, uploaded.attachment, spaces);

    await expectNotFound(services.attachment.getAttachment(inboxReader, uploaded.attachment.id));
    await expectNotFound(
      services.attachment.getAttachment(noAttachmentMetaReader, uploaded.attachment.id),
    );

    // Trashing the host object revokes cover-host readability for non-admins.
    await services.objects.trashObject(owner, researchObj.id);
    expect(await canReadCoverBlobHost(kernel, researchReader, uploaded.attachment.id, spaces)).toBe(false);
    await expectNotFound(services.attachment.getAttachment(researchReader, uploaded.attachment.id));

    // Built-in entity hosts (e.g. document) also authorize cover_blob_id reads within scope.
    const docHost = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Built-in cover doc",
      contentMarkdown: "body",
    });
    const docCover = await services.attachment.uploadAttachment(owner, {
      filename: "doc-cover.png",
      mimeType: "image/png",
      bytes: new Uint8Array([11, 12, 13]),
    });
    kernel.sqlite
      .query("UPDATE objects SET cover_blob_id = ? WHERE id = ?")
      .run(docCover.attachment.id, docHost.id);
    expect(await canReadCoverBlobHost(kernel, researchReader, docCover.attachment.id, spaces)).toBe(true);
    expect(await canReadCoverBlobHost(kernel, inboxReader, docCover.attachment.id, spaces)).toBe(false);
    expect(
      await canReadCoverBlobHost(kernel, noAttachmentMetaReader, docCover.attachment.id, spaces),
    ).toBe(false);
  });

  test("purgeDocumentAttachmentFts removes only the unbound document FTS entries while sibling doc bindings remain", async () => {
    const harness = await createTestApp({ prefix: "inkade-binding-fts-purge-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const docA = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Purge FTS doc A",
      contentMarkdown: "body A",
    });
    const docB = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Keep FTS doc B",
      contentMarkdown: "body B",
    });
    const shared = await services.attachment.uploadAttachment(owner, {
      filename: "shared.pdf",
      mimeType: "application/pdf",
      bytes: new Uint8Array([1, 2, 3, 4]),
    });
    const blobId = shared.attachment.id;
    await kernel.blob.bindObjectBlob(owner.workspaceId, {
      objectType: "document",
      objectId: docA.id,
      blobId,
      role: "inline",
      source: "explicit",
    });
    await kernel.blob.bindObjectBlob(owner.workspaceId, {
      objectType: "document",
      objectId: docB.id,
      blobId,
      role: "inline",
      source: "explicit",
    });
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:${blobId}:${docA.id}`,
      workspaceId: owner.workspaceId,
      entityType: "document",
      entitySubtype: docA.kind,
      entityId: docA.id,
      scopeRootId: docA.id,
      spaceId: docA.spaceId,
      trustTier: docA.trustTier,
      trashedAt: null,
      updatedAt: docA.updatedAt,
      title: `${docA.title} (shared.pdf)`,
      body: "uniquePurgeDocANeedle991",
    });
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:${blobId}:${docB.id}`,
      workspaceId: owner.workspaceId,
      entityType: "document",
      entitySubtype: docB.kind,
      entityId: docB.id,
      scopeRootId: docB.id,
      spaceId: docB.spaceId,
      trustTier: docB.trustTier,
      trashedAt: null,
      updatedAt: docB.updatedAt,
      title: `${docB.title} (shared.pdf)`,
      body: "uniqueKeepDocBNeedle992",
    });

    await purgeDocumentAttachmentFts(kernel, owner.workspaceId, blobId, "document", docA.id);
    expect(await kernel.searchRag.searchFts(owner.workspaceId, "uniquePurgeDocANeedle991")).toHaveLength(1);

    await kernel.blob.unbindObjectBlobs(owner.workspaceId, "document", docA.id, { blobId });
    await purgeDocumentAttachmentFts(kernel, owner.workspaceId, blobId, "document", docA.id);
    expect(await kernel.searchRag.searchFts(owner.workspaceId, "uniquePurgeDocANeedle991")).toHaveLength(0);
    expect(await kernel.searchRag.searchFts(owner.workspaceId, "uniqueKeepDocBNeedle992")).toHaveLength(1);
  });
});
