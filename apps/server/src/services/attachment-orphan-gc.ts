import { rm } from "node:fs/promises";
import {
  InkadeError,
  type AttachmentId,
  type AttachmentRecord,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { buildAttachmentDownloadUrl } from "../lib/internal-asset-urls.ts";
import {
  quarantineAndUnlinkBlob,
  resolveBlobPath,
  withWorkspaceBlobLock,
} from "./blob-workspace-lock.ts";
import type { Principal } from "../types.ts";
import {
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "./scope-guard.ts";

const UPLOADING_HALF_STATE_WINDOW_MS = 15 * 60 * 1000;
const UPLOADING_HALF_STATE_MAX_DOCS = 16;

function isTokenBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  const code = ch.charCodeAt(0);
  const isDigit = code >= 48 && code <= 57;
  const isUpper = code >= 65 && code <= 90;
  const isLower = code >= 97 && code <= 122;
  return !isDigit && !isUpper && !isLower && ch !== "_" && ch !== "-";
}

function containsAttachmentIdToken(text: string, attachmentId: string): boolean {
  let idx = text.indexOf(attachmentId);
  while (idx !== -1) {
    const before = idx > 0 ? text[idx - 1] : undefined;
    const after = text[idx + attachmentId.length];
    if (isTokenBoundaryChar(before) && isTokenBoundaryChar(after)) return true;
    idx = text.indexOf(attachmentId, idx + attachmentId.length);
  }
  return false;
}

/** Detects recent readable documents referencing an attachment ID that is still uploading. */
export async function isAttachmentReferencedByRecentReadableDocument(
  kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">,
  principal: Principal,
  attachmentId: AttachmentId,
): Promise<boolean> {
  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "document");
  if (pushdown.isEmpty) return false;

  const cutoffMs = Date.now() - UPLOADING_HALF_STATE_WINDOW_MS;
  const downloadUrl = buildAttachmentDownloadUrl(attachmentId);
  const docs = await kernel.proseTree.listDocumentSummaries(principal.workspaceId, {
    spaceIds: pushdown.filter.spaceIds,
    allowedEntityTypes: pushdown.filter.allowedEntityTypes,
    tagAllowlist: pushdown.filter.tagAllowlist,
    allowedTrustTiers: pushdown.filter.allowedTrustTiers,
    includeTrashed: false,
    includeSystem: false,
    limit: UPLOADING_HALF_STATE_MAX_DOCS,
    offset: 0,
  });

  for (const summary of docs) {
    if (summary.visibility === "system_hidden" || summary.trashedAt !== null) continue;
    const createdMs = Date.parse(summary.createdAt);
    if (!Number.isFinite(createdMs) || createdMs <= cutoffMs) continue;
    if (
      !hasScopeAccess(
        principal.scope,
        "read",
        { entityType: "document", spaceId: summary.spaceId, tags: summary.tags },
        allSpaces,
      )
    ) {
      continue;
    }
    const fullDoc = await kernel.proseTree.getDocumentById(principal.workspaceId, summary.id);
    if (!fullDoc || fullDoc.trashedAt !== null) continue;
    if (
      fullDoc.contentMarkdown.includes(downloadUrl) ||
      containsAttachmentIdToken(fullDoc.contentMarkdown, attachmentId)
    ) {
      return true;
    }
  }
  return false;
}

export interface OrphanCleanupOutcome {
  readonly deletedCount: number;
  readonly freedBytes: number;
  readonly deletedIds: readonly AttachmentId[];
  readonly skippedCount: number;
  readonly skippedIds: readonly AttachmentId[];
}

/** Kernel slice plus blob-store callbacks the orphan sweep needs to stay testable. */
export interface AttachmentOrphanGcContext {
  readonly kernel: Pick<InkadeDbKernel, "tx" | "blob" | "searchRag">;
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
  /** Retry durable failed unlinks before classifying new candidates. Injected by AttachmentService. */
  readonly retryPendingUnlinks?: ((workspaceId: string, nowIsoValue: string) => Promise<void>) | undefined;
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
  const existing = await ctx.kernel.blob.getAttachmentById(principal.workspaceId, attachmentId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
      attachmentStatus: "reclaimed",
    });
  }
  const actorKey = ctx.resolvePrincipalActorKey(principal);
  if (!ctx.isUnrestrictedAdmin(principal) && existing.uploadedByActorKey !== actorKey) {
    // Non-disclosing: never reveal whether another actor's attachment exists (D4).
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
      attachmentStatus: "missing",
    });
  }
  const renewed = await ctx.kernel.blob.renewDraftLease(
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
 *
 * When the caller runs inside a `CommandPipeline` (`execCtx.postCommit` present) the disk unlinks
 * are queued as a named cleanup: a rolled-back sweep deletes zero files, so nothing that a failed
 * transaction still references is destroyed. The synchronous path is unchanged outside the pipeline.
 */
export async function executeTransactionalOrphanCleanup(
  ctx: AttachmentOrphanGcContext,
  principal: Principal,
  attachmentIds?: readonly AttachmentId[],
  execCtx?: ExecutionContext,
): Promise<OrphanCleanupOutcome> {
  const nowIso = ctx.nowIso();
  const requestedIds = attachmentIds ? [...new Set(attachmentIds)] : undefined;
  const candidates = await ctx.findAuthorizedOrphanCandidates(principal, nowIso, requestedIds);
  const candidateIds = candidates.map((candidate) => candidate.id);

  // D4: crash-safe retry runs first, under the workspace lock owned by the injected callback.
  if (ctx.retryPendingUnlinks !== undefined) {
    await ctx.retryPendingUnlinks(principal.workspaceId, nowIso);
  }

  const reclaimed =
    candidateIds.length === 0
      ? []
      : await ctx.kernel.tx.runInTx(() =>
          ctx.kernel.blob.reclaimOrphanCandidates(principal.workspaceId, nowIso, candidateIds),
        );

  const deletedIds: AttachmentId[] = [];
  const reclaimedAttachments = reclaimed.reclaimed ?? reclaimed;
  for (const attachment of reclaimedAttachments) {
    await ctx.kernel.searchRag.deleteFtsByEntityKeyPrefix(`att:${attachment.id}:`);
    deletedIds.push(attachment.id);
  }
  // A content-addressed key may back several tombstoned rows: charge bytes once per unique key.
  const reclaimedStorageKeys = reclaimed.releasableStorageKeys ??
    [...new Set(reclaimedAttachments.map((row) => row.storageKey))];
  const freedBytes = reclaimed.freedBytes ??
    reclaimedAttachments.reduce((sum, row) => sum + row.byteSize, 0);

  if (reclaimedStorageKeys.length > 0) {
    const postCommit = execCtx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueCleanup("attachment.orphan_gc_rm", () =>
        ctx.deleteBlobsByStorageKeys([...reclaimedStorageKeys]),
      );
    } else {
      await ctx.deleteBlobsByStorageKeys([...reclaimedStorageKeys]);
    }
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

/**
 * Retries durable unlink ledger rows. Pre-commit intent rows (`quarantinePath === storageKey`)
 * quarantine the current canonical file generation before deleting, so a concurrently re-uploaded
 * file with the same content hash is never unlinked by a stale intent.
 */
export async function retryPendingBlobUnlinksWithIntent(
  kernel: Pick<InkadeDbKernel, "blob">,
  attachmentsRoot: string,
  workspaceId: string,
  nowIsoValue: string,
): Promise<void> {
  const scopedWorkspaceId = workspaceId as WorkspaceId;
  const pending = await kernel.blob.listPendingBlobUnlinks(scopedWorkspaceId);
  for (const entry of pending) {
    try {
      if (entry.quarantinePath === entry.storageKey) {
        const outcome = await quarantineAndUnlinkBlob(attachmentsRoot, entry.storageKey);
        if (outcome.unlinked) {
          await kernel.blob.deletePendingBlobUnlink(scopedWorkspaceId, entry.storageKey);
        } else {
          await kernel.blob.recordPendingBlobUnlink(
            scopedWorkspaceId,
            entry.storageKey,
            outcome.quarantinePath,
            nowIsoValue,
            outcome.errorCode,
          );
        }
        continue;
      }
      await rm(resolveBlobPath(attachmentsRoot, entry.quarantinePath), { force: true });
      await kernel.blob.deletePendingBlobUnlink(scopedWorkspaceId, entry.storageKey);
    } catch (err) {
      await kernel.blob.incrementPendingBlobUnlinkAttempt(
        scopedWorkspaceId,
        entry.storageKey,
        nowIsoValue,
        (err as NodeJS.ErrnoException).code ?? "UNLINK_FAILED",
      );
    }
  }
}

/** Drains every workspace's pending unlink ledger rows on startup under the blob lock. */
export async function drainPendingBlobUnlinksOp(
  kernel: Pick<InkadeDbKernel, "blob">,
  attachmentsRoot: string,
  nowIsoValue: string,
): Promise<void> {
  const workspaceIds = await kernel.blob.listWorkspacesWithPendingBlobUnlinks();
  for (const workspaceId of workspaceIds) {
    await withWorkspaceBlobLock(workspaceId, () =>
      retryPendingBlobUnlinksWithIntent(kernel, attachmentsRoot, workspaceId, nowIsoValue),
    );
  }
}

/**
 * Cancels a pre-commit unlink intent when the content-addressed storage key became live again
 * (for example a concurrent re-upload reused the same bytes before post-commit cleanup ran).
 */
export async function cancelLiveIntentPendingUnlinks(
  kernel: Pick<InkadeDbKernel, "blob">,
  workspaceId: string,
  storageKey: string,
): Promise<void> {
  const scopedWorkspaceId = workspaceId as WorkspaceId;
  const pending = await kernel.blob.listPendingBlobUnlinks(scopedWorkspaceId);
  if (
    pending.some(
      (entry) => entry.storageKey === storageKey && entry.quarantinePath === entry.storageKey,
    )
  ) {
    await kernel.blob.deletePendingBlobUnlink(scopedWorkspaceId, storageKey);
  }
}
