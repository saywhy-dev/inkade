import {
  asWorkspaceId,
  type AttachmentId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../../logger.ts";
import { quarantineAndUnlinkBlob, withWorkspaceBlobLock } from "../blob-workspace-lock.ts";
import {
  normalizeAndValidateStorageKey,
  type BlobObjectStore,
} from "./object-store.ts";

export interface BlobReleaseDeps {
  readonly kernel: Pick<InkadeDbKernel, "tx" | "blob">;
  readonly blobStore: BlobObjectStore;
  readonly attachmentsRoot?: string | undefined;
  readonly nowIso: () => string;
  readonly logger?: ServerLogger | undefined;
}

function errorCodeOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException | null)?.code;
  return typeof code === "string" && code.length > 0 ? code : "UNLINK_FAILED";
}

/**
 * Cancels a pre-commit unlink intent when the content-addressed storage key became live again
 * (for example a concurrent re-upload reused the same bytes before post-commit cleanup ran).
 */
export async function cancelLiveIntentPendingUnlinks(
  kernel: Pick<InkadeDbKernel, "blob">,
  workspaceId: WorkspaceId,
  storageKey: string,
): Promise<void> {
  const pending = await kernel.blob.listPendingBlobUnlinksByStorageKey(workspaceId, storageKey);
  if (
    pending.some(
      (entry) => entry.storageKey === storageKey && entry.quarantinePath === storageKey,
    )
  ) {
    await kernel.blob.deletePendingBlobUnlink(workspaceId, storageKey);
  }
}

type ReleaseFailureMode = "record" | "rethrow";

async function findExistingQuarantinePath(
  kernel: Pick<InkadeDbKernel, "blob">,
  workspaceId: WorkspaceId,
  storageKey: string,
): Promise<string | null> {
  const pending = await kernel.blob.listPendingBlobUnlinksByStorageKey(workspaceId, storageKey);
  const existing = pending.find(
    (entry) => entry.storageKey === storageKey && entry.quarantinePath !== storageKey,
  );
  return existing ? existing.quarantinePath : null;
}

async function detachStuckQuarantineAndRecordCanonicalIntent(
  deps: BlobReleaseDeps,
  workspaceId: WorkspaceId,
  storageKey: string,
  quarantinePath: string,
  errorCode: string,
): Promise<void> {
  const ts = deps.nowIso();
  // Atomically preserve the stuck .quarantine/* generation under its own unique PK row AND
  // transition `storageKey` to canonical intent in one transaction so a crash or mid-write error
  // can never drop canonical intent or leave a torn ledger state.
  await deps.kernel.tx.runInTx(async () => {
    await deps.kernel.blob.recordPendingBlobUnlink(
      workspaceId,
      quarantinePath,
      quarantinePath,
      ts,
      errorCode,
    );
    await deps.kernel.blob.recordPendingBlobUnlink(
      workspaceId,
      storageKey,
      storageKey,
      ts,
      errorCode,
    );
  });
}

async function releaseExistingQuarantineBeforeCanonical(
  deps: BlobReleaseDeps,
  workspaceId: WorkspaceId,
  storageKey: string,
  onFailure: ReleaseFailureMode,
): Promise<boolean> {
  const existingQuarantinePath = await findExistingQuarantinePath(
    deps.kernel,
    workspaceId,
    storageKey,
  );
  if (existingQuarantinePath === null) return true;
  try {
    await deps.blobStore.deleteObject(existingQuarantinePath);
    return true;
  } catch (err) {
    await detachStuckQuarantineAndRecordCanonicalIntent(
      deps,
      workspaceId,
      storageKey,
      existingQuarantinePath,
      errorCodeOf(err),
    );
    if (onFailure === "rethrow") throw err;
    return false;
  }
}

/** Performs the physical delete/quarantine and synchronizes the durable pending-unlink ledger. */
async function releaseStorageKeyLocked(
  deps: BlobReleaseDeps,
  workspaceId: WorkspaceId,
  storageKey: string,
  options?: { readonly onFailure?: ReleaseFailureMode | undefined },
): Promise<void> {
  const onFailure = options?.onFailure ?? "record";
  if (deps.blobStore.driver === "local") {
    if (!deps.attachmentsRoot) {
      throw new Error("attachmentsRoot is required for the local blob object store");
    }
    // Always drain any previously failed .quarantine/* generation BEFORE touching canonical
    // storageKey, so a new quarantine generation can never overwrite the old ledger row.
    const priorQuarantineCleared = await releaseExistingQuarantineBeforeCanonical(
      deps,
      workspaceId,
      storageKey,
      onFailure,
    );
    if (!priorQuarantineCleared) return;

    let outcome: Awaited<ReturnType<typeof quarantineAndUnlinkBlob>>;
    try {
      outcome = await quarantineAndUnlinkBlob(
        deps.attachmentsRoot,
        storageKey,
        (relativeKey) => deps.blobStore.deleteObject(relativeKey),
      );
    } catch (err) {
      await deps.kernel.blob.recordPendingBlobUnlink(
        workspaceId,
        storageKey,
        storageKey,
        deps.nowIso(),
        errorCodeOf(err),
      );
      if (onFailure === "rethrow") throw err;
      return;
    }
    if (!outcome.unlinked) {
      const errorCode = outcome.errorCode ?? "UNLINK_FAILED";
      await deps.kernel.blob.recordPendingBlobUnlink(
        workspaceId,
        storageKey,
        outcome.quarantinePath,
        deps.nowIso(),
        errorCode,
      );
      if (onFailure === "rethrow") {
        throw Object.assign(new Error("Failed to unlink quarantined blob"), { code: errorCode });
      }
      return;
    }
    await deps.kernel.blob.deletePendingBlobUnlink(workspaceId, storageKey);
    return;
  }

  try {
    await deps.blobStore.deleteObject(storageKey);
    await deps.kernel.blob.deletePendingBlobUnlink(workspaceId, storageKey);
  } catch (err) {
    await deps.kernel.blob.recordPendingBlobUnlink(
      workspaceId,
      storageKey,
      storageKey,
      deps.nowIso(),
      errorCodeOf(err),
    );
    if (onFailure === "rethrow") throw err;
  }
}

/**
 * Unified release guard used by every delete/rollback/GC path. Must run under the per-workspace
 * blob lock: re-checks `liveRef === 0` before touching storage, so a concurrent re-upload of the
 * same content hash can never be deleted. S3/non-local drivers always perform this re-check and
 * never take an unconditional force-unlink shortcut.
 */
export async function releaseBlobIfUnreferencedLocked(
  deps: BlobReleaseDeps,
  workspaceId: WorkspaceId,
  storageKey: string,
  options?: { readonly onFailure?: ReleaseFailureMode | undefined },
): Promise<void> {
  const normalized = normalizeAndValidateStorageKey(storageKey, workspaceId);
  const liveCount = await deps.kernel.blob.countLiveAttachmentsByStorageKey(workspaceId, normalized);
  if (liveCount > 0) {
    await cancelLiveIntentPendingUnlinks(deps.kernel, workspaceId, normalized);
    return;
  }
  await releaseStorageKeyLocked(deps, workspaceId, normalized, options);
}

/** Public lock-acquiring form of `releaseBlobIfUnreferencedLocked` (for service/GC callers). */
export async function releaseBlobIfUnreferenced(
  deps: BlobReleaseDeps,
  workspaceId: string,
  storageKey: string,
): Promise<void> {
  const scopedWorkspaceId = asWorkspaceId(workspaceId);
  normalizeAndValidateStorageKey(storageKey, scopedWorkspaceId);
  await withWorkspaceBlobLock(scopedWorkspaceId, () =>
    releaseBlobIfUnreferencedLocked(deps, scopedWorkspaceId, storageKey),
  );
}

/**
 * Rollback cleanup: releases the file through the unified guard; if the guard itself fails,
 * records a durable pre-commit unlink intent inside the workspace blob lock so startup/GC retry
 * still has a ledger row outside any rolled-back transaction.
 */
export async function releaseBlobOnRollback(
  deps: BlobReleaseDeps,
  workspaceId: WorkspaceId,
  storageKey: string,
): Promise<void> {
  try {
    await releaseBlobIfUnreferenced(deps, workspaceId, storageKey);
  } catch (releaseErr) {
    await withWorkspaceBlobLock(workspaceId, async () => {
      const existingQuarantinePath = await findExistingQuarantinePath(
        deps.kernel,
        workspaceId,
        storageKey,
      );
      const code = errorCodeOf(releaseErr);
      if (existingQuarantinePath !== null) {
        await detachStuckQuarantineAndRecordCanonicalIntent(
          deps,
          workspaceId,
          storageKey,
          existingQuarantinePath,
          code,
        );
        return;
      }
      await deps.kernel.blob.recordPendingBlobUnlink(
        workspaceId,
        storageKey,
        storageKey,
        deps.nowIso(),
        code,
      );
    });
  }
}

export interface DeleteBlobsByStorageKeysOptions {
  /** Legacy actor-scoped draft tombstone selector (import rollback). */
  readonly actorKey?: string | null | undefined;
  /** Precise selector: only tombstone these staged draft rows, never a concurrent same-hash draft. */
  readonly attachmentIds?: readonly AttachmentId[] | undefined;
}

/**
 * Lock-safe rollback cleanup for content-addressed storage keys. Tombstones only the caller's own
 * still-draft rows selected by exact `attachmentIds` (or legacy `actorKey`), then re-checks
 * `liveRef === 0` before releasing the physical file. No option ever bypasses that guard.
 */
export async function deleteBlobsByStorageKeysOp(
  deps: BlobReleaseDeps,
  storageKeys: readonly string[],
  options?: DeleteBlobsByStorageKeysOptions,
): Promise<void> {
  const uniqueKeys = [...new Set(storageKeys.filter((k) => k.trim().length > 0))];
  const targetIds = options?.attachmentIds !== undefined ? new Set(options.attachmentIds) : undefined;
  for (const key of uniqueKeys) {
    let normalized: string;
    try {
      normalized = normalizeAndValidateStorageKey(key);
    } catch (err) {
      deps.logger?.warn(
        { err, storageKey: key },
        "Skipping invalid blob storage key during cleanup",
      );
      continue;
    }
    const rawWorkspaceId = normalized.split("/", 1)[0];
    if (!rawWorkspaceId) {
      deps.logger?.warn({ storageKey: key }, "Skipping blob storage key without workspace prefix");
      continue;
    }
    const workspaceId = asWorkspaceId(rawWorkspaceId);
    await withWorkspaceBlobLock(workspaceId, async () => {
      const hasDraftSelector =
        targetIds !== undefined ? targetIds.size > 0 : Boolean(options?.actorKey);
      if (hasDraftSelector) {
        const matching = await deps.kernel.blob.listLiveAttachmentsByStorageKey(
          workspaceId,
          normalized,
        );
        for (const draft of matching) {
          if (draft.draftLeaseExpiresAt === null) continue;
          if (targetIds !== undefined && !targetIds.has(draft.id)) continue;
          if (options?.actorKey && draft.uploadedByActorKey !== options.actorKey) continue;
          await deps.kernel.tx.runInTx(() =>
            deps.kernel.blob.deleteAttachment(workspaceId, draft.id),
          );
        }
      }
      await releaseBlobIfUnreferencedLocked(deps, workspaceId, normalized);
    });
  }
}
