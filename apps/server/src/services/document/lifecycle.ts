import { InkadeError, trashGenerationSchema, CORE_ENTITY_TYPES } from "@inkade/core";
import type { AttachmentId, DocumentId, DocumentRecord, WorkspaceId } from "@inkade/core";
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
  const trashed = await deps.kernel.tx.runInTx(async () => {
    await loadAuthorizedDocument(deps.kernel, principal, documentId, "soft_delete", {
      allowTrashed: true,
    });
    const next = await deps.kernel.proseTree.trashDocument(principal.workspaceId, documentId);
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: next.spaceId,
        documentId: next.id,
        reversible: false,
        irreversibleReason: "Document moved to trash (use restore endpoint)",
        summary: `Trashed "${next.title}"`,
        fallbackAction: "document.trash",
        fallbackResource: `document:${next.id}`,
      },
      ctx,
    );
    return next;
  });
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
    // Re-verify scope and existence under the write lock after lock-free blob preparation.
    await loadAuthorizedDocument(deps.kernel, principal, documentId, "write", {
      allowTrashed: true,
    });
    const next = await deps.kernel.proseTree.restoreDocument(principal.workspaceId, documentId);
    await reconcileInlineBlobRefsInTx(deps.kernel, {
      workspaceId: principal.workspaceId,
      objectType: CORE_ENTITY_TYPES.byKey.Document,
      objectId: next.id,
      prepared: blobRefs.prepared,
      spaceId: next.spaceId,
      callerActorKey: resolvePrincipalActorKey(principal),
    });
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: next.spaceId,
        documentId: next.id,
        reversible: false,
        irreversibleReason: "Document restored from trash",
        summary: `Restored "${next.title}" from trash`,
        fallbackAction: "document.restore",
        fallbackResource: `document:${next.id}`,
      },
      ctx,
    );
    return next;
  });
  publishDocumentChangeAfterCommit(
    deps,
    principal,
    restored,
    { entity: "document", action: "restored", entityId: restored.id },
    ctx,
  );
  return restored;
}

const ORPHAN_CANDIDATE_CHUNK_SIZE = 200;

export function purgeDocumentWithinTxOp(
  deps: Pick<DocumentServiceDeps, "kernel">,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
): Promise<PurgedDocumentResources> {
  return deps.kernel.tx.runInTx(async () => {
    const candidateIdSet = new Set<AttachmentId>();
    const linkedAsset = await deps.kernel.blob.getDocumentAssetByDocumentId(
      workspaceId,
      documentId,
    );
    const attached = await deps.kernel.blob.listAttachmentsByEntity(workspaceId, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
    });

    for (const att of attached) {
      candidateIdSet.add(att.id);
    }
    if (linkedAsset) {
      await deps.kernel.searchRag.deleteFtsByEntityKeyPrefix(`pdf:${linkedAsset.id}:`);
      if (!candidateIdSet.has(linkedAsset.attachmentId)) {
        const assetAttachment = await deps.kernel.blob.getAttachmentById(
          workspaceId,
          linkedAsset.attachmentId,
        );
        if (assetAttachment) {
          candidateIdSet.add(assetAttachment.id);
        }
      }
      await deps.kernel.blob.deleteDocumentAsset(workspaceId, linkedAsset.id);
    }

    await deps.kernel.searchRag.deleteEntityChunks(workspaceId, {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: documentId,
    });
    await deps.kernel.searchRag.deleteEntitySearchIndex("document", documentId);
    await deps.kernel.proseTree.hardDeleteDocument(workspaceId, documentId);

    const nowIso = new Date().toISOString();
    const candidateIds = [...candidateIdSet];
    const releasableStorageKeys = new Set<string>();
    for (let i = 0; i < candidateIds.length; i += ORPHAN_CANDIDATE_CHUNK_SIZE) {
      const chunk = candidateIds.slice(i, i + ORPHAN_CANDIDATE_CHUNK_SIZE);
      const reclaimed = await deps.kernel.blob.reclaimOrphanCandidates(workspaceId, nowIso, chunk);
      for (const attachment of reclaimed.reclaimed) {
        await deps.kernel.searchRag.deleteFtsByEntityKeyPrefix(`att:${attachment.id}:`);
      }
      for (const storageKey of reclaimed.releasableStorageKeys) {
        releasableStorageKeys.add(storageKey);
      }
    }

    // Durable unlink intent: recorded inside the purge transaction so a crash before the
    // post-commit disk unlink is drained on next startup instead of leaking orphan bytes.
    for (const storageKey of releasableStorageKeys) {
      await deps.kernel.blob.recordPendingBlobUnlink(
        workspaceId,
        storageKey,
        storageKey,
        nowIso,
        null,
      );
    }

    return {
      workspaceId,
      documentId,
      storageKeys: [...releasableStorageKeys],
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
    if (deps.cleanupDeps?.removeIndexedDocument) {
      await deps.cleanupDeps.removeIndexedDocument(item.workspaceId, item.documentId);
    } else {
      await deps.cleanupDeps?.vectorIndex?.removeDocument(item.workspaceId, item.documentId);
    }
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
  expectedTrashGeneration: string,
  ctx?: ExecutionContext,
): Promise<void> {
  const parsedGeneration = trashGenerationSchema.safeParse(expectedTrashGeneration);
  if (!parsedGeneration.success) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "A valid UUID expectedTrashGeneration is required for permanent document deletion",
    );
  }
  const expectedGen = parsedGeneration.data;

  const { doc: current, purged } = await deps.kernel.tx.runInTx(async () => {
    const { doc } = await loadAuthorizedDocument(
      deps.kernel,
      principal,
      documentId,
      "hard_delete",
      { allowTrashed: true },
    );
    if (
      doc.trashedAt === null ||
      !doc.trashGeneration ||
      doc.trashGeneration !== expectedGen
    ) {
      throw new InkadeError(
        "CONFLICT",
        `Document "${documentId}" trash generation mismatch or document is no longer in trash`,
      );
    }
    const resources = await purgeDocumentWithinTxOp(deps, principal.workspaceId, documentId);
    await deps.auditService?.captureOrRecord(
      principal,
      {
        spaceId: doc.spaceId,
        documentId: doc.id,
        reversible: false,
        irreversibleReason: "Permanent hard deletion cannot be undone",
        summary: `Hard-deleted "${doc.title}"`,
        fallbackAction: "document.hard_delete",
        fallbackResource: `document:${doc.id}`,
      },
      ctx,
    );
    return { doc, purged: resources };
  });

  // Disk unlinks and vector index eviction are unrecoverable: a rollback of this command must leave zero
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
