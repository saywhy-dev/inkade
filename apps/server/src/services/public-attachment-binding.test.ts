import { afterEach, describe, expect, test } from "bun:test";
import { asSpaceId, InkadeError } from "@inkade/core";
import {
  cleanupAllTestServers,
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { assertActivePublicAttachmentBinding } from "./public-attachment-binding.ts";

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

describe("public attachment binding authorization", () => {
  test("allows document assets, direct bindings, and live outline node bindings only", async () => {
    const harness = await createTestApp({ prefix: "inkade-public-binding-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const ws = owner.workspaceId;
    const doc = await services.document.createDocument(owner, {
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: "Public binding doc",
      contentMarkdown: "body",
    });
    const upload = async (filename: string, bytes: Uint8Array) =>
      (await services.attachment.uploadAttachment(owner, {
        filename,
        mimeType: "application/pdf",
        bytes,
      })).attachment.id;

    const assetBlob = await upload("asset.pdf", new Uint8Array([1]));
    await kernel.blob.createDocumentAsset(ws, {
      attachmentId: assetBlob,
      companionDocumentId: doc.id,
      assetKind: "pdf",
    });
    await assertActivePublicAttachmentBinding(kernel, ws, doc.id, assetBlob);

    const directBlob = await upload("direct.pdf", new Uint8Array([2]));
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "document",
      objectId: doc.id,
      blobId: directBlob,
      role: "inline",
      source: "inline_ref",
    });
    await assertActivePublicAttachmentBinding(kernel, ws, doc.id, directBlob);

    const node = await kernel.proseTree.createOutlineNode(ws, {
      documentId: doc.id,
      contentMarkdown: "node",
      checked: false,
    });
    const nodeBlob = await upload("node.pdf", new Uint8Array([3]));
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "outline_node",
      objectId: node.id,
      blobId: nodeBlob,
      role: "inline",
      source: "inline_ref",
    });
    await assertActivePublicAttachmentBinding(kernel, ws, doc.id, nodeBlob);

    const commentBlob = await upload("comment.pdf", new Uint8Array([4]));
    await kernel.blob.bindObjectBlob(ws, {
      objectType: "document",
      objectId: doc.id,
      blobId: commentBlob,
      role: "inline",
      source: "inline_ref",
      sourceRefId: "cmt_public_denied",
    });
    await expectNotFound(assertActivePublicAttachmentBinding(kernel, ws, doc.id, commentBlob));

    const unboundBlob = await upload("unbound.pdf", new Uint8Array([5]));
    await expectNotFound(assertActivePublicAttachmentBinding(kernel, ws, doc.id, unboundBlob));
  });
});
