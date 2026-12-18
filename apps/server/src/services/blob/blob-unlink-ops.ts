import { asWorkspaceId } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { cancelLiveIntentPendingUnlinks } from "../attachment-orphan-gc.ts";
import { quarantineAndUnlinkBlob, withWorkspaceBlobLock } from "../blob-workspace-lock.ts";

/**
 * Moves a blob storage key into quarantine, unlinks it when possible, and keeps the durable
 * pending-unlink ledger synchronized so startup recovery cleans up failed unlinks safely.
 */
export async function quarantineAndSyncPendingUnlink(
  kernel: Pick<InkadeDbKernel, "blob">,
  attachmentsRoot: string,
  workspaceId: string,
  storageKey: string,
  nowIsoValue: string,
): Promise<void> {
  const scopedWorkspaceId = asWorkspaceId(workspaceId);
  const outcome = await quarantineAndUnlinkBlob(attachmentsRoot, storageKey);
  if (!outcome.unlinked) {
    await kernel.blob.recordPendingBlobUnlink(
      scopedWorkspaceId,
      storageKey,
      outcome.quarantinePath,
      nowIsoValue,
      outcome.errorCode,
    );
    return;
  }
  await kernel.blob.deletePendingBlobUnlink(scopedWorkspaceId, storageKey);
}

/**
 * Lock-safe rollback cleanup for content-addressed storage keys. Tombstones only the caller's own
 * still-draft rows when `actorKey` is specified, and quarantines the physical file only when no
 * live `blobs` row remains for that key (unless `forceUnlink` is explicitly set on tx rollback).
 */
export async function deleteBlobsByStorageKeysOp(
  deps: {
    readonly kernel: Pick<InkadeDbKernel, "tx" | "blob">;
    readonly attachmentsRoot: string;
    readonly nowIso: () => string;
  },
  storageKeys: readonly string[],
  options?: { readonly actorKey?: string | null; readonly forceUnlink?: boolean | undefined },
): Promise<void> {
  const uniqueKeys = [...new Set(storageKeys.filter((k) => k.trim().length > 0))];
  for (const key of uniqueKeys) {
    const rawWorkspaceId = key.split("/", 1)[0];
    if (!rawWorkspaceId) continue;
    const workspaceId = asWorkspaceId(rawWorkspaceId);
    await withWorkspaceBlobLock(workspaceId, async () => {
      if (options?.forceUnlink) {
        await quarantineAndSyncPendingUnlink(
          deps.kernel,
          deps.attachmentsRoot,
          workspaceId,
          key,
          deps.nowIso(),
        );
        return;
      }
      const allRows = await deps.kernel.blob.listAttachments(workspaceId);
      const matching = allRows.filter((row) => row.storageKey === key && row.deletedAt === null);
      if (options?.actorKey) {
        for (const draft of matching) {
          if (draft.draftLeaseExpiresAt === null || draft.uploadedByActorKey !== options.actorKey) {
            continue;
          }
          await deps.kernel.tx.runInTx(() =>
            deps.kernel.blob.deleteAttachment(workspaceId, draft.id),
          );
        }
      }
      const stillLive = (await deps.kernel.blob.listAttachments(workspaceId)).some(
        (row) => row.storageKey === key && row.deletedAt === null,
      );
      if (stillLive) {
        await cancelLiveIntentPendingUnlinks(deps.kernel, workspaceId, key);
        return;
      }
      await quarantineAndSyncPendingUnlink(
        deps.kernel,
        deps.attachmentsRoot,
        workspaceId,
        key,
        deps.nowIso(),
      );
    });
  }
}
