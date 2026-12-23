import { and, asc, desc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import {
  asSpaceId,
  ATTACHMENT_EXTRACTION_STATUSES,
  CORE_ENTITY_TYPES,
  createId,
  getEntitySyncMetadata,
  ID_PREFIXES,
  InkadeError,
  SYNC_CHANGELOG_OPS,
  type AssetKind,
  type AttachmentExtractionStatus,
  type AttachmentId,
  type AttachmentRecord,
  type BlobDerivativeKind,
  type BlobDerivativeRecord,
  type BlobExtractionErrorCode,
  type DocumentArtifact,
  type DocumentArtifactId,
  type DocumentArtifactSummary,
  type DocumentAsset,
  type DocumentAssetId,
  type DocumentId,
  type SyncChangelogOp,
  type WorkspaceId,
} from "@inkade/core";
import {
  blobDerivatives,
  blobs,
  documentArtifacts,
  documentAssets,
  outlineNodes as documentNodes,
  objects,
  pendingBlobUnlinks,
} from "../../../../schema/sqlite.ts";
import { claimAttachmentRowSync } from "../../attachment-claim.ts";
import {
  deleteSearchIndexByPrefixSync,
  loadExtractedTextDerivativeMapSync,
  nowIso,
  syncToPromise,
  type SqliteRepoContext,
} from "../../helpers/index.ts";
import {
  mapAttachmentRow,
  mapDocumentArtifactRow,
  mapDocumentArtifactSummaryRow,
  mapDocumentAssetRow,
} from "../../mappers/entities.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "../../sync-tracker.ts";
import type {
  CreateAttachmentInput,
  CreateDocumentArtifactRepoInput,
  CreateDocumentAssetInput,
  FindOrphanCandidatesOptions,
  GetAttachmentOptions,
  ListAttachmentsOptions,
  ReclaimOrphanCandidatesResult,
  UpsertBlobDerivativeRepoInput,
  UpdateDocumentArtifactRepoPatch,
  UpdateDocumentAssetPatch,
} from "../blob.store.ts";

type BlobRow = typeof blobs.$inferSelect;
type DerivativeRow = typeof blobDerivatives.$inferSelect;

function hydrateDocumentAssetRowSync(ctx: SqliteRepoContext, row: typeof documentAssets.$inferSelect | undefined): DocumentAsset | null {
  if (!row) return null;
  const blob = ctx.db.select().from(blobs).where(eq(blobs.id, row.attachmentId)).get();
  return mapDocumentAssetRow(row, blob ?? null);
}

function emitAttachmentMetaSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, attachmentId: string, op: SyncChangelogOp, ts: string): void {
  recordSyncChangeSync(ctx.sqlite, workspaceId, [{ entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, entityId: attachmentId, op, scopeRootType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, scopeRootId: attachmentId, occurredAt: ts }], ts);
}

function emitDocumentAssetSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, assetId: string, companionDocumentId: string | null, op: SyncChangelogOp, ts: string): void {
  const docMeta = companionDocumentId ? lookupDocumentMetaForSync(ctx.sqlite, workspaceId, companionDocumentId) : null;
  if (op === SYNC_CHANGELOG_OPS.byKey.Put && companionDocumentId && (!docMeta || docMeta.trashedAt !== null)) return;
  recordSyncChangeSync(
    ctx.sqlite,
    workspaceId,
    [{ entityType: CORE_ENTITY_TYPES.byKey.DocumentAsset, entityId: assetId, op, scopeRootType: companionDocumentId ? "document" : "document_asset", scopeRootId: companionDocumentId ?? assetId, spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null, entitySubtype: op === SYNC_CHANGELOG_OPS.byKey.Put ? (docMeta?.kind ?? null) : null, visibility: op === SYNC_CHANGELOG_OPS.byKey.Put ? (docMeta?.visibility ?? null) : null, occurredAt: ts }],
    ts,
  );
}

function emitDocumentArtifactSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, artifactId: string, documentId: string, op: SyncChangelogOp, ts: string): void {
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, documentId);
  if (op === SYNC_CHANGELOG_OPS.byKey.Put && (!docMeta || docMeta.trashedAt !== null)) return;
  recordSyncChangeSync(
    ctx.sqlite,
    workspaceId,
    [{ entityType: CORE_ENTITY_TYPES.byKey.DocumentArtifact, entityId: artifactId, op, scopeRootType: CORE_ENTITY_TYPES.byKey.Document, scopeRootId: documentId, spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null, entitySubtype: op === SYNC_CHANGELOG_OPS.byKey.Put ? (docMeta?.kind ?? null) : null, visibility: op === SYNC_CHANGELOG_OPS.byKey.Put ? (docMeta?.visibility ?? null) : null, occurredAt: ts }],
    ts,
  );
}

/** Nulls tombstoned covers and bumps the owning object's version (D0/D4). */
export function clearCoverBlobSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, blobIds: readonly string[], ts: string): void {
  if (blobIds.length === 0) return;
  const affected = ctx.db
    .select({ id: objects.id, typeId: objects.typeId, spaceId: objects.spaceId, version: objects.version, visibility: objects.visibility })
    .from(objects)
    .where(and(eq(objects.workspaceId, workspaceId), inArray(objects.coverBlobId, [...blobIds]), isNull(objects.deletedAt)))
    .all();
  if (affected.length === 0) return;
  ctx.db
    .update(objects)
    .set({ coverBlobId: null, updatedAt: ts })
    .where(and(eq(objects.workspaceId, workspaceId), inArray(objects.coverBlobId, [...blobIds])))
    .run();
  ctx.sqlite
    .query(
      `UPDATE objects SET version = version + 1
       WHERE workspace_id = ? AND id IN (${affected.map(() => "?").join(",")})`,
    )
    .run(workspaceId, ...affected.map((row) => row.id));
  recordSyncChangeSync(
    ctx.sqlite,
    workspaceId,
    affected.map((row) => {
      const descriptor = getEntitySyncMetadata(row.typeId);
      const scopeRootType = descriptor?.cvrRoot ? row.typeId : (row.typeId === CORE_ENTITY_TYPES.byKey.OutlineNode ? "document" : row.typeId);
      const scopeRootId = row.typeId === CORE_ENTITY_TYPES.byKey.OutlineNode
        ? (ctx.db
            .select({ documentId: documentNodes.documentId })
            .from(documentNodes)
            .where(eq(documentNodes.id, row.id))
            .get()?.documentId ?? row.id)
        : row.id;
      return {
        entityType: row.typeId,
        entityId: row.id,
        op: "put" as const,
        scopeRootType,
        scopeRootId,
        spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
        visibility: row.visibility,
        occurredAt: ts,
      };
    }),
    ts,
  );
}

function remainingLiveRowsSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, storageKey: string): number {
  const row = ctx.sqlite
    .query<{ cnt: number }, [string, string]>(
      "SELECT COUNT(*) AS cnt FROM blobs WHERE workspace_id = ? AND storage_key = ? AND deleted_at IS NULL",
    )
    .get(workspaceId, storageKey);
  return Number(row?.cnt ?? 0);
}

function mapBlobWithDerivative(ctx: SqliteRepoContext, row: BlobRow): AttachmentRecord {
  const derivative = ctx.db
    .select()
    .from(blobDerivatives)
    .where(
      and(
        eq(blobDerivatives.workspaceId, row.workspaceId),
        eq(blobDerivatives.blobId, row.id),
        eq(blobDerivatives.kind, "extracted_text"),
      ),
    )
    .get();
  return mapAttachmentRow(row, derivative ?? null);
}

/**
 * The single orphan-classification query (D4/D5): one indexed statement over `blobs` with
 * `NOT EXISTS` guards for leases, active bindings on live/trashed-recoverable objects, covers,
 * and document assets. No prose/body table is ever scanned and no `ref_count` is stored.
 */
function findOrphanCandidateRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  nowIsoValue: string,
  options?: FindOrphanCandidatesOptions,
): BlobRow[] {
  const scopedIds = options?.attachmentIds;
  if (scopedIds !== undefined && scopedIds.length === 0) return [];
  const idFilter = scopedIds === undefined ? "" : ` AND b.id IN (${scopedIds.map(() => "?").join(",")})`;
  return ctx.sqlite
    .query<BlobRow, string[]>(
      `SELECT b.id, b.workspace_id AS workspaceId, b.lifecycle, b.mime_type AS mimeType,
              b.byte_size AS byteSize, b.sha256, b.storage_key AS storageKey, b.filename,
              b.uploaded_by_actor_key AS uploadedByActorKey,
              b.created_at AS createdAt, b.updated_at AS updatedAt,
              b.draft_lease_expires_at AS draftLeaseExpiresAt, b.deleted_at AS deletedAt
       FROM blobs b
       WHERE b.workspace_id = ?
         AND b.deleted_at IS NULL
         AND (b.draft_lease_expires_at IS NULL OR b.draft_lease_expires_at <= ?)
         AND NOT EXISTS (
           SELECT 1 FROM object_blobs ob
           INNER JOIN objects o ON o.type_id = ob.object_type AND o.id = ob.object_id
           WHERE ob.blob_id = b.id AND ob.deleted_at IS NULL AND o.deleted_at IS NULL
         )
         AND NOT EXISTS (
           SELECT 1 FROM objects o WHERE o.cover_blob_id = b.id AND o.deleted_at IS NULL
         )
         AND NOT EXISTS (
           SELECT 1 FROM document_assets da
           WHERE da.attachment_id = b.id
             AND (da.companion_document_id IS NULL OR EXISTS (
               SELECT 1 FROM objects o
               WHERE o.type_id = 'document' AND o.id = da.companion_document_id AND o.deleted_at IS NULL
             ))
         )
         AND NOT EXISTS (
           SELECT 1 FROM document_revisions dr
           INNER JOIN objects host ON host.type_id = 'document' AND host.id = dr.document_id
           WHERE host.workspace_id = b.workspace_id
             AND (
               instr(dr.content_markdown, b.id) > 0
               OR instr(COALESCE(dr.outline_snapshot_json, ''), b.id) > 0
             )
         )
         AND NOT EXISTS (
           SELECT 1 FROM document_artifacts art
           WHERE art.workspace_id = b.workspace_id
             AND instr(art.sources_json, b.id) > 0
         )
         ${idFilter}
       ORDER BY b.created_at DESC`,
    )
    .all(workspaceId, nowIsoValue, ...(scopedIds ?? []));
}

function mapDerivative(row: DerivativeRow): BlobDerivativeRecord {
  return {
    id: row.id as BlobDerivativeRecord["id"],
    blobId: row.blobId as BlobDerivativeRecord["blobId"],
    workspaceId: row.workspaceId as BlobDerivativeRecord["workspaceId"],
    kind: row.kind,
    payloadJson: row.payloadJson,
    byteSize: row.byteSize,
    errorCode: row.errorCode,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function createAttachmentOps(ctx: SqliteRepoContext) {
  return {

  createAttachment(workspaceId: WorkspaceId, input: CreateAttachmentInput): Promise<AttachmentRecord> {
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const draftLeaseExpiresAt = input.draftLeaseExpiresAt ?? null;
      const attachmentId = input.id ?? createId(ID_PREFIXES.attachment);
      const existing = ctx.db.select().from(blobs).where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, attachmentId))).get();
      if (existing) {
        if (existing.deletedAt === null) {
          throw new InkadeError("CONFLICT", `Attachment "${attachmentId}" already exists`, { attachmentStatus: "live" });
        }
        const revived = ctx.db
          .update(blobs)
          .set({
            mimeType: input.mimeType, byteSize: input.byteSize, sha256: input.sha256,
            storageKey: input.storageKey, filename: input.filename,
            lifecycle: "draft", uploadedByActorKey: input.uploadedByActorKey ?? null,
            draftLeaseExpiresAt, deletedAt: null, updatedAt: ts,
          })
          .where(eq(blobs.id, attachmentId))
          .returning()
          .get();
        emitAttachmentMetaSync(ctx, workspaceId, attachmentId, "put", ts);
        return mapBlobWithDerivative(ctx, revived);
      }
      const row: typeof blobs.$inferSelect = {
        id: attachmentId, workspaceId, mimeType: input.mimeType, byteSize: input.byteSize,
        sha256: input.sha256, storageKey: input.storageKey, filename: input.filename,
        lifecycle: input.draftLeaseExpiresAt ? "draft" : "live",
        uploadedByActorKey: input.uploadedByActorKey ?? null,
        createdAt: ts, updatedAt: ts, draftLeaseExpiresAt, deletedAt: null,
      };
      ctx.db.insert(blobs).values(row).run();
      emitAttachmentMetaSync(ctx, workspaceId, row.id, "put", ts);
      // Fresh insert: no blob_derivatives row can exist yet.
      return mapAttachmentRow(row, null);
    });
  },

  getAttachmentById(workspaceId: WorkspaceId, attachmentId: AttachmentId, options?: GetAttachmentOptions): Promise<AttachmentRecord | null> {
    return syncToPromise(() => {
      const conds = [eq(blobs.workspaceId, workspaceId), eq(blobs.id, attachmentId)];
      if (!options?.includeDeleted) conds.push(isNull(blobs.deletedAt));
      const row = ctx.db.select().from(blobs).where(and(...conds)).get();
      return row ? mapBlobWithDerivative(ctx, row) : null;
    });
  },

  renewDraftLease(workspaceId: WorkspaceId, attachmentId: AttachmentId, draftLeaseExpiresAt: string): Promise<AttachmentRecord | null> {
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const renewed = ctx.db
        .update(blobs)
        .set({ draftLeaseExpiresAt, updatedAt: ts })
        .where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, attachmentId), isNull(blobs.deletedAt), isNotNull(blobs.draftLeaseExpiresAt)))
        .returning()
        .get();
      if (!renewed) return null;
      emitAttachmentMetaSync(ctx, workspaceId, attachmentId, "put", ts);
      return mapBlobWithDerivative(ctx, renewed);
    });
  },

  /** Persists extraction output in `blob_derivatives`, never back onto `blobs`. */
  updateAttachmentExtraction(workspaceId: WorkspaceId, attachmentId: AttachmentId, extractedText: string | null, extractionStatus: AttachmentExtractionStatus): Promise<AttachmentRecord | null> {
    return ctx.tx.runAtomic(() => {
      const blob = ctx.db.select().from(blobs).where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, attachmentId), isNull(blobs.deletedAt))).get();
      if (!blob) return null;
      const ts = nowIso();
      const errorCode: BlobExtractionErrorCode | null = extractionStatus === ATTACHMENT_EXTRACTION_STATUSES.byKey.Failed ? "EXTRACTION_FAILED" : null;
      ctx.db
        .insert(blobDerivatives)
        .values({
          id: createId(ID_PREFIXES.blobDerivative), blobId: attachmentId, workspaceId,
          kind: "extracted_text", payloadJson: extractedText,
          byteSize: extractedText ? Buffer.byteLength(extractedText, "utf8") : 0,
          errorCode, createdAt: ts, updatedAt: ts,
        })
        .onConflictDoUpdate({
          target: [blobDerivatives.blobId, blobDerivatives.kind],
          set: { payloadJson: extractedText, byteSize: extractedText ? Buffer.byteLength(extractedText, "utf8") : 0, errorCode, updatedAt: ts },
        })
        .run();
      emitAttachmentMetaSync(ctx, workspaceId, attachmentId, "put", ts);
      return mapBlobWithDerivative(ctx, blob);
    });
  },

  /** Counts live rows for one `storage_key` using `idx_blobs_ws_storage_key` without reading derivatives. */
  countLiveAttachmentsByStorageKey(workspaceId: WorkspaceId, storageKey: string): Promise<number> {
    return syncToPromise(() => remainingLiveRowsSync(ctx, workspaceId, storageKey));
  },

  /**
   * Lists live attachment rows for one `storage_key` via `idx_blobs_ws_storage_key`.
   * Intentionally skips `loadExtractedTextDerivativeMapSync` so unlink/rollback stays O(1).
   */
  listLiveAttachmentsByStorageKey(workspaceId: WorkspaceId, storageKey: string): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() =>
      ctx.db
        .select()
        .from(blobs)
        .where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.storageKey, storageKey), isNull(blobs.deletedAt)))
        .orderBy(desc(blobs.createdAt))
        .all()
        .map((row) => mapAttachmentRow(row, null)),
    );
  },

  listAttachments(workspaceId: WorkspaceId, options?: ListAttachmentsOptions): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() => {
      const rows = options?.orphanOnly
        ? findOrphanCandidateRowsSync(ctx, workspaceId, new Date().toISOString())
        : ctx.db.select().from(blobs).where(and(eq(blobs.workspaceId, workspaceId), isNull(blobs.deletedAt))).orderBy(desc(blobs.createdAt)).all();
      const derivatives = loadExtractedTextDerivativeMapSync(
        ctx.db,
        workspaceId,
        rows.map((row) => row.id),
      );
      return rows.map((row) => mapAttachmentRow(row, derivatives.get(row.id) ?? null));
    });
  },

  /** Tombstone-only delete: physical bytes are released by the quarantine pipeline. */
  deleteAttachment(workspaceId: WorkspaceId, attachmentId: AttachmentId): Promise<{ releasableStorageKey: string | null }> {
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const existing = ctx.db.select().from(blobs).where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, attachmentId), isNull(blobs.deletedAt))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
      const tombstoned = ctx.db
        .update(blobs)
        .set({ lifecycle: "tombstone", deletedAt: ts, updatedAt: ts })
        .where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, attachmentId), isNull(blobs.deletedAt)))
        .returning()
        .get();
      clearCoverBlobSync(ctx, workspaceId, [attachmentId], ts);
      emitAttachmentMetaSync(ctx, workspaceId, attachmentId, "del", ts);
      return { releasableStorageKey: remainingLiveRowsSync(ctx, workspaceId, tombstoned.storageKey) === 0 ? tombstoned.storageKey : null };
    });
  },

  findOrphanCandidates(workspaceId: WorkspaceId, nowIsoValue: string, options?: FindOrphanCandidatesOptions): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() => {
      const rows = findOrphanCandidateRowsSync(ctx, workspaceId, nowIsoValue, options);
      const derivatives = loadExtractedTextDerivativeMapSync(
        ctx.db,
        workspaceId,
        rows.map((row) => row.id),
      );
      return rows.map((row) => mapAttachmentRow(row, derivatives.get(row.id) ?? null));
    });
  },

  /**
   * Reclaims candidates inside one `BEGIN IMMEDIATE` transaction. `freedBytes` is charged once per
   * unique physical `storage_key`, never once per deduplicated blob row.
   */
  reclaimOrphanCandidates(workspaceId: WorkspaceId, nowIsoValue: string, attachmentIds: readonly AttachmentId[]): Promise<ReclaimOrphanCandidatesResult> {
    return ctx.tx.runAtomic(() => {
      const verified = findOrphanCandidateRowsSync(ctx, workspaceId, nowIsoValue, { attachmentIds });
      const derivatives = loadExtractedTextDerivativeMapSync(
        ctx.db,
        workspaceId,
        verified.map((row) => row.id),
      );
      const reclaimed: AttachmentRecord[] = [];
      const releasableStorageKeys: string[] = [];
      let freedBytes = 0;
      const seenKeys = new Set<string>();
      for (const candidate of verified) {
        const tombstoned = ctx.db
          .update(blobs)
          .set({ lifecycle: "tombstone", deletedAt: nowIsoValue, updatedAt: nowIsoValue })
          .where(and(
            eq(blobs.workspaceId, workspaceId), eq(blobs.id, candidate.id), isNull(blobs.deletedAt),
            or(isNull(blobs.draftLeaseExpiresAt), lte(blobs.draftLeaseExpiresAt, nowIsoValue)),
          ))
          .returning()
          .get();
        if (!tombstoned) continue;
        clearCoverBlobSync(ctx, workspaceId, [tombstoned.id], nowIsoValue);
        emitAttachmentMetaSync(ctx, workspaceId, tombstoned.id, "del", nowIsoValue);
        deleteSearchIndexByPrefixSync(ctx.sqlite, `att:${tombstoned.id}:`);
        reclaimed.push(mapAttachmentRow(tombstoned, derivatives.get(tombstoned.id) ?? null));
        if (!seenKeys.has(tombstoned.storageKey) && remainingLiveRowsSync(ctx, workspaceId, tombstoned.storageKey) === 0) {
          seenKeys.add(tombstoned.storageKey);
          releasableStorageKeys.push(tombstoned.storageKey);
          freedBytes += tombstoned.byteSize;
          // Preserve any existing `.quarantine/*` ledger entry instead of overwriting it via DO UPDATE.
          ctx.db
            .insert(pendingBlobUnlinks)
            .values({
              storageKey: tombstoned.storageKey,
              quarantinePath: tombstoned.storageKey,
              workspaceId,
              failedAt: nowIsoValue,
              attempts: 1,
              lastErrorCode: null,
            })
            .onConflictDoNothing({ target: pendingBlobUnlinks.storageKey })
            .run();
        }
      }
      return {
        reclaimed,
        releasableStorageKeys,
        freedBytes,
      };
    });
  },

  upsertBlobDerivative(workspaceId: WorkspaceId, input: UpsertBlobDerivativeRepoInput): Promise<BlobDerivativeRecord> {
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const blob = ctx.db.select().from(blobs).where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, input.blobId))).get();
      if (!blob) throw new InkadeError("NOT_FOUND", `Blob "${input.blobId}" not found`);
      const existing = ctx.db.select().from(blobDerivatives).where(and(eq(blobDerivatives.blobId, input.blobId), eq(blobDerivatives.kind, input.kind))).get();
      const values = {
        id: existing?.id ?? createId(ID_PREFIXES.blobDerivative),
        blobId: input.blobId, workspaceId, kind: input.kind,
        payloadJson: input.payloadJson ?? null, byteSize: input.byteSize ?? 0,
        errorCode: input.errorCode ?? null,
        createdAt: existing?.createdAt ?? ts, updatedAt: ts,
      };
      ctx.db.insert(blobDerivatives).values(values)
        .onConflictDoUpdate({ target: [blobDerivatives.blobId, blobDerivatives.kind], set: { payloadJson: values.payloadJson, byteSize: values.byteSize, errorCode: values.errorCode, updatedAt: ts } })
        .run();
      return mapDerivative(values);
    });
  },

  getBlobDerivative(workspaceId: WorkspaceId, blobId: AttachmentId, kind: BlobDerivativeKind): Promise<BlobDerivativeRecord | null> {
    return syncToPromise(() => {
      const row = ctx.db.select().from(blobDerivatives).where(and(eq(blobDerivatives.workspaceId, workspaceId), eq(blobDerivatives.blobId, blobId), eq(blobDerivatives.kind, kind))).get();
      return row ? mapDerivative(row) : null;
    });
  },

  listBlobDerivatives(workspaceId: WorkspaceId, blobId: AttachmentId): Promise<readonly BlobDerivativeRecord[]> {
    return syncToPromise(() =>
      ctx.db.select().from(blobDerivatives)
        .where(and(eq(blobDerivatives.workspaceId, workspaceId), eq(blobDerivatives.blobId, blobId)))
        .orderBy(asc(blobDerivatives.kind))
        .all()
        .map(mapDerivative),
    );
  },

  recordPendingBlobUnlink(workspaceId: WorkspaceId, storageKey: string, quarantinePath: string, failedAt: string, errorCode: string | null = null): Promise<void> {
    return syncToPromise(() => {
      ctx.db.insert(pendingBlobUnlinks).values({ storageKey, quarantinePath, workspaceId, failedAt, attempts: 1, lastErrorCode: errorCode })
        .onConflictDoUpdate({ target: pendingBlobUnlinks.storageKey, set: { quarantinePath, failedAt, lastErrorCode: errorCode } })
        .run();
    });
  },

  listWorkspacesWithPendingBlobUnlinks(): Promise<readonly WorkspaceId[]> {
    return syncToPromise(() =>
      ctx.db
        .selectDistinct({ workspaceId: pendingBlobUnlinks.workspaceId })
        .from(pendingBlobUnlinks)
        .all()
        .map((row) => row.workspaceId as WorkspaceId),
    );
  },

  listPendingBlobUnlinks(workspaceId: WorkspaceId): Promise<readonly { readonly storageKey: string; readonly quarantinePath: string; readonly failedAt: string; readonly attempts: number; readonly lastErrorCode: string | null }[]> {
    return syncToPromise(() =>
      ctx.db.select().from(pendingBlobUnlinks).where(eq(pendingBlobUnlinks.workspaceId, workspaceId)).orderBy(asc(pendingBlobUnlinks.failedAt)).all(),
    );
  },

  listPendingBlobUnlinksByStorageKey(workspaceId: WorkspaceId, storageKey: string): Promise<readonly { readonly storageKey: string; readonly quarantinePath: string; readonly failedAt: string; readonly attempts: number; readonly lastErrorCode: string | null }[]> {
    return syncToPromise(() =>
      ctx.db
        .select()
        .from(pendingBlobUnlinks)
        .where(and(eq(pendingBlobUnlinks.workspaceId, workspaceId), eq(pendingBlobUnlinks.storageKey, storageKey)))
        .orderBy(asc(pendingBlobUnlinks.failedAt))
        .all(),
    );
  },

  deletePendingBlobUnlink(workspaceId: WorkspaceId, storageKey: string): Promise<void> {
    return syncToPromise(() => {
      ctx.db.delete(pendingBlobUnlinks).where(and(eq(pendingBlobUnlinks.workspaceId, workspaceId), eq(pendingBlobUnlinks.storageKey, storageKey))).run();
    });
  },

  incrementPendingBlobUnlinkAttempt(workspaceId: WorkspaceId, storageKey: string, failedAt: string, errorCode: string | null = null): Promise<void> {
    return syncToPromise(() => {
      const row = ctx.db.select().from(pendingBlobUnlinks).where(and(eq(pendingBlobUnlinks.workspaceId, workspaceId), eq(pendingBlobUnlinks.storageKey, storageKey))).get();
      if (!row) return;
      ctx.db.update(pendingBlobUnlinks)
        .set({ attempts: row.attempts + 1, failedAt, lastErrorCode: errorCode })
        .where(and(eq(pendingBlobUnlinks.workspaceId, workspaceId), eq(pendingBlobUnlinks.storageKey, storageKey)))
        .run();
    });
  },

  createDocumentAsset(workspaceId: WorkspaceId, input: CreateDocumentAssetInput): Promise<DocumentAsset> {
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      claimAttachmentRowSync(ctx, workspaceId, input.attachmentId);
      const row: typeof documentAssets.$inferSelect = {
        id: input.id ?? createId(ID_PREFIXES.documentAsset), workspaceId,
        attachmentId: input.attachmentId, companionDocumentId: input.companionDocumentId ?? null,
        assetKind: input.assetKind, pageCount: input.pageCount ?? 0,
        annotationsJson: JSON.stringify(input.annotations ?? []),
        extractedPagesJson: JSON.stringify(input.extractedPages ?? []),
        createdAt: ts, updatedAt: ts,
      };
      ctx.db.insert(documentAssets).values(row).run();
      emitDocumentAssetSync(ctx, workspaceId, row.id, row.companionDocumentId, "put", ts);
      return mapDocumentAssetRow(row, ctx.db.select().from(blobs).where(eq(blobs.id, row.attachmentId)).get() ?? null);
    });
  },

  getDocumentAssetById(workspaceId: WorkspaceId, assetId: DocumentAssetId | string): Promise<DocumentAsset | null> {
    return syncToPromise(() => hydrateDocumentAssetRowSync(ctx, ctx.db.select().from(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId))).get()));
  },

  getDocumentAssetByDocumentId(workspaceId: WorkspaceId, documentId: DocumentId | string): Promise<DocumentAsset | null> {
    return syncToPromise(() => hydrateDocumentAssetRowSync(ctx,
      ctx.db.select().from(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.companionDocumentId, documentId))).orderBy(desc(documentAssets.updatedAt)).get(),
    ));
  },

  /**
   * Every asset row pointing at one blob. `idx_document_assets_workspace_att` is deliberately
   * non-unique, so the PDF late-backfill must walk all of these rows instead of assuming one.
   */
  listDocumentAssetsByAttachment(workspaceId: WorkspaceId, attachmentId: AttachmentId): Promise<readonly DocumentAsset[]> {
    return syncToPromise(() => {
      const rows = ctx.db.select().from(documentAssets)
        .where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.attachmentId, attachmentId)))
        .orderBy(asc(documentAssets.createdAt))
        .all();
      if (rows.length === 0) return [];
      const blob = ctx.db.select().from(blobs).where(eq(blobs.id, attachmentId)).get() ?? null;
      return rows.map((row) => mapDocumentAssetRow(row, blob));
    });
  },

  listDocumentAssets(workspaceId: WorkspaceId, options?: { readonly assetKind?: AssetKind | undefined }): Promise<readonly DocumentAsset[]> {
    return syncToPromise(() => {
      const conds = [eq(documentAssets.workspaceId, workspaceId)];
      if (options?.assetKind) conds.push(eq(documentAssets.assetKind, options.assetKind));
      const rows = ctx.db.select().from(documentAssets).where(and(...conds)).orderBy(desc(documentAssets.updatedAt)).all();
      if (rows.length === 0) return [];
      const blobMap = new Map(ctx.db.select().from(blobs).where(inArray(blobs.id, [...new Set(rows.map((r) => r.attachmentId))])).all().map((b) => [b.id, b]));
      return rows.map((row) => mapDocumentAssetRow(row, blobMap.get(row.attachmentId) ?? null));
    });
  },

  updateDocumentAsset(workspaceId: WorkspaceId, assetId: DocumentAssetId | string, patch: UpdateDocumentAssetPatch): Promise<DocumentAsset> {
    return ctx.tx.runAtomic(() => {
      const existing = ctx.db.select().from(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);
      const ts = nowIso();
      const updated = ctx.db.update(documentAssets).set({
        companionDocumentId: patch.companionDocumentId !== undefined ? patch.companionDocumentId : existing.companionDocumentId,
        pageCount: patch.pageCount ?? existing.pageCount,
        annotationsJson: patch.annotations !== undefined ? JSON.stringify(patch.annotations) : existing.annotationsJson,
        extractedPagesJson: patch.extractedPages !== undefined ? JSON.stringify(patch.extractedPages) : existing.extractedPagesJson,
        updatedAt: ts,
      }).where(eq(documentAssets.id, existing.id)).returning().get();
      emitDocumentAssetSync(ctx, workspaceId, existing.id, updated.companionDocumentId, "put", ts);
      const hydrated = hydrateDocumentAssetRowSync(ctx, updated);
      if (!hydrated) throw new InkadeError("INTERNAL_ERROR", "Failed to hydrate updated document asset");
      return hydrated;
    });
  },

  deleteDocumentAsset(workspaceId: WorkspaceId, assetId: DocumentAssetId | string): Promise<void> {
    return ctx.tx.runAtomic(() => {
      const deleted = ctx.db.delete(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId))).returning({ id: documentAssets.id, companionDocumentId: documentAssets.companionDocumentId }).get();
      if (!deleted) throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);
      emitDocumentAssetSync(ctx, workspaceId, deleted.id, deleted.companionDocumentId, "del", nowIso());
    });
  },

  createDocumentArtifact(workspaceId: WorkspaceId, input: CreateDocumentArtifactRepoInput): Promise<DocumentArtifact> {
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const row: typeof documentArtifacts.$inferSelect = {
        id: input.id ?? createId(ID_PREFIXES.documentArtifact), workspaceId,
        documentId: input.documentId, title: input.title, htmlSource: input.htmlSource,
        capabilitiesJson: JSON.stringify(input.capabilities ?? {}),
        sourcesJson: JSON.stringify(input.sources ?? []),
        fallbackMarkdown: input.fallbackMarkdown, heightPx: input.heightPx, sha256: input.sha256,
        version: 1, createdAt: ts, updatedAt: ts, deletedAt: null,
      };
      ctx.db.insert(documentArtifacts).values(row).run();
      emitDocumentArtifactSync(ctx, workspaceId, row.id, input.documentId, "put", ts);
      return mapDocumentArtifactRow(row);
    });
  },

  getDocumentArtifactById(workspaceId: WorkspaceId, artifactId: DocumentArtifactId | string, options?: { readonly includeDeleted?: boolean | undefined }): Promise<DocumentArtifact | null> {
    return syncToPromise(() => {
      const conds = [eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.id, artifactId)];
      if (!options?.includeDeleted) conds.push(isNull(documentArtifacts.deletedAt));
      const row = ctx.db.select().from(documentArtifacts).where(and(...conds)).get();
      return row ? mapDocumentArtifactRow(row) : null;
    });
  },

  listDocumentArtifactsByDocument(workspaceId: WorkspaceId, documentId: DocumentId | string, options?: { readonly includeDeleted?: boolean | undefined }): Promise<readonly DocumentArtifactSummary[]> {
    return syncToPromise(() => {
      const conds = [eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.documentId, documentId)];
      if (!options?.includeDeleted) conds.push(isNull(documentArtifacts.deletedAt));
      return ctx.db.select({
        id: documentArtifacts.id, workspaceId: documentArtifacts.workspaceId, documentId: documentArtifacts.documentId,
        title: documentArtifacts.title, capabilitiesJson: documentArtifacts.capabilitiesJson,
        sourcesJson: documentArtifacts.sourcesJson, fallbackMarkdown: documentArtifacts.fallbackMarkdown,
        heightPx: documentArtifacts.heightPx, sha256: documentArtifacts.sha256, version: documentArtifacts.version,
        createdAt: documentArtifacts.createdAt, updatedAt: documentArtifacts.updatedAt,
      }).from(documentArtifacts).where(and(...conds)).orderBy(desc(documentArtifacts.updatedAt)).all().map(mapDocumentArtifactSummaryRow);
    });
  },

  updateDocumentArtifact(workspaceId: WorkspaceId, artifactId: DocumentArtifactId | string, patch: UpdateDocumentArtifactRepoPatch): Promise<DocumentArtifact> {
    return ctx.tx.runAtomic(() => {
      const existing = ctx.db.select().from(documentArtifacts).where(and(eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.id, artifactId), isNull(documentArtifacts.deletedAt))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Document artifact "${artifactId}" not found`);
      const ts = patch.updatedAt ?? nowIso();
      const updated = ctx.db.update(documentArtifacts).set({
        title: patch.title ?? existing.title,
        htmlSource: patch.htmlSource ?? existing.htmlSource,
        capabilitiesJson: patch.capabilities !== undefined ? JSON.stringify(patch.capabilities) : existing.capabilitiesJson,
        sourcesJson: patch.sources !== undefined ? JSON.stringify(patch.sources) : existing.sourcesJson,
        fallbackMarkdown: patch.fallbackMarkdown ?? existing.fallbackMarkdown,
        heightPx: patch.heightPx ?? existing.heightPx,
        sha256: patch.sha256 ?? existing.sha256,
        version: patch.version ?? existing.version + 1,
        updatedAt: ts,
      }).where(eq(documentArtifacts.id, existing.id)).returning().get();
      emitDocumentArtifactSync(ctx, workspaceId, existing.id, existing.documentId, "put", ts);
      return mapDocumentArtifactRow(updated);
    });
  },

  softDeleteDocumentArtifact(workspaceId: WorkspaceId, artifactId: DocumentArtifactId | string): Promise<DocumentArtifact> {
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const updated = ctx.db.update(documentArtifacts).set({ deletedAt: ts, updatedAt: ts }).where(and(eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.id, artifactId), isNull(documentArtifacts.deletedAt))).returning().get();
      if (!updated) throw new InkadeError("NOT_FOUND", `Document artifact "${artifactId}" not found`);
      emitDocumentArtifactSync(ctx, workspaceId, updated.id, updated.documentId, "del", ts);
      return mapDocumentArtifactRow(updated);
    });
  },
  };
}
