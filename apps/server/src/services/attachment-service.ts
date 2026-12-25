import {
  ignoreExpectedError,
  InkadeError,
  type AttachmentId,
  type AttachmentRecord,
  type BindEntityAttachmentInput,
  type EntityAttachmentRecord,
  type OpenEntityType,
  type UnbindEntityAttachmentInput,
  type WorkspaceId,
} from "@inkade/core";
import type { ExecutionContext } from "../application/execution-context.ts";
import {
  INTERNAL_ATTACHMENT_UPLOAD_PATH,
  normalizeAttachmentFilename,
} from "../lib/internal-asset-urls.ts";
import type { Principal } from "../types.ts";
import {
  drainPendingBlobUnlinksOp,
  executeTransactionalOrphanCleanup,
  renewAttachmentDraftLease,
  type OrphanCleanupOutcome,
} from "./attachment-orphan-gc.ts";
import {
  assertAttachmentUploadAuthorized,
  type AttachmentDraftScope,
} from "./attachment-upload-auth.ts";
import {
  deleteBlobsByStorageKeysOp,
  releaseBlobOnRollback,
  type BlobReleaseDeps,
  type DeleteBlobsByStorageKeysOptions,
} from "./blob/blob-unlink-ops.ts";
import { scheduleAttachmentImageOcrIfConfigured } from "./blob/image-ocr.ts";
import {
  createLocalBlobObjectStore,
  type BlobObjectStore,
  type ResolvedBlobHandle,
} from "./blob/object-store.ts";
import { resolveAttachmentsRoot } from "./blob-workspace-lock.ts";
import {
  authorizeAttachmentEntity,
  bindAttachmentToEntityOp,
  getAttachmentOp,
  listAttachmentsOp,
  listEntityAttachmentsOp,
  setAttachmentExtractedTextOp,
  unbindAttachmentFromEntityOp,
} from "./attachment/binding-ops.ts";
import {
  buildAttachmentOrphanGcContext,
  deleteAttachmentOp,
  downloadAttachmentOp,
  resolveDownloadBlobOp,
  resolvePublicBlobByIdOp,
} from "./attachment/download-and-gc-ops.ts";
import {
  DEFAULT_ATTACHMENT_DRAFT_LEASE_MS,
  DEFAULT_MAX_ATTACHMENT_BYTES,
  type AttachmentOpsContext,
  type AttachmentServiceDeps,
  type AttachmentUploadSpec,
  type UploadAttachmentFromFileInput,
  type UploadAttachmentResult,
  type UploadAttachmentServiceInput,
} from "./attachment/types.ts";
import {
  uploadAttachmentFromFileOp,
  uploadAttachmentOp,
} from "./attachment/upload-ops.ts";

export {
  assertCanBindExistingAttachment,
  purgeDocumentAttachmentFts,
  type AttachmentBindingAuthDeps,
} from "./attachment-binding-auth.ts";
export type {
  AttachmentServiceDeps,
  AttachmentUploadSpec,
  UploadAttachmentFromFileInput,
  UploadAttachmentResult,
  UploadAttachmentServiceInput,
} from "./attachment/types.ts";

export class AttachmentService {
  private readonly attachmentsRoot: string;
  private readonly blobStore: BlobObjectStore;
  private readonly maxBytes: number;
  private readonly draftLeaseTtlMs: number;
  private readonly ops: AttachmentOpsContext;

  constructor(private readonly deps: AttachmentServiceDeps) {
    this.attachmentsRoot = resolveAttachmentsRoot(deps.blobStorageDir);
    this.blobStore = deps.blobStore ?? createLocalBlobObjectStore(this.attachmentsRoot);
    this.maxBytes = deps.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    this.draftLeaseTtlMs = deps.draftLeaseTtlMs ?? DEFAULT_ATTACHMENT_DRAFT_LEASE_MS;
    this.ops = {
      kernel: deps.kernel,
      attachmentsRoot: this.attachmentsRoot,
      blobStore: this.blobStore,
      maxBytes: this.maxBytes,
      draftLeaseTtlMs: this.draftLeaseTtlMs,
      sseHub: deps.sseHub,
      auditService: deps.auditService,
      blobProcessors: deps.blobProcessors,
      logger: deps.logger,
      nowIso: () => this.nowIso(),
      draftLeaseExpiryIso: () => this.draftLeaseExpiryIso(),
      blobReleaseDeps: () => this.blobReleaseDeps(),
      authorizeEntity: (principal, entityType, entityId, action) =>
        authorizeAttachmentEntity(this.deps.kernel, principal, entityType, entityId, action),
      getAttachment: (principal, attachmentId) => this.getAttachment(principal, attachmentId),
      bindToEntity: (principal, attachmentId, rawInput, ctx) =>
        this.bindToEntity(principal, attachmentId, rawInput, ctx),
      setAttachmentExtractedText: (principal, attachmentId, rawText) =>
        this.setAttachmentExtractedText(principal, attachmentId, rawText),
      scheduleAsyncImageOcrIfConfigured: (principal, attachment, ctx) =>
        this.scheduleAsyncImageOcrIfConfigured(principal, attachment, ctx),
      releaseRolledBackStorageFile: (workspaceId, storageKey) =>
        this.releaseRolledBackStorageFile(workspaceId, storageKey),
      deleteBlobsByStorageKeys: (storageKeys) => this.deleteBlobsByStorageKeys(storageKeys),
    };
  }

  private blobReleaseDeps(): BlobReleaseDeps {
    return {
      kernel: this.deps.kernel,
      blobStore: this.blobStore,
      attachmentsRoot: this.attachmentsRoot,
      nowIso: () => this.nowIso(),
      ...(this.deps.logger !== undefined ? { logger: this.deps.logger } : {}),
    };
  }

  private nowIso(): string {
    return this.deps.now ? this.deps.now() : new Date().toISOString();
  }

  private draftLeaseExpiryIso(): string {
    return new Date(Date.parse(this.nowIso()) + this.draftLeaseTtlMs).toISOString();
  }

  private async releaseRolledBackStorageFile(
    workspaceId: WorkspaceId,
    storageKey: string,
  ): Promise<void> {
    await releaseBlobOnRollback(this.blobReleaseDeps(), workspaceId, storageKey).catch(
      (err: unknown) => {
        this.deps.logger?.warn(
          { err, storageKey },
          "Failed to record pending unlink for rolled-back attachment blob",
        );
        if (!this.deps.logger) ignoreExpectedError(err, "cleanup_best_effort");
      },
    );
  }

  private async scheduleAsyncImageOcrIfConfigured(
    principal: Principal,
    attachment: AttachmentRecord,
    ctx?: ExecutionContext,
  ): Promise<void> {
    await scheduleAttachmentImageOcrIfConfigured({
      kernel: this.deps.kernel,
      blobProcessors: this.deps.blobProcessors,
      getBytes: (storageKey, maxBytes) => this.blobStore.getBytes(storageKey, maxBytes),
      logger: this.deps.logger,
      principal,
      attachment,
      ctx,
    });
  }

  async createUploadSpec(
    principal: Principal,
    input: {
      readonly filename: string;
      readonly mimeType?: string | undefined;
      readonly byteSize?: number | undefined;
    },
  ): Promise<AttachmentUploadSpec> {
    await assertAttachmentUploadAuthorized(this.deps.kernel, principal);
    if (input.byteSize !== undefined && input.byteSize > this.maxBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Attachment size ${input.byteSize} exceeds max limit of ${this.maxBytes} bytes`,
      );
    }
    return {
      uploadUrl: INTERNAL_ATTACHMENT_UPLOAD_PATH,
      method: "POST",
      maxBytes: this.maxBytes,
      filename: normalizeAttachmentFilename(input.filename),
      mimeType: input.mimeType?.trim() || "application/octet-stream",
    };
  }

  async uploadAttachment(
    principal: Principal,
    input: UploadAttachmentServiceInput,
    ctx?: ExecutionContext,
    options?: {
      readonly maxBytes?: number | undefined;
      readonly draftScope?: AttachmentDraftScope | undefined;
    },
  ): Promise<UploadAttachmentResult> {
    return uploadAttachmentOp(this.ops, principal, input, ctx, options);
  }

  async uploadAttachmentFromFile(
    principal: Principal,
    input: UploadAttachmentFromFileInput,
    ctx?: ExecutionContext,
    options?: {
      readonly maxBytes?: number | undefined;
      readonly draftScope?: AttachmentDraftScope | undefined;
    },
  ): Promise<UploadAttachmentResult> {
    return uploadAttachmentFromFileOp(this.ops, principal, input, ctx, options);
  }

  async setAttachmentExtractedText(
    principal: Principal,
    attachmentId: AttachmentId,
    rawText: string,
  ): Promise<AttachmentRecord> {
    return setAttachmentExtractedTextOp(this.ops, principal, attachmentId, rawText);
  }

  async getAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<AttachmentRecord> {
    return getAttachmentOp(this.ops, principal, attachmentId);
  }

  async bindToEntity(
    principal: Principal,
    attachmentId: AttachmentId,
    rawInput: BindEntityAttachmentInput,
    ctx?: ExecutionContext,
  ): Promise<EntityAttachmentRecord> {
    return bindAttachmentToEntityOp(this.ops, principal, attachmentId, rawInput, ctx);
  }

  async unbindFromEntity(
    principal: Principal,
    attachmentId: AttachmentId,
    rawInput: UnbindEntityAttachmentInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly unbound: true }> {
    return unbindAttachmentFromEntityOp(this.ops, principal, attachmentId, rawInput, ctx);
  }

  async listEntityAttachments(
    principal: Principal,
    filter?: {
      readonly entityType?: OpenEntityType | undefined;
      readonly entityId?: string | undefined;
      readonly attachmentId?: AttachmentId | undefined;
    },
  ): Promise<readonly EntityAttachmentRecord[]> {
    return listEntityAttachmentsOp(this.ops, principal, filter);
  }

  async listAttachments(
    principal: Principal,
    options?: {
      readonly entityType?: OpenEntityType | undefined;
      readonly entityId?: string | undefined;
      readonly orphanOnly?: boolean | undefined;
    },
  ): Promise<readonly AttachmentRecord[]> {
    return listAttachmentsOp(this.ops, principal, options);
  }

  async resolveDownloadBlob(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<ResolvedBlobHandle> {
    return resolveDownloadBlobOp(this.ops, principal, attachmentId);
  }

  async downloadAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly bytes: Uint8Array }> {
    return downloadAttachmentOp(this.ops, principal, attachmentId);
  }

  async resolvePublicBlobById(
    workspaceId: Principal["workspaceId"],
    attachmentId: AttachmentId,
  ): Promise<ResolvedBlobHandle> {
    return resolvePublicBlobByIdOp(this.ops, workspaceId, attachmentId);
  }

  async deleteBlobsByStorageKeys(
    storageKeys: readonly string[],
    options?: DeleteBlobsByStorageKeysOptions,
  ): Promise<void> {
    await deleteBlobsByStorageKeysOp(this.blobReleaseDeps(), storageKeys, options);
  }

  /** Drains durable pre-commit unlink intents left behind by a crash, under the workspace lock. */
  async drainPendingBlobUnlinksOnStartup(): Promise<void> {
    await drainPendingBlobUnlinksOp(this.blobReleaseDeps(), this.nowIso());
  }

  /** Tombstones a blob and releases its physical file only when it was the final live row. */
  async deleteAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly releasableStorageKey: string | null }> {
    return deleteAttachmentOp(this.ops, principal, attachmentId, ctx);
  }

  async renewDraftLease(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<AttachmentRecord> {
    return renewAttachmentDraftLease(
      buildAttachmentOrphanGcContext(this.ops),
      principal,
      attachmentId,
    );
  }

  async cleanupOrphans(
    principal: Principal,
    attachmentIds?: readonly AttachmentId[],
    ctx?: ExecutionContext,
  ): Promise<OrphanCleanupOutcome> {
    return executeTransactionalOrphanCleanup(
      buildAttachmentOrphanGcContext(this.ops),
      principal,
      attachmentIds,
      ctx,
    );
  }
}
