import { and, desc, eq, inArray, isNotNull, isNull, lte, or } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type AssetKind,
  type AttachmentExtractionStatus,
  type AttachmentId,
  type AttachmentRecord,
  type DocumentArtifact,
  type DocumentArtifactId,
  type DocumentArtifactSummary,
  type DocumentAsset,
  type DocumentAssetId,
  type DocumentId,
  type WorkspaceId,
} from "@inkade/core";
import { attachments, documentArtifacts, documentAssets } from "../../schema/sqlite.ts";
import type {
  AttachmentRepo,
  CreateAttachmentInput,
  CreateDocumentArtifactRepoInput,
  CreateDocumentAssetInput,
  FindOrphanCandidatesOptions,
  GetAttachmentOptions,
  ListAttachmentsOptions,
  UpdateDocumentArtifactRepoPatch,
  UpdateDocumentAssetPatch,
} from "../ports/attachment.port.ts";
import { claimAttachmentRowSync } from "./attachment-claim.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapAttachmentRow, mapDocumentArtifactRow, mapDocumentArtifactSummaryRow, mapDocumentAssetRow } from "./mappers/entities.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "./sync-tracker.ts";

export class SqliteAttachmentRepo implements AttachmentRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  private hydrateDocumentAssetRowSync(row: typeof documentAssets.$inferSelect | undefined): DocumentAsset | null {
    if (!row) return null;
    const att = this.ctx.db.select().from(attachments).where(eq(attachments.id, row.attachmentId)).get();
    return mapDocumentAssetRow(row, att ?? null);
  }

  private emitAttachmentMetaSync(workspaceId: WorkspaceId, attachmentId: string, op: "put" | "del", ts: string): void {
    recordSyncChangeSync(this.ctx.sqlite, workspaceId, [{ entityType: "attachment_meta", entityId: attachmentId, op, scopeRootType: "attachment_meta", scopeRootId: attachmentId, occurredAt: ts }], ts);
  }

  private emitDocumentAssetSync(workspaceId: WorkspaceId, assetId: string, companionDocumentId: string | null, op: "put" | "del", ts: string): void {
    const docMeta = companionDocumentId ? lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, companionDocumentId) : null;
    if (op === "put" && companionDocumentId && (!docMeta || docMeta.trashedAt !== null)) return;
    recordSyncChangeSync(
      this.ctx.sqlite,
      workspaceId,
      [{ entityType: "document_asset", entityId: assetId, op, scopeRootType: companionDocumentId ? "document" : "document_asset", scopeRootId: companionDocumentId ?? assetId, spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null, entitySubtype: op === "put" ? (docMeta?.kind ?? null) : null, visibility: op === "put" ? (docMeta?.visibility ?? null) : null, occurredAt: ts }],
      ts,
    );
  }

  private emitDocumentArtifactSync(workspaceId: WorkspaceId, artifactId: string, documentId: string, op: "put" | "del", ts: string): void {
    const docMeta = lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, documentId);
    if (op === "put" && (!docMeta || docMeta.trashedAt !== null)) return;
    recordSyncChangeSync(
      this.ctx.sqlite,
      workspaceId,
      [{ entityType: "document_artifact", entityId: artifactId, op, scopeRootType: "document", scopeRootId: documentId, spaceId: docMeta ? asSpaceId(docMeta.spaceId) : null, entitySubtype: op === "put" ? (docMeta?.kind ?? null) : null, visibility: op === "put" ? (docMeta?.visibility ?? null) : null, occurredAt: ts }],
      ts,
    );
  }

  /**
   * Sole orphan-classification query (shared by cleanup, the settings preview, and the future
   * attachment-ownership export): live rows whose draft lease expired (or was never granted) and
   * that no live binding, document asset, or markdown reference points at.
   */
  private findOrphanCandidateRowsSync(
    workspaceId: WorkspaceId,
    nowIso: string,
    options?: FindOrphanCandidatesOptions,
  ): (typeof attachments.$inferSelect)[] {
    const scopedIds = options?.attachmentIds;
    if (scopedIds !== undefined && scopedIds.length === 0) return [];
    const idFilter = scopedIds === undefined ? "" : ` AND a.id IN (${scopedIds.map(() => "?").join(",")})`;
    const unbound = this.ctx.sqlite
      .query<typeof attachments.$inferSelect, string[]>(
        `SELECT a.id, a.workspace_id AS workspaceId, a.mime_type AS mimeType, a.byte_size AS byteSize,
                a.sha256, a.storage_key AS storageKey, a.filename, a.extracted_text AS extractedText,
                a.extraction_status AS extractionStatus, a.uploaded_by_actor_key AS uploadedByActorKey,
                a.created_at AS createdAt, a.draft_lease_expires_at AS draftLeaseExpiresAt,
                a.claimed_at AS claimedAt, a.deleted_at AS deletedAt
         FROM attachments a WHERE a.workspace_id = ?
           AND a.deleted_at IS NULL
           AND a.claimed_at IS NULL
           AND (a.draft_lease_expires_at IS NULL OR a.draft_lease_expires_at <= ?)
           AND NOT EXISTS (SELECT 1 FROM entity_attachments ea WHERE ea.workspace_id = a.workspace_id AND ea.attachment_id = a.id AND ea.deleted_at IS NULL)
           AND NOT EXISTS (SELECT 1 FROM document_assets da WHERE da.workspace_id = a.workspace_id AND da.attachment_id = a.id)
           ${idFilter}
         ORDER BY a.created_at DESC`,
      )
      .all(workspaceId, nowIso, ...(scopedIds ?? []));
    if (unbound.length === 0) return [];

    const docProbe = this.ctx.sqlite.query<{ found: number }, [string, string]>(`SELECT 1 AS found FROM documents WHERE workspace_id = ? AND trashed_at IS NULL AND instr(content_markdown, ?) > 0 LIMIT 1`);
    const outlineProbe = this.ctx.sqlite.query<{ found: number }, [string, string, string]>(
      `SELECT 1 AS found FROM outline_nodes n INNER JOIN documents d ON n.document_id = d.id WHERE d.workspace_id = ? AND d.trashed_at IS NULL AND n.deleted_at IS NULL AND (instr(n.content_markdown, ?) > 0 OR instr(COALESCE(n.note_markdown, ''), ?) > 0) LIMIT 1`,
    );
    const taskProbe = this.ctx.sqlite.query<{ found: number }, [string, string]>(`SELECT 1 AS found FROM tasks WHERE workspace_id = ? AND trashed_at IS NULL AND instr(description_markdown, ?) > 0 LIMIT 1`);
    const commentProbe = this.ctx.sqlite.query<{ found: number }, [string, string]>(`SELECT 1 AS found FROM entity_comments WHERE workspace_id = ? AND deleted_at IS NULL AND instr(body_markdown, ?) > 0 LIMIT 1`);

    return unbound.filter((att) => !docProbe.get(workspaceId, att.id) && !outlineProbe.get(workspaceId, att.id, att.id) && !taskProbe.get(workspaceId, att.id) && !commentProbe.get(workspaceId, att.id));
  }

  createAttachment(workspaceId: WorkspaceId, input: CreateAttachmentInput): Promise<AttachmentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const draftLeaseExpiresAt = input.draftLeaseExpiresAt ?? null;
      const attachmentId = input.id ?? createId(ID_PREFIXES.attachment);
      const existing = this.ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)))
        .get();
      if (existing) {
        if (existing.deletedAt === null) {
          throw new InkadeError("CONFLICT", `Attachment "${attachmentId}" already exists`, {
            attachmentStatus: "live",
          });
        }
        // A deterministic client id that was reclaimed as an orphan is revived in place so an
        // idempotent retry can re-upload the original bytes instead of dead-ending on a PK clash.
        const revived = this.ctx.db
          .update(attachments)
          .set({
            mimeType: input.mimeType,
            byteSize: input.byteSize,
            sha256: input.sha256,
            storageKey: input.storageKey,
            filename: input.filename,
            extractedText: null,
            extractionStatus: "none",
            uploadedByActorKey: input.uploadedByActorKey ?? null,
            draftLeaseExpiresAt,
            claimedAt: null,
            deletedAt: null,
          })
          .where(eq(attachments.id, attachmentId))
          .returning()
          .get();
        this.emitAttachmentMetaSync(workspaceId, attachmentId, "put", ts);
        return mapAttachmentRow(revived);
      }
      const row: typeof attachments.$inferSelect = { id: attachmentId, workspaceId, mimeType: input.mimeType, byteSize: input.byteSize, sha256: input.sha256, storageKey: input.storageKey, filename: input.filename, extractedText: null, extractionStatus: "none", uploadedByActorKey: input.uploadedByActorKey ?? null, createdAt: ts, draftLeaseExpiresAt, claimedAt: null, deletedAt: null };
      this.ctx.db.insert(attachments).values(row).run();
      this.emitAttachmentMetaSync(workspaceId, row.id, "put", ts);
      return mapAttachmentRow(row);
    });
  }

  getAttachmentById(workspaceId: WorkspaceId, attachmentId: AttachmentId, options?: GetAttachmentOptions): Promise<AttachmentRecord | null> {
    return syncToPromise(() => {
      const conds = [eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)];
      if (!options?.includeDeleted) conds.push(isNull(attachments.deletedAt));
      const row = this.ctx.db.select().from(attachments).where(and(...conds)).get();
      return row ? mapAttachmentRow(row) : null;
    });
  }

  claimAttachment(workspaceId: WorkspaceId, attachmentId: AttachmentId): Promise<AttachmentRecord> {
    return this.ctx.tx.runAtomic(() =>
      mapAttachmentRow(claimAttachmentRowSync(this.ctx, workspaceId, attachmentId, nowIso())),
    );
  }

  renewDraftLease(workspaceId: WorkspaceId, attachmentId: AttachmentId, draftLeaseExpiresAt: string): Promise<AttachmentRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const renewed = this.ctx.db
        .update(attachments)
        .set({ draftLeaseExpiresAt })
        .where(
          and(
            eq(attachments.workspaceId, workspaceId),
            eq(attachments.id, attachmentId),
            isNull(attachments.deletedAt),
            isNull(attachments.claimedAt),
            isNotNull(attachments.draftLeaseExpiresAt),
          ),
        )
        .returning()
        .get();
      if (!renewed) return null;
      this.emitAttachmentMetaSync(workspaceId, attachmentId, "put", ts);
      return mapAttachmentRow(renewed);
    });
  }

  updateAttachmentExtraction(workspaceId: WorkspaceId, attachmentId: AttachmentId, extractedText: string | null, extractionStatus: AttachmentExtractionStatus): Promise<AttachmentRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const updated = this.ctx.db.update(attachments).set({ extractedText, extractionStatus }).where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId), isNull(attachments.deletedAt))).returning().get();
      if (!updated) return null;
      this.emitAttachmentMetaSync(workspaceId, attachmentId, "put", nowIso());
      return mapAttachmentRow(updated);
    });
  }

  listAttachments(workspaceId: WorkspaceId, options?: ListAttachmentsOptions): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() =>
      options?.orphanOnly
        ? this.findOrphanCandidateRowsSync(workspaceId, new Date().toISOString()).map(mapAttachmentRow)
        : this.ctx.db.select().from(attachments).where(and(eq(attachments.workspaceId, workspaceId), isNull(attachments.deletedAt))).orderBy(desc(attachments.createdAt)).all().map(mapAttachmentRow),
    );
  }

  deleteAttachment(workspaceId: WorkspaceId, attachmentId: AttachmentId): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const deleted = this.ctx.db.delete(attachments).where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId))).returning({ id: attachments.id }).get();
      if (!deleted) throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
      this.emitAttachmentMetaSync(workspaceId, attachmentId, "del", nowIso());
    });
  }

  findOrphanCandidates(workspaceId: WorkspaceId, nowIso: string, options?: FindOrphanCandidatesOptions): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() => this.findOrphanCandidateRowsSync(workspaceId, nowIso, options).map(mapAttachmentRow));
  }

  reclaimOrphanCandidates(workspaceId: WorkspaceId, nowIso: string, attachmentIds: readonly AttachmentId[]): Promise<readonly AttachmentRecord[]> {
    return this.ctx.tx.runAtomic(() => {
      // Re-verify inside the write transaction: a claim committed between the caller's preview and
      // this moment clears the lease, so the row drops out of the candidate set and survives.
      const verified = this.findOrphanCandidateRowsSync(workspaceId, nowIso, { attachmentIds });
      const reclaimed: AttachmentRecord[] = [];
      for (const candidate of verified) {
        const tombstoned = this.ctx.db
          .update(attachments)
          .set({ deletedAt: nowIso })
          .where(
            and(
              eq(attachments.workspaceId, workspaceId),
              eq(attachments.id, candidate.id),
              isNull(attachments.deletedAt),
              isNull(attachments.claimedAt),
              or(isNull(attachments.draftLeaseExpiresAt), lte(attachments.draftLeaseExpiresAt, nowIso)),
            ),
          )
          .returning()
          .get();
        if (!tombstoned) continue;
        this.emitAttachmentMetaSync(workspaceId, tombstoned.id, "del", nowIso);
        reclaimed.push(mapAttachmentRow(tombstoned));
      }
      return reclaimed;
    });
  }

  createDocumentAsset(workspaceId: WorkspaceId, input: CreateDocumentAssetInput): Promise<DocumentAsset> {
    return this.ctx.tx.runAtomic(() => {
      // Claiming in the same transaction that creates the companion asset keeps the orphan sweep
      // from reclaiming bytes that a PDF/audio import is about to reference.
      const ts = nowIso();
      const att = claimAttachmentRowSync(this.ctx, workspaceId, input.attachmentId, ts);
      const row: typeof documentAssets.$inferSelect = { id: input.id ?? createId(ID_PREFIXES.documentAsset), workspaceId, attachmentId: input.attachmentId, companionDocumentId: input.companionDocumentId ?? null, assetKind: input.assetKind, pageCount: input.pageCount ?? 0, annotationsJson: JSON.stringify(input.annotations ?? []), extractedPagesJson: JSON.stringify(input.extractedPages ?? []), createdAt: ts, updatedAt: ts };
      this.ctx.db.insert(documentAssets).values(row).run();
      this.emitDocumentAssetSync(workspaceId, row.id, row.companionDocumentId, "put", ts);
      return mapDocumentAssetRow(row, att);
    });
  }

  getDocumentAssetById(workspaceId: WorkspaceId, assetId: DocumentAssetId | string): Promise<DocumentAsset | null> {
    return syncToPromise(() => this.hydrateDocumentAssetRowSync(this.ctx.db.select().from(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId))).get()));
  }

  getDocumentAssetByDocumentId(workspaceId: WorkspaceId, documentId: DocumentId | string): Promise<DocumentAsset | null> {
    return syncToPromise(() =>
      this.hydrateDocumentAssetRowSync(
        this.ctx.db.select().from(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.companionDocumentId, documentId))).orderBy(desc(documentAssets.updatedAt)).get(),
      ),
    );
  }

  listDocumentAssets(workspaceId: WorkspaceId, options?: { readonly assetKind?: AssetKind | undefined }): Promise<readonly DocumentAsset[]> {
    return syncToPromise(() => {
      const conds = [eq(documentAssets.workspaceId, workspaceId)];
      if (options?.assetKind) conds.push(eq(documentAssets.assetKind, options.assetKind));
      const rows = this.ctx.db.select().from(documentAssets).where(and(...conds)).orderBy(desc(documentAssets.updatedAt)).all();
      if (rows.length === 0) return [];
      const attMap = new Map(this.ctx.db.select().from(attachments).where(inArray(attachments.id, [...new Set(rows.map((r) => r.attachmentId))])).all().map((a) => [a.id, a]));
      return rows.map((row) => mapDocumentAssetRow(row, attMap.get(row.attachmentId) ?? null));
    });
  }

  updateDocumentAsset(workspaceId: WorkspaceId, assetId: DocumentAssetId | string, patch: UpdateDocumentAssetPatch): Promise<DocumentAsset> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.select().from(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);
      const ts = nowIso();
      const updated = this.ctx.db
        .update(documentAssets)
        .set({
          companionDocumentId: patch.companionDocumentId !== undefined ? patch.companionDocumentId : existing.companionDocumentId,
          pageCount: patch.pageCount !== undefined ? patch.pageCount : existing.pageCount,
          annotationsJson: patch.annotations !== undefined ? JSON.stringify(patch.annotations) : existing.annotationsJson,
          extractedPagesJson: patch.extractedPages !== undefined ? JSON.stringify(patch.extractedPages) : existing.extractedPagesJson,
          updatedAt: ts,
        })
        .where(eq(documentAssets.id, existing.id))
        .returning()
        .get();
      this.emitDocumentAssetSync(workspaceId, existing.id, updated.companionDocumentId, "put", ts);
      return this.hydrateDocumentAssetRowSync(updated)!;
    });
  }

  deleteDocumentAsset(workspaceId: WorkspaceId, assetId: DocumentAssetId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const deleted = this.ctx.db.delete(documentAssets).where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId))).returning({ id: documentAssets.id, companionDocumentId: documentAssets.companionDocumentId }).get();
      if (!deleted) throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);
      this.emitDocumentAssetSync(workspaceId, deleted.id, deleted.companionDocumentId, "del", nowIso());
    });
  }

  createDocumentArtifact(workspaceId: WorkspaceId, input: CreateDocumentArtifactRepoInput): Promise<DocumentArtifact> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const row: typeof documentArtifacts.$inferSelect = {
        id: input.id ?? createId(ID_PREFIXES.documentArtifact),
        workspaceId,
        documentId: input.documentId,
        title: input.title,
        htmlSource: input.htmlSource,
        capabilitiesJson: JSON.stringify(input.capabilities ?? {}),
        sourcesJson: JSON.stringify(input.sources ?? []),
        fallbackMarkdown: input.fallbackMarkdown,
        heightPx: input.heightPx,
        sha256: input.sha256,
        version: 1,
        createdAt: ts,
        updatedAt: ts,
        deletedAt: null,
      };
      this.ctx.db.insert(documentArtifacts).values(row).run();
      this.emitDocumentArtifactSync(workspaceId, row.id, input.documentId, "put", ts);
      return mapDocumentArtifactRow(row);
    });
  }

  getDocumentArtifactById(workspaceId: WorkspaceId, artifactId: DocumentArtifactId | string, options?: { readonly includeDeleted?: boolean | undefined }): Promise<DocumentArtifact | null> {
    return syncToPromise(() => {
      const conds = [eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.id, artifactId)];
      if (!options?.includeDeleted) conds.push(isNull(documentArtifacts.deletedAt));
      const row = this.ctx.db.select().from(documentArtifacts).where(and(...conds)).get();
      return row ? mapDocumentArtifactRow(row) : null;
    });
  }

  listDocumentArtifactsByDocument(workspaceId: WorkspaceId, documentId: DocumentId | string, options?: { readonly includeDeleted?: boolean | undefined }): Promise<readonly DocumentArtifactSummary[]> {
    return syncToPromise(() => {
      const conds = [eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.documentId, documentId)];
      if (!options?.includeDeleted) conds.push(isNull(documentArtifacts.deletedAt));
      return this.ctx.db
        .select({
          id: documentArtifacts.id,
          workspaceId: documentArtifacts.workspaceId,
          documentId: documentArtifacts.documentId,
          title: documentArtifacts.title,
          capabilitiesJson: documentArtifacts.capabilitiesJson,
          sourcesJson: documentArtifacts.sourcesJson,
          fallbackMarkdown: documentArtifacts.fallbackMarkdown,
          heightPx: documentArtifacts.heightPx,
          sha256: documentArtifacts.sha256,
          version: documentArtifacts.version,
          createdAt: documentArtifacts.createdAt,
          updatedAt: documentArtifacts.updatedAt,
        })
        .from(documentArtifacts)
        .where(and(...conds))
        .orderBy(desc(documentArtifacts.updatedAt))
        .all()
        .map(mapDocumentArtifactSummaryRow);
    });
  }

  updateDocumentArtifact(workspaceId: WorkspaceId, artifactId: DocumentArtifactId | string, patch: UpdateDocumentArtifactRepoPatch): Promise<DocumentArtifact> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.select().from(documentArtifacts).where(and(eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.id, artifactId), isNull(documentArtifacts.deletedAt))).get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Document artifact "${artifactId}" not found`);
      const ts = patch.updatedAt ?? nowIso();
      const updated = this.ctx.db
        .update(documentArtifacts)
        .set({
          title: patch.title !== undefined ? patch.title : existing.title,
          htmlSource: patch.htmlSource !== undefined ? patch.htmlSource : existing.htmlSource,
          capabilitiesJson: patch.capabilities !== undefined ? JSON.stringify(patch.capabilities) : existing.capabilitiesJson,
          sourcesJson: patch.sources !== undefined ? JSON.stringify(patch.sources) : existing.sourcesJson,
          fallbackMarkdown: patch.fallbackMarkdown !== undefined ? patch.fallbackMarkdown : existing.fallbackMarkdown,
          heightPx: patch.heightPx !== undefined ? patch.heightPx : existing.heightPx,
          sha256: patch.sha256 !== undefined ? patch.sha256 : existing.sha256,
          version: patch.version !== undefined ? patch.version : existing.version + 1,
          updatedAt: ts,
        })
        .where(eq(documentArtifacts.id, existing.id))
        .returning()
        .get();
      this.emitDocumentArtifactSync(workspaceId, existing.id, existing.documentId, "put", ts);
      return mapDocumentArtifactRow(updated);
    });
  }

  softDeleteDocumentArtifact(workspaceId: WorkspaceId, artifactId: DocumentArtifactId | string): Promise<DocumentArtifact> {
    return this.ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const updated = this.ctx.db.update(documentArtifacts).set({ deletedAt: ts, updatedAt: ts }).where(and(eq(documentArtifacts.workspaceId, workspaceId), eq(documentArtifacts.id, artifactId), isNull(documentArtifacts.deletedAt))).returning().get();
      if (!updated) throw new InkadeError("NOT_FOUND", `Document artifact "${artifactId}" not found`);
      this.emitDocumentArtifactSync(workspaceId, updated.id, updated.documentId, "del", ts);
      return mapDocumentArtifactRow(updated);
    });
  }
}

export function createSqliteAttachmentRepo(ctx: SqliteRepoContext): AttachmentRepo {
  return new SqliteAttachmentRepo(ctx);
}
