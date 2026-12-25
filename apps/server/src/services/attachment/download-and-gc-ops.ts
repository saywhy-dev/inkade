import {
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  type AttachmentId,
  type AttachmentRecord,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { sha256Hex } from "../../auth/tokens.ts";
import type { Principal } from "../../types.ts";
import {
  isAttachmentReferencedByRecentReadableDocument,
  retryPendingBlobUnlinksWithIntent,
  type AttachmentOrphanGcContext,
} from "../attachment-orphan-gc.ts";
import { MAX_PDF_BYTES } from "../blob/blob-limits.ts";
import { releaseBlobIfUnreferenced } from "../blob/blob-unlink-ops.ts";
import {
  normalizeAndValidateStorageKey,
  type ResolvedBlobHandle,
} from "../blob/object-store.ts";
import {
  assertNonEmptyWritePrincipal,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import { findAuthorizedOrphanCandidatesOp } from "./binding-ops.ts";
import type { AttachmentOpsContext } from "./types.ts";

export async function resolveDownloadBlobOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  attachmentId: AttachmentId,
): Promise<ResolvedBlobHandle> {
  let attachment: AttachmentRecord;
  try {
    attachment = await ops.getAttachment(principal, attachmentId);
  } catch (err) {
    if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
      const uploading = await isAttachmentReferencedByRecentReadableDocument(
        ops.kernel,
        principal,
        attachmentId,
      );
      if (uploading) {
        throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" is still uploading`, {
          attachmentStatus: "uploading",
        });
      }
    }
    throw err;
  }
  const storageKey = normalizeAndValidateStorageKey(attachment.storageKey, principal.workspaceId);
  const head = await ops.blobStore.head(storageKey);
  if (!head) {
    throw new InkadeError("NOT_FOUND", `Attachment blob "${attachmentId}" is missing on disk`);
  }
  return {
    attachment,
    storageKey,
    store: ops.blobStore,
    head,
  };
}

export async function downloadAttachmentOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  attachmentId: AttachmentId,
): Promise<{ readonly attachment: AttachmentRecord; readonly bytes: Uint8Array }> {
  const { attachment, storageKey } = await resolveDownloadBlobOp(ops, principal, attachmentId);
  const maxReadBytes = Math.max(ops.maxBytes, MAX_PDF_BYTES);
  const bytes = await ops.blobStore.getBytes(storageKey, maxReadBytes);
  if (!bytes) {
    throw new InkadeError("NOT_FOUND", `Attachment blob "${attachmentId}" is missing on disk`);
  }
  const actualHash = await sha256Hex(bytes);
  if (actualHash !== attachment.sha256) {
    throw new InkadeError("INTERNAL_ERROR", `Attachment "${attachmentId}" failed SHA-256 check`);
  }
  return { attachment, bytes };
}

export async function resolvePublicBlobByIdOp(
  ops: AttachmentOpsContext,
  workspaceId: Principal["workspaceId"],
  attachmentId: AttachmentId,
): Promise<ResolvedBlobHandle> {
  const attachment = await ops.kernel.blob.getAttachmentById(workspaceId, attachmentId);
  if (!attachment) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
  }
  const storageKey = normalizeAndValidateStorageKey(attachment.storageKey, workspaceId);
  const head = await ops.blobStore.head(storageKey);
  if (!head) {
    throw new InkadeError("NOT_FOUND", `Attachment blob "${attachmentId}" is missing on disk`);
  }
  return {
    attachment,
    storageKey,
    store: ops.blobStore,
    head,
  };
}

/** Tombstones a blob and releases its physical file only when it was the final live row. */
export async function deleteAttachmentOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  attachmentId: AttachmentId,
  ctx?: ExecutionContext,
): Promise<{ readonly releasableStorageKey: string | null }> {
  assertNonEmptyWritePrincipal(principal, "delete attachment");
  // Authorization: only a principal that can read the blob through a live binding may delete it.
  await ops.getAttachment(principal, attachmentId);
  const deleted = await ops.kernel.tx.runInTx(() =>
    ops.kernel.blob.deleteAttachment(principal.workspaceId, attachmentId),
  );
  if (deleted.releasableStorageKey !== null) {
    const storageKey = deleted.releasableStorageKey;
    const release = (): Promise<void> =>
      releaseBlobIfUnreferenced(ops.blobReleaseDeps(), principal.workspaceId, storageKey);
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueCleanup("attachment.delete_quarantine", release);
    } else {
      await release();
    }
  }
  return { releasableStorageKey: deleted.releasableStorageKey };
}

export function buildAttachmentOrphanGcContext(
  ops: AttachmentOpsContext,
): AttachmentOrphanGcContext {
  return {
    kernel: {
      tx: ops.kernel.tx,
      blob: ops.kernel.blob,
      searchRag: ops.kernel.searchRag,
    },
    nowIso: () => ops.nowIso(),
    draftLeaseExpiryIso: () => ops.draftLeaseExpiryIso(),
    isUnrestrictedAdmin,
    resolvePrincipalActorKey,
    assertNonEmptyWritePrincipal,
    findAuthorizedOrphanCandidates: (principal, nowIso, attachmentIds) =>
      findAuthorizedOrphanCandidatesOp(ops, principal, nowIso, attachmentIds),
    deleteBlobsByStorageKeys: (keys) => ops.deleteBlobsByStorageKeys(keys),
    retryPendingUnlinks: (workspaceId, nowIsoValue) =>
      retryPendingBlobUnlinksWithIntent(ops.blobReleaseDeps(), workspaceId, nowIsoValue),
  };
}
