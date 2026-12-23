import type { AttachmentId, AttachmentRecord, DocumentId } from "@inkade/core";
import type {
  ExternalBlobStorage,
  LocalOutboxStore,
  LocalPendingBlobRecord,
  LocalReplicaStore,
  OutboxMutationRecord,
  SyncDiagnosticEntry,
  SyncTransport,
} from "../types/index.ts";
import {
  collectAllReferencedAttachmentIds,
  collectReferencedAttachmentIdsForDocument,
} from "./attachment-refs.ts";
import { CORE_ENTITY_TYPES, SYNC_OP_NAMES } from "@inkade/core/pure";

export const DEFAULT_ORPHAN_BLOB_GRACE_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_ORPHAN_SIDECAR_GRACE_MS = 15 * 60 * 1000;

export interface AttachmentSyncManagerDeps {
  readonly outboxStore: LocalOutboxStore;
  readonly replicaStore: LocalReplicaStore;
  readonly transport: SyncTransport;
  readonly externalBlobStorage?: ExternalBlobStorage | undefined;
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

export interface ReapOrphanedExternalSidecarsOptions {
  readonly nowMs: number;
  /**
   * Must be `true` only while holding the namespace leader lock (e.g. Web Locks).
   * Non-leader tabs skip immediately to avoid deleting sidecars staged by the leader.
   */
  readonly isLeader: boolean;
  /**
   * Caller-supplied flag indicating an external sidecar `put` -> SQLite commit sequence is in
   * flight. Because OPFS directory `keys()` and IDB `getAllKeys()` do not expose reliable write
   * mtimes, callers without `getRefLastModifiedMs` MUST invoke this only during a quiescent
   * leader maintenance window with no concurrent `stageBlobBytes`.
   */
  readonly hasInFlightBlobStaging?: boolean | undefined;
  readonly externalBlobStorage?: ExternalBlobStorage | undefined;
  readonly graceMs?: number | undefined;
  /**
   * Optional per-ref timestamp lookup. When provided, refs younger than `graceMs` or whose
   * timestamp is missing/non-finite are skipped fail-closed.
   */
  readonly getRefLastModifiedMs?: ((ref: string) => Promise<number | null> | number | null) | undefined;
}

export interface OrphanSidecarReapResult {
  readonly skippedReason: "not_leader" | "staging_in_flight" | "unsupported" | null;
  readonly scannedCount: number;
  readonly skippedRecentCount: number;
  readonly deletedCount: number;
  readonly failedCount: number;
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

  private async appendGcDiagnosticSafely(entry: SyncDiagnosticEntry): Promise<void> {
    await this.deps.outboxStore.appendDiagnostic(entry).catch(() => undefined);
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
      await this.appendGcDiagnosticSafely({
        id: `gc_del_err_${attachmentId}_${nowMs}`,
        timestamp: nowIso,
        level: "warn",
        phase: "gc",
        message: `Failed to delete expired blob ${attachmentId}: ${message}`,
      });
      return false;
    }
    try {
      await onAttachmentEvicted?.(attachmentId);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.appendGcDiagnosticSafely({
        id: `gc_evict_cb_err_${attachmentId}_${nowMs}`,
        timestamp: nowIso,
        level: "warn",
        phase: "gc",
        message: `Failed to notify eviction callback for blob ${attachmentId}: ${message}`,
      });
      return true;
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

  /**
   * Reaps external OPFS/IDB sidecar entries not referenced by `local_pending_blobs`.
   *
   * Safety invariant: OPFS `keys()` and IDB `getAllKeys()` do not provide reliable write mtimes,
   * so callers without `getRefLastModifiedMs` MUST only run this while holding the namespace
   * leader lock (`isLeader: true`) and with no concurrent `stageBlobBytes` -> SQLite commit in flight.
   */
  async reapOrphanedExternalSidecars(
    options: ReapOrphanedExternalSidecarsOptions,
  ): Promise<OrphanSidecarReapResult> {
    if (!options.isLeader) {
      return {
        skippedReason: "not_leader",
        scannedCount: 0,
        skippedRecentCount: 0,
        deletedCount: 0,
        failedCount: 0,
      };
    }
    if (
      options.hasInFlightBlobStaging === true ||
      this.deps.outboxStore.hasInFlightBlobStaging?.() === true
    ) {
      return {
        skippedReason: "staging_in_flight",
        scannedCount: 0,
        skippedRecentCount: 0,
        deletedCount: 0,
        failedCount: 0,
      };
    }
    const storage = options.externalBlobStorage ?? this.deps.externalBlobStorage;
    if (!storage?.listNamespaceRefs || !this.deps.outboxStore.listActiveBlobStorageRefs) {
      return {
        skippedReason: "unsupported",
        scannedCount: 0,
        skippedRecentCount: 0,
        deletedCount: 0,
        failedCount: 0,
      };
    }

    const graceMs = options.graceMs ?? DEFAULT_ORPHAN_SIDECAR_GRACE_MS;
    const nowIso = new Date(options.nowMs).toISOString();
    const [namespaceRefs, activeRefs] = await Promise.all([
      storage.listNamespaceRefs(this.deps.outboxStore.namespace),
      this.deps.outboxStore.listActiveBlobStorageRefs(),
    ]);

    let skippedRecentCount = 0;
    let deletedCount = 0;
    let failedCount = 0;
    for (const ref of namespaceRefs) {
      if (activeRefs.has(ref)) continue;
      if (options.getRefLastModifiedMs) {
        const mtimeMs = await options.getRefLastModifiedMs(ref);
        if (mtimeMs === null || !Number.isFinite(mtimeMs) || options.nowMs - mtimeMs < graceMs) {
          skippedRecentCount += 1;
          continue;
        }
      }
      try {
        await storage.delete(ref);
        deletedCount += 1;
      } catch (err) {
        failedCount += 1;
        const message = err instanceof Error ? err.message : String(err);
        await this.appendGcDiagnosticSafely({
          id: `gc_sidecar_del_err_${options.nowMs}_${failedCount}`,
          timestamp: nowIso,
          level: "warn",
          phase: "gc",
          message: `Failed to delete orphaned sidecar ref ${ref}: ${message}`,
          detail: { ref },
        });
      }
    }

    if (deletedCount > 0) {
      await this.appendGcDiagnosticSafely({
        id: `gc_sidecar_reap_${options.nowMs}`,
        timestamp: nowIso,
        level: "info",
        phase: "gc",
        message: `Reaped ${deletedCount} orphaned external blob sidecar(s)`,
        detail: {
          scannedCount: namespaceRefs.length,
          deletedCount,
          skippedRecentCount,
          failedCount,
        },
      });
    }

    return {
      skippedReason: null,
      scannedCount: namespaceRefs.length,
      skippedRecentCount,
      deletedCount,
      failedCount,
    };
  }
}

export type PendingBlobLookup = LocalPendingBlobRecord;
