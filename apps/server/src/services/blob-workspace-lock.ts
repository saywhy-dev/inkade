import { randomUUID } from "node:crypto";
import { mkdir, rename, rm } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import type { WorkspaceId } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";

/**
 * Per-workspace serialization for physical blob mutations (D4). Upload draft registration + `wx`
 * file creation, quarantine renames and `pending_blob_unlinks` retries all run under this mutex so
 * a concurrent GC sweep can never observe `liveRef = 0` for a file an upload is still writing.
 *
 * Inkade's SQLite server is single-process per workspace; `BEGIN IMMEDIATE` plus the durable
 * quarantine ledger covers crashes and cross-restart recovery.
 */
const workspaceBlobLocks = new Map<string, Promise<unknown>>();

export function withWorkspaceBlobLock<T>(
  workspaceId: string,
  task: () => Promise<T>,
): Promise<T> {
  const previous = workspaceBlobLocks.get(workspaceId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolveGate) => {
    release = resolveGate;
  });
  const chained = previous.then(() => gate);
  workspaceBlobLocks.set(workspaceId, chained);
  return previous.then(async () => {
    try {
      return await task();
    } finally {
      release();
      if (workspaceBlobLocks.get(workspaceId) === chained) {
        workspaceBlobLocks.delete(workspaceId);
      }
    }
  });
}

/** `<workspaceId>/sha256/<first 2 hex>/<sha256>` — one physical file per distinct byte hash. */
export function contentAddressedStorageKey(workspaceId: string, sha256: string): string {
  const digest = sha256.toLowerCase();
  return `${workspaceId}/sha256/${digest.slice(0, 2)}/${digest}`;
}

export function resolveBlobPath(attachmentsRoot: string, storageKey: string): string {
  const root = resolve(attachmentsRoot);
  const target = resolve(root, storageKey);
  const rootWithSep = root.endsWith(sep) ? root : `${root}${sep}`;
  if (!target.startsWith(rootWithSep)) {
    throw new Error("Invalid attachment storage key");
  }
  return target;
}

/** `.quarantine/<uniq>` — generation-scoped so a retry never touches a reuploaded storage key. */
function quarantineTargetPath(attachmentsRoot: string): { readonly absolute: string; readonly relative: string } {
  const relative = `.quarantine/${Date.now()}-${randomUUID()}`;
  return { absolute: resolveBlobPath(attachmentsRoot, relative), relative };
}

export interface QuarantinedBlob {
  readonly storageKey: string;
  readonly quarantinePath: string;
}

/**
 * Rename the physical file into quarantine first (so a concurrent re-upload of the same hash can
 * recreate the canonical path), then unlink the quarantined generation. Any unlink failure is
 * returned for durable retry; it can never delete a newer file at the canonical storage key.
 */
export async function quarantineAndUnlinkBlob(
  attachmentsRoot: string,
  storageKey: string,
): Promise<{ readonly quarantinePath: string; readonly unlinked: boolean; readonly errorCode: string | null }> {
  const source = resolveBlobPath(attachmentsRoot, storageKey);
  const target = quarantineTargetPath(attachmentsRoot);
  await mkdir(dirname(target.absolute), { recursive: true });
  try {
    await rename(source, target.absolute);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      // Already gone (e.g. a previous crash between rename and unlink): nothing to retry.
      return { quarantinePath: target.relative, unlinked: true, errorCode: null };
    }
    throw err;
  }
  try {
    await rm(target.absolute, { force: true });
    return { quarantinePath: target.relative, unlinked: true, errorCode: null };
  } catch (err) {
    return {
      quarantinePath: target.relative,
      unlinked: false,
      errorCode: (err as NodeJS.ErrnoException).code ?? "UNLINK_FAILED",
    };
  }
}

/** Retries only the recorded quarantined generation of a failed unlink. */
export async function retryPendingBlobUnlinks(
  kernel: Pick<InkadeDbKernel, "blob">,
  attachmentsRoot: string,
  workspaceId: string,
  nowIsoValue: string,
): Promise<void> {
  const scopedWorkspaceId = workspaceId as WorkspaceId;
  const pending = await kernel.blob.listPendingBlobUnlinks(scopedWorkspaceId);
  for (const entry of pending) {
    try {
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

/** Attachment root resolution shared by the service and the GC context. */
export function resolveAttachmentsRoot(blobStorageDir: string): string {
  const resolved = resolve(blobStorageDir);
  return basename(resolved) === "attachments" ? resolved : resolve(resolved, "attachments");
}
