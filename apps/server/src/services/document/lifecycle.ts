import { asAttachmentId } from "@inkade/core";
import type { DocumentId, DocumentRecord, WorkspaceId } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { loadAuthorizedDocument, resolvePrincipalActorKey } from "../scope-guard.ts";
import {
  prepareRestoreBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "../inline-blob-refs.ts";
import {
  publishDocumentChangeAfterCommit,
  type DocumentServiceDeps,
  type PurgedDocumentResources,
} from "./types.ts";

export async function trashDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  await loadAuthorizedDocument(deps.kernel, principal, documentId, "soft_delete", {
    allowTrashed: true,
  });

  const trashed = await deps.kernel.proseTree.trashDocument(principal.workspaceId, documentId);
  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: trashed.spaceId,
      documentId: trashed.id,
      reversible: false,
      irreversibleReason: "Document moved to trash (use restore endpoint)",
      summary: `Trashed "${trashed.title}"`,
      fallbackAction: "document.trash",
      fallbackResource: `document:${trashed.id}`,
    },
    ctx,
  );
  publishDocumentChangeAfterCommit(
    deps,
    principal,
    trashed,
    { entity: "document", action: "trashed", entityId: trashed.id },
    ctx,
  );
  return trashed;
}

export async function restoreDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  await loadAuthorizedDocument(deps.kernel, principal, documentId, "write", {
    allowTrashed: true,
  });

  const current = await deps.kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
  const blobRefs = await prepareRestoreBlobRefs(
    deps.kernel,
    principal,
    documentId,
    current ? [current.contentMarkdown] : [],
  );
  const restored = await deps.kernel.tx.runInTx(async () => {
    const next = await deps.kernel.proseTree.restoreDocument(principal.workspaceId, documentId);
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: "document",
      objectId: next.id,
      prepared: blobRefs.prepared,
      spaceId: next.spaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });
    return next;
  });
  await deps.auditService?.captureOrRecord(
    principal,
    {
      spaceId: restored.spaceId,
      documentId: restored.id,
      reversible: false,
      irreversibleReason: "Document restored from trash",
      summary: `Restored "${restored.title}" from trash`,
      fallbackAction: "document.restore",
      fallbackResource: `document:${restored.id}`,
    },
    ctx,
  );
  publishDocumentChangeAfterCommit(
    deps,
    principal,
    restored,
    { entity: "document", action: "restored", entityId: restored.id },
    ctx,
  );
  return restored;
}

export function purgeDocumentWithinTxOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
): Promise<PurgedDocumentResources> {
  return deps.kernel.tx.runInTx(async () => {
    const storageKeys = new Set<string>();
    const attachmentIds = new Set<string>();
    const linkedAsset = await deps.kernel.blob.getDocumentAssetByDocumentId(
      workspaceId,
      documentId,
    );
    const attached = await deps.kernel.blob.listAttachmentsByEntity(workspaceId, {
      entityType: "document",
      entityId: documentId,
    });

    for (const att of attached) {
      attachmentIds.add(att.id);
      storageKeys.add(att.storageKey);
    }
    if (linkedAsset) {
      await deps.kernel.searchRag.deleteFtsByEntityKeyPrefix(`pdf:${linkedAsset.id}:`);
      if (!attachmentIds.has(linkedAsset.attachmentId)) {
        const assetAttachment = await deps.kernel.blob.getAttachmentById(
          workspaceId,
          linkedAsset.attachmentId,
        );
        if (assetAttachment) {
          attachmentIds.add(assetAttachment.id);
          storageKeys.add(assetAttachment.storageKey);
        }
      }
      await deps.kernel.blob.deleteDocumentAsset(workspaceId, linkedAsset.id);
    }

    const releasableStorageKeys = new Set<string>();
    for (const attachmentId of attachmentIds) {
      const deleted = await deps.kernel.blob.deleteAttachment(
        workspaceId,
        asAttachmentId(attachmentId),
      );
      if (deleted.releasableStorageKey !== null) {
        releasableStorageKeys.add(deleted.releasableStorageKey);
      }
    }

    // Durable unlink intent: recorded inside the purge transaction so a crash before the
    // post-commit disk unlink is drained on next startup instead of leaking orphan bytes.
    const unlinkIntentAt = new Date().toISOString();
    for (const storageKey of releasableStorageKeys) {
      await deps.kernel.blob.recordPendingBlobUnlink(
        workspaceId,
        storageKey,
        storageKey,
        unlinkIntentAt,
        null,
      );
    }

    await deps.kernel.searchRag.deleteEntityChunks(workspaceId, {
      entityType: "document",
      entityId: documentId,
    });
    await deps.kernel.searchRag.deleteEntitySearchIndex("document", documentId);
    await deps.kernel.proseTree.hardDeleteDocument(workspaceId, documentId);

    return {
      workspaceId,
      documentId,
      storageKeys: [...storageKeys],
    };
  });
}

export async function cleanupPurgedResourcesAfterCommitOp(
  deps: Pick<DocumentServiceDeps, "cleanupDeps">,
  purgedList: readonly PurgedDocumentResources[],
): Promise<void> {
  if (purgedList.length === 0) return;
  const allStorageKeys: string[] = [];
  for (const item of purgedList) {
    await deps.cleanupDeps?.oramaIndex?.removeDocument(item.workspaceId, item.documentId);
    allStorageKeys.push(...item.storageKeys);
  }
  if (allStorageKeys.length > 0) {
    await deps.cleanupDeps?.deleteAttachmentBlobs?.(allStorageKeys);
  }
}

export async function hardDeleteDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<void> {
  const { doc: current } = await loadAuthorizedDocument(
    deps.kernel,
    principal,
    documentId,
    "hard_delete",
    { allowTrashed: true },
  );

  const purged = await deps.kernel.tx.runInTx(async () => {
    const resources = await purgeDocumentWithinTxOp(deps, principal.workspaceId, documentId);
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: current.spaceId,
        documentId: current.id,
        reversible: false,
        irreversibleReason: "Permanent hard deletion cannot be undone",
        summary: `Hard-deleted "${current.title}"`,
        fallbackAction: "document.hard_delete",
        fallbackResource: `document:${current.id}`,
      },
      ctx,
    );
    return resources;
  });

  // Disk unlinks and Orama eviction are unrecoverable: a rollback of this command must leave zero
  // purged blobs and zero evicted index entries behind, so they only run once the write is durable.
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueCleanup("document.purge_resources", () =>
      cleanupPurgedResourcesAfterCommitOp(deps, [purged]),
    );
  } else {
    await cleanupPurgedResourcesAfterCommitOp(deps, [purged]);
  }
  publishDocumentChangeAfterCommit(
    deps,
    principal,
    current,
    { entity: "document", action: "deleted", entityId: documentId },
    ctx,
  );
}

export async function markAgentUpdateReadOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  await loadAuthorizedDocument(deps.kernel, principal, documentId, "write", {
    allowTrashed: true,
  });

  const updated = await deps.kernel.proseTree.markDocumentAgentUpdateRead(
    principal.workspaceId,
    documentId,
  );
  publishDocumentChangeAfterCommit(
    deps,
    principal,
    updated,
    { entity: "document", action: "updated", entityId: updated.id },
    ctx,
  );
  return updated;
}
