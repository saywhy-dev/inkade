import {
  DOCUMENT_VISIBILITIES,
  InkadeError,
  type AttachmentId,
  type AttachmentRecord,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { buildAttachmentDownloadUrl } from "../lib/internal-asset-urls.ts";
import { withWorkspaceBlobLock } from "./blob-workspace-lock.ts";
import {
  releaseBlobIfUnreferencedLocked,
  type BlobReleaseDeps,
} from "./blob/blob-unlink-ops.ts";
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
  if (attachmentId.length === 0) return false;
  let searchFrom = 0;
  for (let step = 0; step < text.length; step += 1) {
    const idx = text.indexOf(attachmentId, searchFrom);
    if (idx < 0) return false;
    const before = idx > 0 ? text[idx - 1] : undefined;
    const after = text[idx + attachmentId.length];
    if (isTokenBoundaryChar(before) && isTokenBoundaryChar(after)) return true;
    searchFrom = idx + attachmentId.length;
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
  });

  for (const summary of docs) {
    if (summary.visibility === DOCUMENT_VISIBILITIES.byKey.SystemHidden || summary.trashedAt !== null) continue;
    const createdMs = Date.parse(summary.createdAt);
    if (!Number.isFinite(createdMs) || createdMs <= cutoffMs) continue;
    if (
      !hasScopeAccess(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: summary.spaceId, tags: summary.tags },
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
 * Two-phase transactional orphan reclamation: re-verifies candidates, tombstones rows, removes
 * FTS entries, and records durable `DO NOTHING` unlink intents inside one write tx before
 * removing backing blobs post-commit.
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

  // D4: crash-safe retry runs outside any SQLite write transaction to preserve the strict
  // `withWorkspaceBlobLock -> tx mutex` lock order (no ABBA deadlock with `CommandPipeline` tx).
  if (ctx.retryPendingUnlinks !== undefined) {
    const postCommit = execCtx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueCleanup("attachment.orphan_gc_retry_pending", () =>
        ctx.retryPendingUnlinks!(principal.workspaceId, nowIso),
      );
    } else {
      await ctx.retryPendingUnlinks(principal.workspaceId, nowIso);
    }
  }

  const reclaimed =
    candidateIds.length === 0
      ? { reclaimed: [], releasableStorageKeys: [], freedBytes: 0 }
      : await ctx.kernel.tx.runInTx(() =>
          ctx.kernel.blob.reclaimOrphanCandidates(principal.workspaceId, nowIso, candidateIds),
        );

  // FTS cleanup and durable `DO NOTHING` unlink intents already committed inside `reclaimOrphanCandidates`.
  const deletedIds = reclaimed.reclaimed.map((attachment) => attachment.id);
  const reclaimedStorageKeys = reclaimed.releasableStorageKeys;
  const freedBytes = reclaimed.freedBytes;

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
 * re-run the unified `releaseBlobIfUnreferenced` guard under the workspace blob lock, so a
 * concurrently re-uploaded file with the same content hash is never unlinked by a stale intent.
 * Local quarantine generations are deleted directly; non-local drivers always re-check live refs.
 */
export async function retryPendingBlobUnlinksWithIntent(
  deps: BlobReleaseDeps,
  workspaceId: string,
  nowIsoValue: string,
): Promise<void> {
  const scopedWorkspaceId = workspaceId as WorkspaceId;
  await withWorkspaceBlobLock(scopedWorkspaceId, async () => {
    const pending = await deps.kernel.blob.listPendingBlobUnlinks(scopedWorkspaceId);
    for (const entry of pending) {
      try {
        if (deps.blobStore.driver === "local" && entry.quarantinePath.startsWith(".quarantine/")) {
          // V3.2 W3A invariant: a `.quarantine/*` generation row retries ONLY the abandoned
          // quarantine file and NEVER touches canonical storageKey (a concurrent re-upload may
          // have recreated canonical bytes before committing its DB row). Any waiting canonical
          // release is tracked in its own canonical-intent row (`quarantinePath === storageKey`).
          await deps.blobStore.deleteObject(entry.quarantinePath);
          await deps.kernel.blob.deletePendingBlobUnlink(scopedWorkspaceId, entry.storageKey);
          continue;
        }
        if (entry.quarantinePath === entry.storageKey || deps.blobStore.driver !== "local") {
          await releaseBlobIfUnreferencedLocked(
            { ...deps, nowIso: () => nowIsoValue },
            scopedWorkspaceId,
            entry.storageKey,
            { onFailure: "rethrow" },
          );
          continue;
        }
        throw Object.assign(new Error("Invalid pending quarantine path"), {
          code: "INVALID_QUARANTINE_PATH",
        });
      } catch (err) {
        await deps.kernel.blob.incrementPendingBlobUnlinkAttempt(
          scopedWorkspaceId,
          entry.storageKey,
          nowIsoValue,
          (err as NodeJS.ErrnoException).code ?? "UNLINK_FAILED",
        );
      }
    }
  });
}

/** Drains every workspace's pending unlink ledger rows on startup under the blob lock. */
export async function drainPendingBlobUnlinksOp(
  deps: BlobReleaseDeps,
  nowIsoValue: string,
): Promise<void> {
  const workspaceIds = await deps.kernel.blob.listWorkspacesWithPendingBlobUnlinks();
  for (const workspaceId of workspaceIds) {
    await retryPendingBlobUnlinksWithIntent(deps, workspaceId, nowIsoValue);
  }
}
