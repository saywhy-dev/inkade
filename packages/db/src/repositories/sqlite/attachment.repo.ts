import { and, desc, eq, isNull } from "drizzle-orm";
import {
  asDocumentId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type AssetKind,
  type AttachmentExtractionStatus,
  type AttachmentRecord,
  type DocumentArtifact,
  type DocumentArtifactId,
  type DocumentArtifactSummary,
  type DocumentAsset,
  type DocumentAssetId,
  type DocumentId,
} from "@inkade/core";
import { attachments } from "../../schema/sqlite.ts";
import type {
  AttachmentRepo,
  CreateAttachmentInput,
  CreateDocumentArtifactRepoInput,
  CreateDocumentAssetInput,
  ListAttachmentsOptions,
  UpdateDocumentArtifactRepoPatch,
  UpdateDocumentAssetPatch,
} from "../ports/attachment.port.ts";
import {
  createDocumentArtifactSync,
  getDocumentArtifactByIdSync,
  listDocumentArtifactsByDocumentSync,
  softDeleteDocumentArtifactSync,
  updateDocumentArtifactSync,
} from "./document-artifacts.ts";
import {
  createDocumentAssetSync,
  deleteDocumentAssetSync,
  getDocumentAssetByDocumentIdSync,
  getDocumentAssetByIdSync,
  listDocumentAssetsSync,
  updateDocumentAssetSync,
} from "./document-assets.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapAttachmentRow } from "./mappers/index.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "./sync-tracker.ts";

export class SqliteAttachmentRepo implements AttachmentRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  createAttachment(
    workspaceId: string,
    input: CreateAttachmentInput,
  ): Promise<AttachmentRecord> {
    return this.ctx.tx.runAtomic(() => {
      const attId = input.id ?? createId(ID_PREFIXES.attachment);
      const ts = nowIso();
      const row: typeof attachments.$inferSelect = {
        id: attId,
        workspaceId,
        documentId: input.documentId ?? null,
        mimeType: input.mimeType,
        byteSize: input.byteSize,
        sha256: input.sha256,
        storageKey: input.storageKey,
        filename: input.filename,
        extractedText: null,
        extractionStatus: "none",
        createdAt: ts,
      };
      this.ctx.db.insert(attachments).values(row).run();
      const docMeta = row.documentId
        ? lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, row.documentId)
        : null;
      if (!row.documentId || (docMeta && docMeta.trashedAt === null)) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "attachment_meta",
            entityId: row.id,
            op: "put",
            documentId: row.documentId,
            spaceId: docMeta?.spaceId ?? null,
            kind: docMeta?.kind ?? null,
            visibility: docMeta?.visibility ?? null,
            occurredAt: ts,
          },
        ]);
      }
      return mapAttachmentRow(row);
    });
  }

  getAttachmentById(
    workspaceId: string,
    attachmentId: string,
  ): Promise<AttachmentRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)))
        .get();
      return row ? mapAttachmentRow(row) : null;
    });
  }

  updateAttachmentExtraction(
    workspaceId: string,
    attachmentId: string,
    extractedText: string | null,
    extractionStatus: AttachmentExtractionStatus,
  ): Promise<AttachmentRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)))
        .get();
      if (!existing) return null;
      this.ctx.db
        .update(attachments)
        .set({ extractedText, extractionStatus })
        .where(eq(attachments.id, attachmentId))
        .run();
      const docMeta = existing.documentId
        ? lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, existing.documentId)
        : null;
      if (!existing.documentId || (docMeta && docMeta.trashedAt === null)) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "attachment_meta",
            entityId: attachmentId,
            op: "put",
            documentId: existing.documentId,
            spaceId: docMeta?.spaceId ?? null,
            kind: docMeta?.kind ?? null,
            visibility: docMeta?.visibility ?? null,
          },
        ]);
      }
      return mapAttachmentRow({
        ...existing,
        extractedText,
        extractionStatus,
      });
    });
  }

  listAttachments(
    workspaceId: string,
    options?: ListAttachmentsOptions,
  ): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() => {
      const conditions = [eq(attachments.workspaceId, workspaceId)];
      if (options?.documentId) {
        conditions.push(eq(attachments.documentId, options.documentId));
      }
      if (options?.orphanOnly) {
        conditions.push(isNull(attachments.documentId));
      }
      const rows = this.ctx.db
        .select()
        .from(attachments)
        .where(and(...conditions))
        .orderBy(desc(attachments.createdAt))
        .all();
      return rows.map(mapAttachmentRow);
    });
  }

  listAttachmentsByDocument(
    workspaceId: string,
    documentId: string,
  ): Promise<readonly AttachmentRecord[]> {
    return this.listAttachments(workspaceId, { documentId: asDocumentId(documentId) });
  }

  deleteAttachment(workspaceId: string, attachmentId: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: attachments.id, documentId: attachments.documentId })
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)))
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
      }
      const docMeta = existing.documentId
        ? lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, existing.documentId)
        : null;
      this.ctx.db.delete(attachments).where(eq(attachments.id, attachmentId)).run();
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "attachment_meta",
          entityId: attachmentId,
          op: "del",
          documentId: existing.documentId,
          spaceId: docMeta?.spaceId ?? null,
        },
      ]);
    });
  }

  bindDocumentId(
    workspaceId: string,
    attachmentId: string,
    documentId: DocumentId,
  ): Promise<AttachmentRecord | null> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)))
        .get();
      if (!existing) return null;
      if (existing.documentId === documentId) {
        return mapAttachmentRow(existing);
      }
      this.ctx.db
        .update(attachments)
        .set({ documentId })
        .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)))
        .run();
      const docMeta = lookupDocumentMetaForSync(this.ctx.sqlite, workspaceId, documentId);
      if (docMeta && docMeta.trashedAt === null) {
        recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
          {
            entityType: "attachment_meta",
            entityId: attachmentId,
            op: "put",
            documentId,
            spaceId: docMeta.spaceId,
            kind: docMeta.kind,
            visibility: docMeta.visibility,
          },
        ]);
      }
      return mapAttachmentRow({ ...existing, documentId });
    });
  }

  findOrphanAttachments(workspaceId: string): Promise<readonly AttachmentRecord[]> {
    return syncToPromise(() => {
      const candidates = this.ctx.db
        .select()
        .from(attachments)
        .where(and(eq(attachments.workspaceId, workspaceId), isNull(attachments.documentId)))
        .all();
      if (candidates.length === 0) return [];

      // Reference checks run inside SQLite via `instr()` instead of loading & concatenating every
      // active document/outline markdown body into one JS string (5 000 docs ≈ 40 MB, duplicated by
      // `join`, then one `String.includes` scan per orphan candidate). Both probes are LIMIT 1: we
      // only need to know whether the attachment id occurs anywhere in the live corpus.
      const documentProbe = this.ctx.sqlite.query<{ found: number }, [string, string]>(
        `SELECT 1 AS found FROM documents
         WHERE workspace_id = ? AND trashed_at IS NULL
           AND instr(content_markdown, ?) > 0
         LIMIT 1`,
      );
      const outlineProbe = this.ctx.sqlite.query<{ found: number }, [string, string, string]>(
        `SELECT 1 AS found FROM outline_nodes n
         INNER JOIN documents d ON n.document_id = d.id
         WHERE d.workspace_id = ? AND d.trashed_at IS NULL AND n.deleted_at IS NULL
           AND (instr(n.content_markdown, ?) > 0 OR instr(COALESCE(n.note_markdown, ''), ?) > 0)
         LIMIT 1`,
      );

      return candidates
        .filter((att) => {
          if (documentProbe.get(workspaceId, att.id)) return false;
          return !outlineProbe.get(workspaceId, att.id, att.id);
        })
        .map(mapAttachmentRow);
    });
  }

  createDocumentAsset(
    workspaceId: string,
    input: CreateDocumentAssetInput,
  ): Promise<DocumentAsset> {
    return this.ctx.tx.runAtomic(() => createDocumentAssetSync(this.ctx, workspaceId, input));
  }

  getDocumentAssetById(
    workspaceId: string,
    assetId: DocumentAssetId | string,
  ): Promise<DocumentAsset | null> {
    return syncToPromise(() => getDocumentAssetByIdSync(this.ctx, workspaceId, assetId));
  }

  getDocumentAssetByDocumentId(
    workspaceId: string,
    documentId: DocumentId | string,
  ): Promise<DocumentAsset | null> {
    return syncToPromise(() =>
      getDocumentAssetByDocumentIdSync(this.ctx, workspaceId, documentId),
    );
  }

  listDocumentAssets(
    workspaceId: string,
    options?: { readonly assetKind?: AssetKind | undefined },
  ): Promise<readonly DocumentAsset[]> {
    return syncToPromise(() => listDocumentAssetsSync(this.ctx, workspaceId, options));
  }

  updateDocumentAsset(
    workspaceId: string,
    assetId: DocumentAssetId | string,
    patch: UpdateDocumentAssetPatch,
  ): Promise<DocumentAsset> {
    return this.ctx.tx.runAtomic(() =>
      updateDocumentAssetSync(this.ctx, workspaceId, assetId, patch),
    );
  }

  deleteDocumentAsset(workspaceId: string, assetId: DocumentAssetId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      deleteDocumentAssetSync(this.ctx, workspaceId, assetId),
    );
  }

  createDocumentArtifact(
    workspaceId: string,
    input: CreateDocumentArtifactRepoInput,
  ): Promise<DocumentArtifact> {
    return this.ctx.tx.runAtomic(() => createDocumentArtifactSync(this.ctx, workspaceId, input));
  }

  getDocumentArtifactById(
    workspaceId: string,
    artifactId: DocumentArtifactId | string,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<DocumentArtifact | null> {
    return syncToPromise(() =>
      getDocumentArtifactByIdSync(this.ctx, workspaceId, artifactId, options),
    );
  }

  listDocumentArtifactsByDocument(
    workspaceId: string,
    documentId: DocumentId | string,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<readonly DocumentArtifactSummary[]> {
    return syncToPromise(() =>
      listDocumentArtifactsByDocumentSync(this.ctx, workspaceId, documentId, options),
    );
  }

  updateDocumentArtifact(
    workspaceId: string,
    artifactId: DocumentArtifactId | string,
    patch: UpdateDocumentArtifactRepoPatch,
  ): Promise<DocumentArtifact> {
    return this.ctx.tx.runAtomic(() =>
      updateDocumentArtifactSync(this.ctx, workspaceId, artifactId, patch),
    );
  }

  softDeleteDocumentArtifact(
    workspaceId: string,
    artifactId: DocumentArtifactId | string,
  ): Promise<DocumentArtifact> {
    return this.ctx.tx.runAtomic(() =>
      softDeleteDocumentArtifactSync(this.ctx, workspaceId, artifactId),
    );
  }
}
