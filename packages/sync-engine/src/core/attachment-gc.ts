import type { AttachmentId, AttachmentRecord, DocumentId } from "@inkade/core";
import type {
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalReplicaStore,
  OutboxMutationRecord,
  SyncTransport,
} from "../types/index.ts";
import {
  collectAllReferencedAttachmentIds,
  collectReferencedAttachmentIdsForDocument,
} from "./attachment-refs.ts";

export const DEFAULT_ORPHAN_BLOB_GRACE_MS = 24 * 60 * 60 * 1000;

export interface AttachmentSyncManagerDeps {
  readonly outboxStore: LocalOutboxStore;
  readonly replicaStore: LocalReplicaStore;
  readonly transport: SyncTransport;
}

export interface FlushPendingBlobsOptions {
  readonly nowMs: number;
  readonly signal?: AbortSignal | undefined;
  readonly onUploaded?:
    | ((attachmentId: AttachmentId, attachment: AttachmentRecord) => void | Promise<void>)
    | undefined;
}

export interface RunOrphanBlobGcOptions {
  readonly nowMs: number;
  readonly graceMs?: number | undefined;
  readonly isInUndoStack?: ((id: AttachmentId) => boolean) | undefined;
}

export interface OrphanBlobGcResult {
  readonly markedOrphanCount: number;
  readonly revivedCount: number;
  readonly deletedCount: number;
}

/**
 * Coordinates create-first attachment blob uploads and 24-hour mark-and-sweep orphan GC.
 */
export class AttachmentSyncManager {
  constructor(private readonly deps: AttachmentSyncManagerDeps) {}

  async flushPendingBlobs(options: FlushPendingBlobsOptions): Promise<{
    readonly uploadedIds: readonly AttachmentId[];
    readonly deferredIds: readonly AttachmentId[];
    readonly orphanedIds: readonly AttachmentId[];
  }> {
    const [blobs, mutations] = await Promise.all([
      this.deps.outboxStore.listPendingBlobs(),
      this.deps.outboxStore.listMutations(),
    ]);
    const nowIso = new Date(options.nowMs).toISOString();
    const pendingCreateDocIds = new Set<DocumentId>(
      mutations
        .filter(
          (m): m is OutboxMutationRecord & {
            readonly op: Extract<OutboxMutationRecord["op"], { kind: "document.create" }>;
          } => m.op.kind === "document.create",
        )
        .map((m) => m.op.entityId),
    );

    const uploadedIds: AttachmentId[] = [];
    const deferredIds: AttachmentId[] = [];
    const orphanedIds: AttachmentId[] = [];

    for (const blob of blobs) {
      // `uploading` is a resumable state, not a terminal one: the row is written durably *before*
      // the network call and only reverted by the same call's `catch`. If the process dies mid-
      // upload (tab close, mobile suspension, WebView kill) nothing else ever picks the blob up
      // again, so the attachment would 404 forever. The server upload is idempotent by
      // `attachmentId` + `sha256`, so a stuck `uploading` row is safe to retry here.
      if (blob.status === "uploaded") {
        continue;
      }
      if (options.signal?.aborted) {
        break;
      }

      // Enforce strict document.create first -> blob upload second ordering.
      if (blob.documentId !== null && pendingCreateDocIds.has(blob.documentId)) {
        deferredIds.push(blob.attachmentId);
        continue;
      }

      // Verify blob is still referenced in latest doc/outbox content before uploading.
      if (blob.documentId !== null) {
        const referenced = await collectReferencedAttachmentIdsForDocument(
          blob.documentId,
          this.deps.replicaStore,
          mutations,
        );
        if (!referenced.has(blob.attachmentId)) {
          if (blob.orphanedAt === null) {
            await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
              orphanedAt: nowIso,
            });
          }
          orphanedIds.push(blob.attachmentId);
          continue;
        }
      }

      if (blob.orphanedAt !== null) {
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          orphanedAt: null,
        });
      }

      await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
        status: "uploading",
        lastError: null,
      });

      try {
        const res = await this.deps.transport.uploadAttachment(
          {
            id: blob.attachmentId,
            ...(blob.documentId !== null ? { documentId: blob.documentId } : {}),
            filename: blob.filename,
            mimeType: blob.mimeType,
            bytes: blob.bytes,
            sha256: blob.sha256,
          },
          options.signal ? { signal: options.signal } : undefined,
        );
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          status: "uploaded",
          lastError: null,
        });
        uploadedIds.push(blob.attachmentId);
        await options.onUploaded?.(blob.attachmentId, res.attachment);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          status: "pending_upload",
          lastError: message,
        });
        throw err;
      }
    }

    return { uploadedIds, deferredIds, orphanedIds };
  }

  async runOrphanBlobGc(options: RunOrphanBlobGcOptions): Promise<OrphanBlobGcResult> {
    const graceMs = options.graceMs ?? DEFAULT_ORPHAN_BLOB_GRACE_MS;
    const nowIso = new Date(options.nowMs).toISOString();
    const [blobs, mutations] = await Promise.all([
      this.deps.outboxStore.listPendingBlobs(),
      this.deps.outboxStore.listMutations(),
    ]);

    const docRefCache = new Map<DocumentId, Set<AttachmentId>>();
    let globalRefs: Set<AttachmentId> | null = null;
    let markedOrphanCount = 0;
    let revivedCount = 0;
    let deletedCount = 0;

    for (const blob of blobs) {
      if (blob.status === "uploaded") {
        const createdAtMs = Date.parse(blob.createdAt);
        const orphanAtMs = blob.orphanedAt !== null ? Date.parse(blob.orphanedAt) : Number.NaN;
        const createdExpired = Number.isFinite(createdAtMs) && options.nowMs - createdAtMs >= graceMs;
        const orphanExpired = Number.isFinite(orphanAtMs) && options.nowMs - orphanAtMs >= graceMs;
        if (createdExpired || orphanExpired) {
          await this.deps.outboxStore.deletePendingBlob(blob.attachmentId);
          deletedCount += 1;
        }
        continue;
      }

      let isReferenced = options.isInUndoStack?.(blob.attachmentId) ?? false;
      if (!isReferenced) {
        if (blob.documentId !== null) {
          let docRefs = docRefCache.get(blob.documentId);
          if (!docRefs) {
            docRefs = await collectReferencedAttachmentIdsForDocument(
              blob.documentId,
              this.deps.replicaStore,
              mutations,
            );
            docRefCache.set(blob.documentId, docRefs);
          }
          isReferenced = docRefs.has(blob.attachmentId);
        } else {
          if (globalRefs === null) {
            globalRefs = await collectAllReferencedAttachmentIds(
              this.deps.replicaStore,
              mutations,
            );
          }
          isReferenced = globalRefs.has(blob.attachmentId);
        }
      }

      if (isReferenced) {
        if (blob.orphanedAt !== null) {
          await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
            orphanedAt: null,
          });
          revivedCount += 1;
        }
        continue;
      }

      if (blob.orphanedAt === null) {
        await this.deps.outboxStore.updatePendingBlob(blob.attachmentId, {
          orphanedAt: nowIso,
        });
        markedOrphanCount += 1;
        continue;
      }

      const orphanedAtMs = Date.parse(blob.orphanedAt);
      if (Number.isFinite(orphanedAtMs) && options.nowMs - orphanedAtMs >= graceMs) {
        await this.deps.outboxStore.deletePendingBlob(blob.attachmentId);
        deletedCount += 1;
      }
    }

    return { markedOrphanCount, revivedCount, deletedCount };
  }
}

export type PendingBlobLookup = LocalPendingBlobRecord;
