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
import { CORE_ENTITY_TYPES, SYNC_OP_NAMES } from "@inkade/core";

export const DEFAULT_ORPHAN_BLOB_GRACE_MS = 24 * 60 * 60 * 1000;

export interface AttachmentSyncManagerDeps {
  readonly outboxStore: LocalOutboxStore;
  readonly replicaStore: LocalReplicaStore;
  readonly transport: SyncTransport;
  readonly onAttachmentEvicted?: ((attachmentId: AttachmentId) => void | Promise<void>) | undefined;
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
  readonly onAttachmentEvicted?: ((attachmentId: AttachmentId) => void | Promise<void>) | undefined;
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
    const [blobSummaries, mutations] = await Promise.all([
      this.deps.outboxStore.listPendingBlobSummaries(),
      this.deps.outboxStore.listMutations(),
    ]);
    const nowIso = new Date(options.nowMs).toISOString();
    const pendingCreateDocIds = new Set<DocumentId>(
      mutations
        .filter(
          (
            m,
          ): m is OutboxMutationRecord & {
            readonly op: Extract<OutboxMutationRecord["op"], { op: "object.upsert" }> & {
              readonly entityType: "document";
            };
          } => m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === CORE_ENTITY_TYPES.byKey.Document,
        )
        .map((m) => m.op.entityId),
    );

    const uploadedIds: AttachmentId[] = [];
    const deferredIds: AttachmentId[] = [];
    const orphanedIds: AttachmentId[] = [];

    for (const summary of blobSummaries) {
      // `uploading` is a resumable state, not a terminal one: the row is written durably *before*
      // the network call and only reverted by the same call's `catch`. If the process dies mid-
      // upload (tab close, mobile suspension, WebView kill) nothing else ever picks the blob up
      // again, so the attachment would 404 forever. The server upload is idempotent by
      // `attachmentId` + `sha256`, so a stuck `uploading` row is safe to retry here.
      if (summary.status === "uploaded") {
        continue;
      }
      if (options.signal?.aborted) {
        break;
      }

      // Enforce strict document.create first -> blob upload second ordering.
      if (summary.documentId !== null && pendingCreateDocIds.has(summary.documentId)) {
        deferredIds.push(summary.attachmentId);
        continue;
      }

      // Verify blob is still referenced in latest doc/outbox content before uploading.
      if (summary.documentId !== null) {
        const referenced = await collectReferencedAttachmentIdsForDocument(
          summary.documentId,
          this.deps.replicaStore,
          mutations,
        );
        if (!referenced.has(summary.attachmentId)) {
          if (summary.orphanedAt === null) {
            await this.deps.outboxStore.updatePendingBlob(summary.attachmentId, {
              orphanedAt: nowIso,
            });
          }
          orphanedIds.push(summary.attachmentId);
          continue;
        }
      }

      if (summary.orphanedAt !== null) {
        await this.deps.outboxStore.updatePendingBlob(summary.attachmentId, {
          orphanedAt: null,
        });
      }

      await this.deps.outboxStore.updatePendingBlob(summary.attachmentId, {
        status: "uploading",
        lastError: null,
      });

      try {
        const blob = await this.deps.outboxStore.getPendingBlob(summary.attachmentId);
        if (!blob) {
          continue;
        }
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
        await this.deps.outboxStore.updatePendingBlob(summary.attachmentId, {
          status: "uploaded",
          lastError: null,
        });
        uploadedIds.push(summary.attachmentId);
        await options.onUploaded?.(summary.attachmentId, res.attachment);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        await this.deps.outboxStore.updatePendingBlob(summary.attachmentId, {
          status: "pending_upload",
          lastError: message,
        });
        throw err;
      }
    }

    return { uploadedIds, deferredIds, orphanedIds };
  }

  private async tryDeleteExpiredBlob(
    attachmentId: AttachmentId,
    nowMs: number,
    nowIso: string,
    onAttachmentEvicted: RunOrphanBlobGcOptions["onAttachmentEvicted"],
  ): Promise<boolean> {
    try {
      await this.deps.outboxStore.deletePendingBlob(attachmentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.deps.outboxStore
        .appendDiagnostic({
          id: `gc_del_err_${attachmentId}_${nowMs}`,
          timestamp: nowIso,
          level: "warn",
          phase: "gc",
          message: `Failed to delete expired blob ${attachmentId}: ${message}`,
        })
        .catch(() => undefined);
      return false;
    }
    try {
      await onAttachmentEvicted?.(attachmentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.deps.outboxStore
        .appendDiagnostic({
          id: `gc_evict_cb_err_${attachmentId}_${nowMs}`,
          timestamp: nowIso,
          level: "warn",
          phase: "gc",
          message: `Failed to notify eviction callback for blob ${attachmentId}: ${message}`,
        })
        .catch(() => undefined);
    }
    return true;
  }

  async runOrphanBlobGc(options: RunOrphanBlobGcOptions): Promise<OrphanBlobGcResult> {
    const graceMs = options.graceMs ?? DEFAULT_ORPHAN_BLOB_GRACE_MS;
    const nowIso = new Date(options.nowMs).toISOString();
    const onAttachmentEvicted = options.onAttachmentEvicted ?? this.deps.onAttachmentEvicted;
    const [blobSummaries, mutations] = await Promise.all([
      this.deps.outboxStore.listPendingBlobSummaries(),
      this.deps.outboxStore.listMutations(),
    ]);

    const docRefCache = new Map<DocumentId, Set<AttachmentId>>();
    let globalRefs: Set<AttachmentId> | null = null;
    let markedOrphanCount = 0;
    let revivedCount = 0;
    let deletedCount = 0;

    for (const summary of blobSummaries) {
      if (summary.status === "uploaded") {
        const createdAtMs = Date.parse(summary.createdAt);
        const orphanAtMs = summary.orphanedAt !== null ? Date.parse(summary.orphanedAt) : Number.NaN;
        const createdExpired = Number.isFinite(createdAtMs) && options.nowMs - createdAtMs >= graceMs;
        const orphanExpired = Number.isFinite(orphanAtMs) && options.nowMs - orphanAtMs >= graceMs;
        if (createdExpired || orphanExpired) {
          if (await this.tryDeleteExpiredBlob(summary.attachmentId, options.nowMs, nowIso, onAttachmentEvicted)) {
            deletedCount += 1;
          }
        }
        continue;
      }

      let isReferenced = options.isInUndoStack?.(summary.attachmentId) ?? false;
      if (!isReferenced) {
        if (summary.documentId !== null) {
          let docRefs = docRefCache.get(summary.documentId);
          if (!docRefs) {
            docRefs = await collectReferencedAttachmentIdsForDocument(
              summary.documentId,
              this.deps.replicaStore,
              mutations,
            );
            docRefCache.set(summary.documentId, docRefs);
          }
          isReferenced = docRefs.has(summary.attachmentId);
        } else {
          if (globalRefs === null) {
            globalRefs = await collectAllReferencedAttachmentIds(
              this.deps.replicaStore,
              mutations,
            );
          }
          isReferenced = globalRefs.has(summary.attachmentId);
        }
      }

      if (isReferenced) {
        if (summary.orphanedAt !== null) {
          await this.deps.outboxStore.updatePendingBlob(summary.attachmentId, {
            orphanedAt: null,
          });
          revivedCount += 1;
        }
        continue;
      }

      if (summary.orphanedAt === null) {
        await this.deps.outboxStore.updatePendingBlob(summary.attachmentId, {
          orphanedAt: nowIso,
        });
        markedOrphanCount += 1;
        continue;
      }

      const orphanedAtMs = Date.parse(summary.orphanedAt);
      if (Number.isFinite(orphanedAtMs) && options.nowMs - orphanedAtMs >= graceMs) {
        if (await this.tryDeleteExpiredBlob(summary.attachmentId, options.nowMs, nowIso, onAttachmentEvicted)) {
          deletedCount += 1;
        }
      }
    }

    return { markedOrphanCount, revivedCount, deletedCount };
  }
}

export type PendingBlobLookup = LocalPendingBlobRecord;
