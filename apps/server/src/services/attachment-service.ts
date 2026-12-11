import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import {
  createId,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  isClientDeterministicId,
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
import { publishDocumentEntityChanged } from "../realtime/entity-events.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
  iterateDocumentSummaryBatches,
  loadAuthorizedActiveDocument,
  loadDocumentMapByIds,
} from "./scope-guard.ts";

const UPLOADING_HALF_STATE_WINDOW_MS = 24 * 60 * 60 * 1000;
/**
 * Bounded half-state check: a pending upload is discovered by looking only at the newest handful of
 * documents. A random 404 must never read thousands of document bodies.
 */
const UPLOADING_HALF_STATE_MAX_DOCS = 20;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const DEFAULT_MAX_ATTACHMENT_UPLOAD_BYTES = 100 * 1024 * 1024;

function resolveMaxAttachmentUploadBytes(
  rawValue: string | undefined = process.env.INKADE_ATTACHMENT_MAX_BYTES,
): number {
  const parsed = Number(rawValue ?? "");
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return DEFAULT_MAX_ATTACHMENT_UPLOAD_BYTES;
  }
  return Math.floor(parsed);
}

export interface UploadAttachmentServiceInput {
  readonly id?: AttachmentId | undefined;
  readonly sha256?: string | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly extractedText?: string | undefined;
}

export interface UploadAttachmentResult {
  readonly attachment: AttachmentRecord;
  readonly downloadUrl: string;
  readonly idempotentReplay?: boolean | undefined;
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
  readonly dataDir: string;
  private readonly attachmentsRoot: string;

  constructor(
    private readonly attachmentRepo: AttachmentRepo,
    private readonly documentRepo: DocumentRepo,
    private readonly spaceRepo: SpaceRepo,
    dataDir: string,
    private readonly extraDeps?: {
      readonly searchFtsRepo?: SearchFtsRepo | undefined;
      readonly sseHub?: SseHub | undefined;
      readonly onDocumentChanged?: ((workspaceId: Principal["workspaceId"], docId: DocumentId) => void) | undefined;
    },
  ) {
    this.dataDir = resolve(dataDir);
    this.attachmentsRoot = resolve(this.dataDir, "attachments");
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

    assertNonEmptyWritePrincipal(principal, "upload attachments");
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

  private async ensureBlobFileExists(storageKey: string, bytes: Uint8Array): Promise<void> {
    const blobPath = this.resolveSafeBlobPath(storageKey);
    try {
      await access(blobPath);
    } catch {
      await mkdir(dirname(blobPath), { recursive: true });
      await writeFile(blobPath, bytes);
    }
  }

  private async reconcileExistingDeterministicUpload(
    principal: Principal,
    existing: AttachmentRecord,
    input: UploadAttachmentServiceInput,
    actualSha256: string,
  ): Promise<UploadAttachmentResult> {
    if (existing.sha256 !== actualSha256) {
      throw new InkadeError(
        "CONFLICT",
        `Attachment "${existing.id}" already exists with a different SHA-256`,
      );
    }
    if (input.documentId && existing.documentId && existing.documentId !== input.documentId) {
      throw new InkadeError(
        "CONFLICT",
        `Attachment "${existing.id}" is already bound to another document`,
      );
    }

    let resolved = existing;
    if (input.documentId && !existing.documentId) {
      const bound = await this.attachmentRepo.bindDocumentId(
        principal.workspaceId,
        existing.id,
        input.documentId,
      );
      if (bound) {
        resolved = bound;
      }
    }

    await this.ensureBlobFileExists(resolved.storageKey, input.bytes);

    if (input.extractedText?.trim() && resolved.extractionStatus === "none") {
      const updated = await this.attachmentRepo.updateAttachmentExtraction(
        principal.workspaceId,
        resolved.id,
        input.extractedText.trim(),
        "ready",
      );
      if (updated) {
        resolved = updated;
        await this.indexAttachmentExtractedText(principal, resolved, input.extractedText);
      }
    }

    return {
      attachment: resolved,
      downloadUrl: buildAttachmentDownloadUrl(resolved.id),
      idempotentReplay: true,
    };
  }

  async uploadAttachment(
    principal: Principal,
    input: UploadAttachmentServiceInput,
  ): Promise<UploadAttachmentResult> {
    await this.assertUploadAuthorized(principal, input.documentId);
    const maxUploadBytes = resolveMaxAttachmentUploadBytes();
    if (input.bytes.byteLength > maxUploadBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Attachment exceeds maximum upload size of ${maxUploadBytes} bytes`,
        { maxBytes: maxUploadBytes },
      );
    }

    if (input.id !== undefined && !isClientDeterministicId(ID_PREFIXES.attachment, input.id)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        'Client-supplied attachment id must match deterministic "att_<16+ chars>" format',
      );
    }

    const sha256 = await sha256Hex(input.bytes);
    if (input.sha256 !== undefined) {
      const expectedSha256 = input.sha256.trim().toLowerCase();
      if (!SHA256_HEX_RE.test(expectedSha256) || expectedSha256 !== sha256) {
        throw new InkadeError("VALIDATION_ERROR", "Attachment SHA-256 mismatch");
      }
    }

    if (input.id !== undefined) {
      const existing = await this.attachmentRepo.getAttachmentById(
        principal.workspaceId,
        input.id,
      );
      if (existing) {
        return this.reconcileExistingDeterministicUpload(principal, existing, input, sha256);
      }
    }

    const attachmentId = input.id ?? createId(ID_PREFIXES.attachment);
    const safeFilename = normalizeAttachmentFilename(input.filename);
    const mimeType = input.mimeType.trim() || "application/octet-stream";
    const storageKey = `${principal.workspaceId}/${attachmentId}`;
    const blobPath = this.resolveSafeBlobPath(storageKey);

    await mkdir(dirname(blobPath), { recursive: true });
    await writeFile(blobPath, input.bytes);

    let attachment: AttachmentRecord;
    try {
      attachment = await this.attachmentRepo.createAttachment(principal.workspaceId, {
        id: attachmentId,
        documentId: input.documentId ?? null,
        mimeType,
        byteSize: input.bytes.byteLength,
        sha256,
        storageKey,
        filename: safeFilename,
      });
    } catch (err) {
      if (input.id !== undefined) {
        const raced = await this.attachmentRepo.getAttachmentById(
          principal.workspaceId,
          input.id,
        );
        if (raced) {
          return this.reconcileExistingDeterministicUpload(principal, raced, input, sha256);
        }
        await rm(blobPath, { force: true }).catch(() => {
          // best-effort rollback of unreferenced file on cross-workspace ID collision
        });
        throw new InkadeError(
          "FORBIDDEN",
          `Attachment id "${input.id}" belongs to another workspace`,
        );
      }
      throw err;
    }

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
    } else {
      assertNonEmptyWritePrincipal(principal, "update attachments");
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

  /**
   * Attachments whose parent document is unreadable (orphaned, hidden, or trashed) may only be read
   * by an unrestricted workspace admin; everyone else gets the same `NOT_FOUND` an absent attachment
   * produces, so attachment ids cannot be probed for existence.
   */
  private assertCanReadUnboundAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
  ): void {
    if (isUnrestrictedAdmin(principal)) return;
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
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
      this.assertCanReadUnboundAttachment(principal, attachmentId);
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
        // The parent document is hidden, trashed, or gone: an unreadable attachment must be
        // indistinguishable from an absent one (previously a 403 admin-requirement oracle).
        this.assertCanReadUnboundAttachment(principal, attachmentId);
        return attachment;
      }
      throw err;
    }

    return attachment;
  }

  async bindDocument(
    principal: Principal,
    attachmentId: AttachmentId,
    documentId: DocumentId,
  ): Promise<AttachmentRecord> {
    const existing = await this.attachmentRepo.getAttachmentById(
      principal.workspaceId,
      attachmentId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }

    const { doc } = await loadAuthorizedActiveDocument(
      { documentRepo: this.documentRepo, spaceRepo: this.spaceRepo },
      principal,
      documentId,
      "write",
    );

    if (existing.documentId === documentId) {
      return existing;
    }

    if (existing.documentId !== null) {
      try {
        await loadAuthorizedActiveDocument(
          { documentRepo: this.documentRepo, spaceRepo: this.spaceRepo },
          principal,
          existing.documentId,
          "read",
        );
      } catch (err) {
        if (isInkadeError(err) && err.code === "NOT_FOUND") {
          throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
        }
        throw err;
      }
      throw new InkadeError(
        "CONFLICT",
        `Attachment "${attachmentId}" is already bound to another document`,
      );
    }

    const bound = await this.attachmentRepo.bindDocumentId(
      principal.workspaceId,
      attachmentId,
      documentId,
    );
    if (!bound) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }
    if (bound.extractedText) {
      await this.indexAttachmentExtractedText(principal, bound, bound.extractedText);
    }
    this.extraDeps?.onDocumentChanged?.(principal.workspaceId, documentId);
    if (this.extraDeps?.sseHub) {
      publishDocumentEntityChanged(this.extraDeps.sseHub, principal, doc, {
        entity: "document_asset",
        action: "updated",
        entityId: bound.id,
      });
    }
    return bound;
  }

  private async isReferencedByRecentReadableDocument(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<boolean> {
    const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);
    const scopeFilter = buildScopeFilter(principal, allSpaces);
    if (scopeFilter.isEmpty) {
      return false;
    }

    const cutoffMs = Date.now() - UPLOADING_HALF_STATE_WINDOW_MS;
    const downloadUrl = buildAttachmentDownloadUrl(attachmentId);
    const escapedId = attachmentId.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const idTokenRe = new RegExp(`(?:^|[^A-Za-z0-9_-])${escapedId}(?:$|[^A-Za-z0-9_-])`);

    for await (const batch of iterateDocumentSummaryBatches(
      this.documentRepo,
      principal.workspaceId,
      {
        spaceIds: scopeFilter.spaceIds,
        allowedKinds: scopeFilter.allowedKinds,
        tagAllowlist: scopeFilter.tagAllowlist,
        includeTrashed: false,
        includeSystem: true,
        maxDocuments: UPLOADING_HALF_STATE_MAX_DOCS,
      },
    )) {
      for (const summary of batch) {
        if (summary.visibility === "system_hidden" || summary.trashedAt !== null) continue;
        const createdMs = Date.parse(summary.createdAt);
        if (!Number.isFinite(createdMs) || createdMs <= cutoffMs) continue;
        if (
          !evaluateScopeAccess(
            principal.scope,
            "read",
            { spaceId: summary.spaceId, kind: summary.kind, tags: summary.tags },
            allSpaces,
          ).allowed
        ) {
          continue;
        }

        const fullDoc = await this.documentRepo.getDocumentById(principal.workspaceId, summary.id);
        if (!fullDoc || fullDoc.trashedAt !== null) continue;
        if (
          fullDoc.contentMarkdown.includes(downloadUrl) ||
          idTokenRe.test(fullDoc.contentMarkdown)
        ) {
          return true;
        }
      }
    }

    return false;
  }

  async downloadAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly bytes: Uint8Array }> {
    const { attachment, blobPath } = await this.resolveDownloadBlob(principal, attachmentId);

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

  /**
   * Stream-ready download descriptor. Blob bytes are intentionally *not* read or re-hashed here:
   * SHA-256 is verified once on write, and HTTP downloads stream straight from disk (Range-safe).
   */
  async resolveDownloadBlob(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly blobPath: string }> {
    let attachment: AttachmentRecord;
    try {
      attachment = await this.getAttachment(principal, attachmentId);
    } catch (err) {
      if (isInkadeError(err) && err.code === "NOT_FOUND") {
        const uploading = await this.isReferencedByRecentReadableDocument(principal, attachmentId);
        if (uploading) {
          throw new InkadeError(
            "NOT_FOUND",
            `Attachment "${attachmentId}" is still uploading`,
            { attachmentStatus: "uploading" },
          );
        }
      }
      throw err;
    }
    const blobPath = this.resolveSafeBlobPath(attachment.storageKey);
    try {
      await access(blobPath);
    } catch {
      throw new InkadeError("NOT_FOUND", `Attachment blob "${attachmentId}" is missing on disk`);
    }
    return { attachment, blobPath };
  }

  /**
   * Resolves a verified attachment blob inside an already-authorized workspace for public share
   * or public garden endpoints. Callers MUST verify the share/site token and confirm the
   * attachment is explicitly referenced by the published document before calling this helper.
   */
  async resolvePublicBlobById(
    workspaceId: Principal["workspaceId"],
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly blobPath: string }> {
    const attachment = await this.attachmentRepo.getAttachmentById(workspaceId, attachmentId);
    if (!attachment || attachment.workspaceId !== workspaceId) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }
    const blobPath = this.resolveSafeBlobPath(attachment.storageKey);
    try {
      await access(blobPath);
    } catch {
      throw new InkadeError("NOT_FOUND", `Attachment blob "${attachmentId}" is missing on disk`);
    }
    return { attachment, blobPath };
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
