import { InkadeError, type AttachmentId, type DocumentId, type WorkspaceId } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";

/**
 * Public share/site attachment authorization (D5): a blob is downloadable only through a real,
 * active semantic binding on the published document, one of its active outline nodes, or a
 * `document_assets` row attached to the document. Comment inline text and forged Markdown strings
 * never grant access, and comment `source_ref_id` rows are explicitly excluded.
 */
export async function assertActivePublicAttachmentBinding(
  kernel: Pick<InkadeDbKernel, "blob" | "proseTree">,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  attachmentId: AttachmentId,
): Promise<void> {
  const deny = (): InkadeError =>
    new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);

  const asset = await kernel.blob.getDocumentAssetByDocumentId(workspaceId, documentId);
  if (asset?.attachmentId === attachmentId) return;

  const direct = await kernel.blob.listObjectBlobs(workspaceId, "document", documentId, {
    sourceRefId: "",
  });
  if (direct.some((binding) => binding.blobId === attachmentId)) return;

  const nodes = await kernel.proseTree.listOutlineNodes(documentId);
  for (const node of nodes) {
    if (node.deletedAt !== null) continue;
    const bound = await kernel.blob.listObjectBlobs(workspaceId, "outline_node", node.id, {
      sourceRefId: "",
    });
    if (bound.some((binding) => binding.blobId === attachmentId)) return;
  }
  throw deny();
}
