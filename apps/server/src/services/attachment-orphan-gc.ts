import { InkadeError, type AttachmentId, type AttachmentRecord } from "@inkade/core";
import type { AttachmentRepo, SearchFtsRepo, TransactionRunner } from "@inkade/db";
import type { Principal } from "../types.ts";

export interface OrphanCleanupOutcome {
  readonly deletedCount: number;
  readonly freedBytes: number;
  readonly deletedIds: readonly AttachmentId[];
  readonly skippedCount: number;
  readonly skippedIds: readonly AttachmentId[];
}

export interface AttachmentOrphanGcContext {
  readonly tx: TransactionRunner;
  readonly attachmentRepo: AttachmentRepo;
  readonly searchFtsRepo?: SearchFtsRepo | undefined;
  readonly nowIso: () => string;
  readonly draftLeaseExpiryIso: () => string;
  readonly isUnrestrictedAdmin: (principal: Principal) => boolean;
  readonly resolvePrincipalActorKey: (principal: Principal) => string;
  readonly assertNonEmptyWritePrincipal: (principal: Principal, action: string) => void;
  readonly findAuthorizedOrphanCandidates: (
    principal: Principal,
    nowIso: string,
    attachmentIds?: readonly AttachmentId[],
  ) => Promise<readonly AttachmentRecord[]>;
  readonly deleteBlobsByStorageKeys: (storageKeys: readonly string[]) => Promise<void>;
}

/**
 * Explicitly renews the draft lease of an unclaimed upload. Reclaimed or already-claimed
 * attachments cannot be renewed.
 */
export async function renewAttachmentDraftLease(
  ctx: AttachmentOrphanGcContext,
  principal: Principal,
  attachmentId: AttachmentId,
): Promise<AttachmentRecord> {
  ctx.assertNonEmptyWritePrincipal(principal, "renew attachment draft lease");
  const existing = await ctx.attachmentRepo.getAttachmentById(principal.workspaceId, attachmentId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
      attachmentStatus: "reclaimed",
    });
  }
  const actorKey = ctx.resolvePrincipalActorKey(principal);
  if (!ctx.isUnrestrictedAdmin(principal) && existing.uploadedByActorKey !== actorKey) {
    throw new InkadeError("FORBIDDEN", `Attachment "${attachmentId}" belongs to another actor`);
  }
  const renewed = await ctx.attachmentRepo.renewDraftLease(
    principal.workspaceId,
    attachmentId,
    ctx.draftLeaseExpiryIso(),
  );
  if (!renewed) {
    throw new InkadeError(
      "CONFLICT",
      `Attachment "${attachmentId}" is already claimed or no longer holds a draft lease`,
      { attachmentStatus: "claimed" },
    );
  }
  return renewed;
}

/**
 * Two-phase transactional orphan reclamation: re-verifies candidates inside the write tx before
 * tombstoning, then removes backing blobs and FTS fragments after commit.
 */
export async function executeTransactionalOrphanCleanup(
  ctx: AttachmentOrphanGcContext,
  principal: Principal,
  attachmentIds?: readonly AttachmentId[],
): Promise<OrphanCleanupOutcome> {
  const nowIso = ctx.nowIso();
  const requestedIds = attachmentIds ? [...new Set(attachmentIds)] : undefined;
  const candidates = await ctx.findAuthorizedOrphanCandidates(principal, nowIso, requestedIds);
  const candidateIds = candidates.map((candidate) => candidate.id);

  const reclaimed =
    candidateIds.length === 0
      ? []
      : await ctx.tx.runInTx(() =>
          ctx.attachmentRepo.reclaimOrphanCandidates(principal.workspaceId, nowIso, candidateIds),
        );

  const deletedIds: AttachmentId[] = [];
  let freedBytes = 0;
  for (const attachment of reclaimed) {
    await ctx.deleteBlobsByStorageKeys([attachment.storageKey]);
    await ctx.searchFtsRepo?.deleteFtsByEntityKeyPrefix(`att:${attachment.id}:`);
    deletedIds.push(attachment.id);
    freedBytes += attachment.byteSize;
  }

  const deletedIdSet = new Set(deletedIds);
  const skippedIds = (requestedIds ?? candidateIds).filter((id) => !deletedIdSet.has(id));
  return {
    deletedCount: deletedIds.length,
    freedBytes,
    deletedIds,
    skippedCount: skippedIds.length,
    skippedIds,
  };
}
