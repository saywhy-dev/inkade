import { asAttachmentId } from "@inkade/core";
import type { DocumentId, DocumentRecord, WorkspaceId } from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { loadAuthorizedDocument } from "../scope-guard.ts";
import { docAuthDeps, type DocumentServiceDeps, type PurgedDocumentResources } from "./types.ts";

export async function trashDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  await loadAuthorizedDocument(docAuthDeps(deps), principal, documentId, "soft_delete", {
    allowTrashed: true,
  });

  const trashed = await deps.repos.documentRepo.trashDocument(principal.workspaceId, documentId);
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
  publishDocumentEntityChanged(deps.sseHub, principal, trashed, {
    entity: "document",
    action: "trashed",
    entityId: trashed.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, trashed.id);
  return trashed;
}

export async function restoreDocumentOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
  ctx?: ExecutionContext,
): Promise<DocumentRecord> {
  await loadAuthorizedDocument(docAuthDeps(deps), principal, documentId, "write", {
    allowTrashed: true,
  });

  const restored = await deps.repos.documentRepo.restoreDocument(principal.workspaceId, documentId);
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
  publishDocumentEntityChanged(deps.sseHub, principal, restored, {
    entity: "document",
    action: "restored",
    entityId: restored.id,
  });
  deps.onDocumentChanged?.(principal.workspaceId, restored.id);
  return restored;
}

export function purgeDocumentWithinTxOp(
  deps: Pick<DocumentServiceDeps, "repos">,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
): Promise<PurgedDocumentResources> {
  return deps.repos.tx.runInTx(async () => {
    const storageKeys = new Set<string>();
    const attachmentIds = new Set<string>();
    const linkedAsset = await deps.repos.attachmentRepo?.getDocumentAssetByDocumentId(
      workspaceId,
      documentId,
    );
    const attached =
      (await deps.repos.entityAttachmentRepo?.listAttachmentsByEntity(workspaceId, {
        entityType: "document",
        entityId: documentId,
      })) ?? [];

    for (const att of attached) {
      attachmentIds.add(att.id);
      storageKeys.add(att.storageKey);
    }
    if (linkedAsset) {
      await deps.repos.searchFtsRepo?.deleteFtsByEntityKeyPrefix(`pdf:${linkedAsset.id}:`);
      if (!attachmentIds.has(linkedAsset.attachmentId)) {
        const assetAttachment = await deps.repos.attachmentRepo?.getAttachmentById(
          workspaceId,
          linkedAsset.attachmentId,
        );
        if (assetAttachment) {
          attachmentIds.add(assetAttachment.id);
          storageKeys.add(assetAttachment.storageKey);
        }
      }
      await deps.repos.attachmentRepo?.deleteDocumentAsset(workspaceId, linkedAsset.id);
    }

    for (const attachmentId of attachmentIds) {
      await deps.repos.attachmentRepo?.deleteAttachment(workspaceId, asAttachmentId(attachmentId));
    }

    await deps.repos.ragIndexRepo?.deleteEntityChunks(workspaceId, {
      entityType: "document",
      entityId: documentId,
    });
    await deps.repos.searchFtsRepo?.deleteEntitySearchIndex("document", documentId);
    await deps.repos.documentRepo.hardDeleteDocument(workspaceId, documentId);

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
    docAuthDeps(deps),
    principal,
    documentId,
    "hard_delete",
    { allowTrashed: true },
  );

  const purged = await deps.repos.tx.runInTx(async () => {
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

  await cleanupPurgedResourcesAfterCommitOp(deps, [purged]);
  publishDocumentEntityChanged(deps.sseHub, principal, current, {
    entity: "document",
    action: "deleted",
    entityId: documentId,
  });
  deps.onDocumentChanged?.(principal.workspaceId, current.id);
}

export async function markAgentUpdateReadOp(
  deps: DocumentServiceDeps,
  principal: Principal,
  documentId: DocumentId,
): Promise<DocumentRecord> {
  await loadAuthorizedDocument(docAuthDeps(deps), principal, documentId, "write", {
    allowTrashed: true,
  });

  const updated = await deps.repos.documentRepo.markDocumentAgentUpdateRead(
    principal.workspaceId,
    documentId,
  );
  publishDocumentEntityChanged(deps.sseHub, principal, updated, {
    entity: "document",
    action: "updated",
    entityId: updated.id,
  });
  return updated;
}
