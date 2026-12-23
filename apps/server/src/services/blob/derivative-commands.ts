import {
  asDocumentId,
  asOutlineNodeId,
  asTaskId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  type AttachmentId,
  type DocumentId,
  type ObjectBlobRecord,
  type WorkspaceId,
  BLOB_DERIVATIVE_KINDS,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { defineCommand } from "../../application/command-contract.ts";
import { resolveOutlineNodeDocumentId } from "../scope-guard.ts";
import type { BlobDerivativePayload } from "./processor-types.ts";

export type IndexBoundObjectsKernel = Pick<
  InkadeDbKernel,
  "blob" | "proseTree" | "work" | "object" | "searchRag"
>;

export interface PersistBlobDerivativesInput {
  readonly workspaceId: WorkspaceId;
  readonly blobId: AttachmentId;
  readonly derivatives: readonly BlobDerivativePayload[];
  readonly indexText?: string | undefined;
  readonly failureErrorCode?: BlobDerivativePayload["errorCode"] | undefined;
}

/**
 * Decodes an `extracted_text` derivative payload whether it was persisted as a JSON string
 * literal (`JSON.stringify(text)`) by a blob processor or as raw plain text by an older caller.
 */
export function decodeExtractedTextPayload(raw: string | null | undefined): string | null {
  if (typeof raw !== "string") return null;
  if (raw.startsWith('"') && raw.endsWith('"')) {
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed === "string") return parsed;
    } catch {
      // intentional-fallback: plain text that starts and ends with quotes remains literal.
    }
  }
  return raw;
}

async function indexSingleBoundTarget(
  kernel: IndexBoundObjectsKernel,
  workspaceId: WorkspaceId,
  blobId: AttachmentId,
  binding: Pick<ObjectBlobRecord, "objectType" | "objectId" | "sourceRefId">,
  text: string,
  updatedAt: string,
): Promise<void> {
  // Comment inline refs are permission-gated separately and must not escalate parent FTS.
  if (binding.sourceRefId) return;
  if (binding.objectType === CORE_ENTITY_TYPES.byKey.Document) {
    const doc = await kernel.proseTree.getDocumentById(
      workspaceId,
      asDocumentId(binding.objectId),
    );
    if (!doc || doc.trashedAt !== null || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return;
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:${blobId}:${doc.id}`,
      workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: doc.kind,
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: doc.trashedAt,
      updatedAt,
      title: doc.title,
      body: text,
    });
    return;
  }
  if (binding.objectType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    const documentId = await resolveOutlineNodeDocumentId(
      kernel,
      workspaceId,
      asOutlineNodeId(binding.objectId),
    );
    const doc = await kernel.proseTree.getDocumentById(workspaceId, documentId);
    if (!doc || doc.trashedAt !== null || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return;
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:${blobId}:${binding.objectId}`,
      workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entitySubtype: doc.kind,
      entityId: binding.objectId,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: doc.trashedAt,
      updatedAt,
      title: doc.title,
      body: text,
    });
    return;
  }
  if (binding.objectType === CORE_ENTITY_TYPES.byKey.Task) {
    const task = await kernel.work.getTaskById(workspaceId, asTaskId(binding.objectId));
    if (!task || task.trashedAt !== null) return;
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:${blobId}:${task.id}`,
      workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      entityId: task.id,
      scopeRootId: task.id,
      spaceId: task.spaceId,
      trustTier: task.trustTier,
      trashedAt: task.trashedAt,
      updatedAt,
      title: task.title,
      body: text,
    });
    return;
  }
  const object = await kernel.object.getObjectById(workspaceId, binding.objectId);
  if (
    !object ||
    object.trashedAt !== null ||
    object.deletedAt !== null ||
    object.visibility !== DOCUMENT_VISIBILITIES.byKey.User ||
    !object.spaceId
  ) {
    return;
  }
  const type = await kernel.object.getObjectType(workspaceId, object.typeId);
  if (!type?.capabilities.includes("search")) return;
  await kernel.searchRag.upsertSearchIndexAndFts({
    entityKey: `att:${blobId}:${object.id}`,
    workspaceId,
    entityType: object.typeId,
    entitySubtype: object.typeId,
    entityId: object.id,
    scopeRootId: object.id,
    spaceId: object.spaceId,
    trustTier: object.trustTier,
    trashedAt: object.trashedAt,
    updatedAt,
    title: object.title,
    body: text,
  });
}

/** Projects ready extracted text onto every bound, searchable, in-scope object (D6). */
export async function indexBoundObjects(
  kernel: IndexBoundObjectsKernel,
  input: Pick<PersistBlobDerivativesInput, "workspaceId" | "blobId" | "indexText">,
): Promise<void> {
  const text = input.indexText?.trim();
  if (!text) return;
  const updatedAt = new Date().toISOString();
  const bindings = await kernel.blob.listObjectBlobsByBlob(input.workspaceId, input.blobId);
  for (const binding of bindings) {
    await indexSingleBoundTarget(kernel, input.workspaceId, input.blobId, binding, text, updatedAt);
  }
}

/**
 * Synchronizes already-extracted derivative text from a document's active non-comment attachments
 * into scoped `search_fts`. Used when a document saves inline image references whose OCR completed
 * before the document reference was created.
 */
export async function syncDocumentAttachmentFtsFromDerivatives(
  kernel: IndexBoundObjectsKernel,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
  runInTx: InkadeDbKernel["tx"]["runInTx"],
): Promise<void> {
  const doc = await kernel.proseTree.getDocumentById(workspaceId, documentId);
  if (!doc || doc.trashedAt !== null || doc.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden) return;

  const docBindings = await kernel.blob.listObjectBlobs(workspaceId, "document", documentId);
  const targets: ObjectBlobRecord[] = docBindings.filter(
    (binding) => binding.deletedAt === null && !binding.sourceRefId,
  );
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    const nodes = await kernel.proseTree.listOutlineNodes(doc.id);
    for (const node of nodes) {
      if (!node.contentMarkdown.includes("att_") && !(node.noteMarkdown ?? "").includes("att_")) {
        continue;
      }
      const nodeBindings = await kernel.blob.listObjectBlobs(workspaceId, "outline_node", node.id);
      for (const binding of nodeBindings) {
        if (binding.deletedAt === null && !binding.sourceRefId) {
          targets.push(binding);
        }
      }
    }
  }
  if (targets.length === 0) return;

  const textByBlob = new Map<AttachmentId, string>();
  for (const binding of targets) {
    if (textByBlob.has(binding.blobId)) continue;
    // A PDF that owns a `document_assets` row is indexed exclusively through
    // `pdf:<assetId>:p<n>`; projecting `att:<blobId>:<docId>` here would double-index the same
    // document and split the FTS cleanup keys in `document/lifecycle.ts`.
    const assets = await kernel.blob.listDocumentAssetsByAttachment(workspaceId, binding.blobId);
    if (assets.length > 0) continue;
    const derivative = await kernel.blob.getBlobDerivative(
      workspaceId,
      binding.blobId,
      "extracted_text",
    );
    if (!derivative || derivative.errorCode !== null) continue;
    const text = decodeExtractedTextPayload(derivative.payloadJson)?.trim();
    if (text) textByBlob.set(binding.blobId, text);
  }
  if (textByBlob.size === 0) return;

  const updatedAt = new Date().toISOString();
  await runInTx(async () => {
    for (const binding of targets) {
      const text = textByBlob.get(binding.blobId);
      if (!text) continue;
      await indexSingleBoundTarget(kernel, workspaceId, binding.blobId, binding, text, updatedAt);
    }
  });
}

/**
 * Local-only derivative write. `mutatesSync: false` guarantees zero `sync_changelog` rows, and the
 * commit stays short: all MIME work happened in the processor before this command ever ran.
 */
export function persistBlobDerivativesCommand() {
  return defineCommand<PersistBlobDerivativesInput, undefined, void>({
    kind: "blob.derivative.persist",
    mutating: false,
    mutatesSync: false,
    pokeReason: "system_write",
    commit: async ({ kernel, input }) => {
      const liveBlob = await kernel.blob.getAttachmentById(input.workspaceId, input.blobId);
      if (!liveBlob || liveBlob.deletedAt !== null) return;
      for (const derivative of input.derivatives) {
        await kernel.blob.upsertBlobDerivative(input.workspaceId, {
          blobId: input.blobId,
          kind: derivative.kind,
          payloadJson: derivative.payloadJson,
          byteSize: derivative.byteSize,
          errorCode: derivative.errorCode ?? null,
        });
      }
      if (input.failureErrorCode) {
        await kernel.blob.upsertBlobDerivative(input.workspaceId, {
          blobId: input.blobId,
          kind: BLOB_DERIVATIVE_KINDS.byKey.ExtractedText,
          payloadJson: null,
          byteSize: 0,
          errorCode: input.failureErrorCode,
        });
      }
      await indexBoundObjects(kernel, input);
    },
  });
}

