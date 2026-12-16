import { type AttachmentId, type WorkspaceId } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { defineCommand } from "../../application/command-contract.ts";
import { resolveOutlineNodeDocumentId } from "../scope-guard.ts";
import type { BlobDerivativePayload } from "./processor-types.ts";

export interface PersistBlobDerivativesInput {
  readonly workspaceId: WorkspaceId;
  readonly blobId: AttachmentId;
  readonly derivatives: readonly BlobDerivativePayload[];
  readonly indexText?: string | undefined;
}

/** Projects ready extracted text onto every bound, searchable, in-scope object (D6). */
async function indexBoundObjects(
  kernel: InkadeDbKernel,
  input: PersistBlobDerivativesInput,
): Promise<void> {
  const text = input.indexText?.trim();
  if (!text) return;
  const updatedAt = new Date().toISOString();
  const bindings = await kernel.blob.listObjectBlobsByBlob(input.workspaceId, input.blobId);
  for (const binding of bindings) {
    // Comment inline refs are permission-gated separately and must not escalate parent FTS.
    if (binding.sourceRefId) continue;
    if (binding.objectType === "document") {
      const doc = await kernel.proseTree.getDocumentById(
        input.workspaceId,
        binding.objectId as never,
      );
      if (!doc || doc.trashedAt !== null || doc.visibility === "system_hidden") continue;
      await kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `att:${input.blobId}:${doc.id}`,
        workspaceId: input.workspaceId,
        entityType: "document",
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
      continue;
    }
    if (binding.objectType === "outline_node") {
      const documentId = await resolveOutlineNodeDocumentId(
        kernel,
        input.workspaceId,
        binding.objectId as never,
      );
      const doc = await kernel.proseTree.getDocumentById(input.workspaceId, documentId);
      if (!doc || doc.trashedAt !== null || doc.visibility === "system_hidden") continue;
      await kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `att:${input.blobId}:${binding.objectId}`,
        workspaceId: input.workspaceId,
        entityType: "outline_node",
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
      continue;
    }
    if (binding.objectType === "task") {
      const task = await kernel.work.getTaskById(input.workspaceId, binding.objectId as never);
      if (!task || task.trashedAt !== null) continue;
      await kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `att:${input.blobId}:${task.id}`,
        workspaceId: input.workspaceId,
        entityType: "task",
        entityId: task.id,
        scopeRootId: task.id,
        spaceId: task.spaceId,
        trustTier: task.trustTier,
        trashedAt: task.trashedAt,
        updatedAt,
        title: task.title,
        body: text,
      });
      continue;
    }
    const object = await kernel.object.getObjectById(input.workspaceId, binding.objectId);
    if (
      !object ||
      object.trashedAt !== null ||
      object.deletedAt !== null ||
      object.visibility !== "user" ||
      !object.spaceId
    ) {
      continue;
    }
    const type = await kernel.object.getObjectType(input.workspaceId, object.typeId);
    if (!type?.capabilities.includes("search")) continue;
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `att:${input.blobId}:${object.id}`,
      workspaceId: input.workspaceId,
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
      for (const derivative of input.derivatives) {
        await kernel.blob.upsertBlobDerivative(input.workspaceId, {
          blobId: input.blobId,
          kind: derivative.kind,
          payloadJson: derivative.payloadJson,
          byteSize: derivative.byteSize,
          errorCode: derivative.errorCode ?? null,
        });
      }
      await indexBoundObjects(kernel, input);
    },
  });
}

