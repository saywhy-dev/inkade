import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import {
  createId,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  isInkadeError,
  type AttachmentId,
  type AttachmentRecord,
  type DocumentId,
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  ListAttachmentsOptions,
  SearchFtsRepo,
  SpaceRepo,
} from "@inkade/db";
import { sha256Hex } from "../auth/tokens.ts";
import {
  buildAttachmentDownloadUrl,
  INTERNAL_ATTACHMENT_UPLOAD_PATH,
  normalizeAttachmentFilename,
} from "../lib/internal-asset-urls.ts";
import type { Principal } from "../types.ts";
import {
  assertAdminPrincipal,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
  loadAuthorizedActiveDocument,
  loadDocumentMapByIds,
} from "./scope-guard.ts";

export interface UploadAttachmentInput {
  readonly documentId?: DocumentId | null | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly extractedText?: string | undefined;
}

export interface UploadAttachmentResult {
  readonly attachment: AttachmentRecord;
  readonly downloadUrl: string;
}

export interface AttachmentUploadSpec {
  readonly uploadUrl: string;
  readonly method: "POST";
  readonly contentTypes: readonly string[];
  readonly documentId: DocumentId | null;
  readonly filename: string;
  readonly mimeType: string;
}

export class AttachmentService {
  private readonly attachmentsRoot: string;

  constructor(
    private readonly attachmentRepo: AttachmentRepo,
    private readonly documentRepo: DocumentRepo,
    private readonly spaceRepo: SpaceRepo,
    dataDir: string,
    private readonly extraDeps?: {
      readonly searchFtsRepo?: SearchFtsRepo | undefined;
      readonly onDocumentChanged?: ((workspaceId: Principal["workspaceId"], docId: DocumentId) => void) | undefined;
    },
  ) {
    this.attachmentsRoot = resolve(dataDir, "attachments");
  }

  private async indexAttachmentExtractedText(
    principal: Principal,
    attachment: AttachmentRecord,
    extractedText: string,
  ): Promise<void> {
    const cleanText = extractedText.trim();
    if (!cleanText || !attachment.documentId || !this.extraDeps?.searchFtsRepo) return;
    const doc = await this.documentRepo.getDocumentById(principal.workspaceId, attachment.documentId);
    if (!doc || doc.trashedAt !== null) return;
    await this.extraDeps.searchFtsRepo.upsertFtsEntry({
      entityKey: `att:${attachment.id}`,
      workspaceId: principal.workspaceId,
      entityType: "document",
      documentId: doc.id,
      nodeId: null,
      spaceId: doc.spaceId,
      kind: doc.kind,
      title: `${doc.title} (${attachment.filename})`,
      body: cleanText,
    });
    this.extraDeps.onDocumentChanged?.(principal.workspaceId, doc.id);
  }

  private resolveSafeBlobPath(storageKey: string): string {
    const target = resolve(this.attachmentsRoot, storageKey);
    const rootWithSep = this.attachmentsRoot.endsWith(sep)
      ? this.attachmentsRoot
      : `${this.attachmentsRoot}${sep}`;
    if (!target.startsWith(rootWithSep)) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid attachment storage key");
    }
    return target;
  }

  private async assertUploadAuthorized(
    principal: Principal,
    documentId: DocumentId | null | undefined,
  ): Promise<void> {
    if (documentId) {
      await loadAuthorizedActiveDocument(
        { documentRepo: this.documentRepo, spaceRepo: this.spaceRepo },
        principal,
        documentId,
        "append",
      );
      return;
    }

    if (principal.scope.permission === "read") {
      throw new InkadeError("FORBIDDEN", 'token permission "read" cannot upload attachments');
    }
  }

  async createUploadSpec(
    principal: Principal,
    input: {
      readonly documentId?: DocumentId | null | undefined;
      readonly filename: string;
      readonly mimeType?: string | undefined;
    },
  ): Promise<AttachmentUploadSpec> {
    await this.assertUploadAuthorized(principal, input.documentId);
    const cleanFilename = normalizeAttachmentFilename(input.filename);
    return {
      uploadUrl: INTERNAL_ATTACHMENT_UPLOAD_PATH,
      method: "POST",
      contentTypes: ["multipart/form-data", "application/json"],
      documentId: input.documentId ?? null,
      filename: cleanFilename,
      mimeType: input.mimeType?.trim() || "application/octet-stream",
    };
  }

  async uploadAttachment(
    principal: Principal,
    input: UploadAttachmentInput,
  ): Promise<UploadAttachmentResult> {
    await this.assertUploadAuthorized(principal, input.documentId);

    const attachmentId = createId(ID_PREFIXES.attachment);
    const safeFilename = normalizeAttachmentFilename(input.filename);
    const mimeType = input.mimeType.trim() || "application/octet-stream";
    const sha256 = await sha256Hex(input.bytes);
    const storageKey = `${principal.workspaceId}/${attachmentId}`;
    const blobPath = this.resolveSafeBlobPath(storageKey);

    await mkdir(dirname(blobPath), { recursive: true });
    await writeFile(blobPath, input.bytes);

    let attachment = await this.attachmentRepo.createAttachment(principal.workspaceId, {
      id: attachmentId,
      documentId: input.documentId ?? null,
      mimeType,
      byteSize: input.bytes.byteLength,
      sha256,
      storageKey,
      filename: safeFilename,
    });

    if (input.extractedText?.trim()) {
      const updated = await this.attachmentRepo.updateAttachmentExtraction(
        principal.workspaceId,
        attachment.id,
        input.extractedText.trim(),
        "ready",
      );
      if (updated) {
        attachment = updated;
        await this.indexAttachmentExtractedText(principal, attachment, input.extractedText);
      }
    }

    return {
      attachment,
      downloadUrl: buildAttachmentDownloadUrl(attachment.id),
    };
  }

  async setAttachmentExtractedText(
    principal: Principal,
    attachmentId: AttachmentId,
    extractedText: string,
  ): Promise<AttachmentRecord> {
    const existing = await this.getAttachment(principal, attachmentId);
    if (existing.documentId) {
      await loadAuthorizedActiveDocument(
        { documentRepo: this.documentRepo, spaceRepo: this.spaceRepo },
        principal,
        existing.documentId,
        "append",
      );
    } else if (principal.scope.permission === "read") {
      throw new InkadeError("FORBIDDEN", 'token permission "read" cannot update attachments');
    }
    const clean = extractedText.trim();
    const updated = await this.attachmentRepo.updateAttachmentExtraction(
      principal.workspaceId,
      attachmentId,
      clean || null,
      clean ? "ready" : "none",
    );
    if (!updated) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }
    if (clean) {
      await this.indexAttachmentExtractedText(principal, updated, clean);
    }
    return updated;
  }

  async getAttachment(principal: Principal, attachmentId: AttachmentId): Promise<AttachmentRecord> {
    const attachment = await this.attachmentRepo.getAttachmentById(
      principal.workspaceId,
      attachmentId,
    );
    if (!attachment) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }

    if (!attachment.documentId) {
      const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);
      assertAdminPrincipal(principal, allSpaces);
      return attachment;
    }

    try {
      await loadAuthorizedActiveDocument(
        { documentRepo: this.documentRepo, spaceRepo: this.spaceRepo },
        principal,
        attachment.documentId,
        "read",
      );
    } catch (err) {
      if (isInkadeError(err) && err.code === "NOT_FOUND") {
        const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);
        assertAdminPrincipal(principal, allSpaces);
        return attachment;
      }
      throw err;
    }

    return attachment;
  }

  async downloadAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly bytes: Uint8Array }> {
    const attachment = await this.getAttachment(principal, attachmentId);
    const blobPath = this.resolveSafeBlobPath(attachment.storageKey);

    let data: Buffer;
    try {
      data = await readFile(blobPath);
    } catch {
      throw new InkadeError("NOT_FOUND", `Attachment blob "${attachmentId}" is missing on disk`);
    }

    const bytes = new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    const actualHash = await sha256Hex(bytes);
    if (actualHash !== attachment.sha256) {
      throw new InkadeError("INTERNAL_ERROR", `Attachment "${attachmentId}" failed SHA-256 check`);
    }

    return { attachment, bytes };
  }

  async listAttachments(
    principal: Principal,
    options?: ListAttachmentsOptions,
  ): Promise<readonly AttachmentRecord[]> {
    const [allSpaces, items] = await Promise.all([
      getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId),
      this.attachmentRepo.listAttachments(principal.workspaceId, options),
    ]);
    if (items.length === 0) return [];

    const docCache = await loadDocumentMapByIds(
      this.documentRepo,
      principal.workspaceId,
      items.map((a) => a.documentId),
    );

    const isAdmin = isUnrestrictedAdmin(principal);

    return items.filter((att) => {
      if (!att.documentId) {
        return isAdmin;
      }
      const doc = docCache.get(att.documentId);
      if (!doc || doc.trashedAt !== null) {
        return isAdmin;
      }
      return evaluateScopeAccess(
        principal.scope,
        "read",
        { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
        allSpaces,
      ).allowed;
    });
  }

  async deleteBlobsByStorageKeys(storageKeys: readonly string[]): Promise<void> {
    const uniqueKeys = [...new Set(storageKeys.filter((k) => k.trim().length > 0))];
    for (const key of uniqueKeys) {
      try {
        const blobPath = this.resolveSafeBlobPath(key);
        await rm(blobPath, { force: true }).catch((err) => {
          console.warn("Best-effort blob removal failed:", key, err);
        });
      } catch (err) {
        console.warn("Skipped invalid attachment storage key during cleanup:", key, err);
      }
    }
  }

  async cleanupOrphans(principal: Principal): Promise<{
    readonly deletedCount: number;
    readonly freedBytes: number;
    readonly deletedIds: readonly AttachmentId[];
  }> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.spaceRepo,
      principal.workspaceId,
    );
    assertAdminPrincipal(principal, allSpaces);

    const orphans = await this.attachmentRepo.findOrphanAttachments(principal.workspaceId);
    const deletedIds: AttachmentId[] = [];
    let freedBytes = 0;

    for (const att of orphans) {
      const blobPath = this.resolveSafeBlobPath(att.storageKey);
      await rm(blobPath, { force: true }).catch((err) => {
        console.warn("Orphan blob removal failed:", att.id, err);
      });
      await this.attachmentRepo.deleteAttachment(principal.workspaceId, att.id);
      deletedIds.push(att.id);
      freedBytes += att.byteSize;
    }

    return {
      deletedCount: deletedIds.length,
      freedBytes,
      deletedIds,
    };
  }
}
