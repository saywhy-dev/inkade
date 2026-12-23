import {
  bindEntityAttachmentInputSchema,
  createEntityChangedPayload,
  createId,
  ID_PREFIXES,
  ignoreExpectedError,
  INKADE_ERROR_CODES,
  InkadeError,
  isCustomEntityType,
  isInkadeError,
  unbindEntityAttachmentInputSchema,
  type AttachmentId,
  type AttachmentRecord,
  type BindEntityAttachmentInput,
  type EntityAttachmentRecord,
  type EntityRef,
  type OpenEntityType,
  type Space,
  type SpaceId,
  type UnbindEntityAttachmentInput,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { sha256Hex } from "../auth/tokens.ts";
import {
  buildAttachmentDownloadUrl,
  INTERNAL_ATTACHMENT_UPLOAD_PATH,
  normalizeAttachmentFilename,
} from "../lib/internal-asset-urls.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { ServerLogger } from "../logger.ts";
import type { Principal } from "../types.ts";
import {
  cancelLiveIntentPendingUnlinks,
  deleteBlobsByStorageKeysOp,
  releaseBlobIfUnreferenced,
  releaseBlobOnRollback,
  type BlobReleaseDeps,
  type DeleteBlobsByStorageKeysOptions,
} from "./blob/blob-unlink-ops.ts";
import { MAX_ATTACHMENT_BYTES, MAX_PDF_BYTES } from "./blob/blob-limits.ts";
import {
  createLocalBlobObjectStore,
  normalizeAndValidateStorageKey,
  type BlobObjectStore,
  type ResolvedBlobHandle,
} from "./blob/object-store.ts";
import {
  decodeExtractedTextPayload,
  indexBoundObjects,
} from "./blob/derivative-commands.ts";
import { scheduleAttachmentImageOcrIfConfigured } from "./blob/image-ocr.ts";
import type { BlobProcessorRegistry } from "./blob/processor-registry.ts";
import {
  drainPendingBlobUnlinksOp,
  executeTransactionalOrphanCleanup,
  isAttachmentReferencedByRecentReadableDocument,
  renewAttachmentDraftLease,
  retryPendingBlobUnlinksWithIntent,
  type AttachmentOrphanGcContext,
  type OrphanCleanupOutcome,
} from "./attachment-orphan-gc.ts";
import {
  contentAddressedStorageKey,
  resolveAttachmentsRoot,
  withWorkspaceBlobLock,
} from "./blob-workspace-lock.ts";
import type { AuditService } from "./audit-service.ts";
import { authorizeTargetEntity } from "./entity-target-auth.ts";
import {
  assertCanBindExistingAttachment,
  canReadCoverBlobHost,
  canReadEntityAttachmentBinding,
  purgeDocumentAttachmentFts,
} from "./attachment-binding-auth.ts";
import {
  enqueueBindingChangedEvent,
  recordUploadAuditInTx,
} from "./attachment-service-helpers.ts";
import {
  assertAttachmentUploadAuthorized,
  BINDABLE_ATTACHMENT_ENTITY_TYPES,
  validateAttachmentUploadInputAndSha,
  type AttachmentDraftScope,
} from "./attachment-upload-auth.ts";
export {
  assertCanBindExistingAttachment,
  purgeDocumentAttachmentFts,
  type AttachmentBindingAuthDeps,
} from "./attachment-binding-auth.ts";

import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
  type ScopeAction,
} from "./scope-guard.ts";

const DEFAULT_MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_BYTES;
/**
 * Default draft lease for an uploaded-but-not-yet-bound attachment. While the lease is live the
 * orphan sweep can never reclaim the bytes, which closes the "upload 201 -> another tab runs
 * cleanup -> commit binds a deleted attachment" window (P0-06).
 */
const DEFAULT_ATTACHMENT_DRAFT_LEASE_MS = 30 * 60 * 1000;
const EXTRACTED_TEXT_MAX_CHARS = 500_000;

/**
 * Kernel slice the attachment service needs: blob rows + entity-attachment bindings, document/task/
 * project/outline targets for polymorphic authorization, FTS cleanup, spaces and one tx runner.
 */
type AttachmentServiceKernel = Pick<
  InkadeDbKernel,
  | "tx"
  | "blob"
  | "object"
  | "proseTree"
  | "work"
  | "workspaceAuth"
  | "searchRag"
  | "getCachedWorkspaceSpaces"
>;

export interface AttachmentServiceDeps {
  readonly kernel: AttachmentServiceKernel;
  readonly blobStorageDir: string;
  readonly blobStore?: BlobObjectStore | undefined;
  readonly maxAttachmentBytes?: number | undefined;
  /** Draft upload lease duration granted to every new upload (defaults to 30 minutes). */
  readonly draftLeaseTtlMs?: number | undefined;
  /** Injectable clock (ISO-8601 instant); production uses the wall clock. */
  readonly now?: (() => string) | undefined;
  readonly allowDirectBlobUrl?: boolean | undefined;
  readonly sseHub?: SseHub | undefined;
  readonly auditService?: AuditService | undefined;
  readonly blobProcessors?: BlobProcessorRegistry | undefined;
  readonly logger?: ServerLogger | undefined;
}

export interface UploadAttachmentServiceInput {
  readonly id?: AttachmentId | undefined;
  readonly sha256?: string | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly extractedText?: string | undefined;
  readonly bindTarget?: BindEntityAttachmentInput | undefined;
}

export interface UploadAttachmentResult {
  readonly attachment: AttachmentRecord;
  readonly downloadUrl: string;
  readonly binding?: EntityAttachmentRecord | undefined;
  /** True when this call created the physical content-addressed file (safe to unlink on rollback). */
  readonly createdStorageFile?: boolean | undefined;
}

export interface AttachmentUploadSpec {
  readonly uploadUrl: string;
  readonly method: "POST";
  readonly maxBytes: number;
  readonly filename: string;
  readonly mimeType: string;
}

export class AttachmentService {
  private readonly attachmentsRoot: string;
  private readonly blobStore: BlobObjectStore;
  private readonly maxBytes: number;
  private readonly draftLeaseTtlMs: number;

  constructor(private readonly deps: AttachmentServiceDeps) {
    this.attachmentsRoot = resolveAttachmentsRoot(deps.blobStorageDir);
    this.blobStore = deps.blobStore ?? createLocalBlobObjectStore(this.attachmentsRoot);
    this.maxBytes = deps.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    this.draftLeaseTtlMs = deps.draftLeaseTtlMs ?? DEFAULT_ATTACHMENT_DRAFT_LEASE_MS;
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

  /** Atomic content-addressed write through the blob store: `wx` never overwrites existing bytes. */
  private writeContentAddressedBlob(storageKey: string, bytes: Uint8Array): Promise<boolean> {
    return this.blobStore.putIfAbsent(storageKey, bytes);
  }

  private async authorizeEntity(
    principal: Principal,
    entityType: OpenEntityType,
    entityId: string,
    action: ScopeAction,
  ): Promise<{ readonly spaceId: SpaceId; readonly tags: readonly string[]; readonly allSpaces: readonly Space[] }> {
    if (!BINDABLE_ATTACHMENT_ENTITY_TYPES.has(entityType) && !isCustomEntityType(entityType)) {
      throw new InkadeError("VALIDATION_ERROR", `Attachments cannot bind to entityType "${entityType}"`);
    }
    const { loaded, allSpaces } = await authorizeTargetEntity(
      this.deps.kernel,
      principal,
      { entityType, entityId },
      action,
      { unsupportedContext: "attachments" },
    );
    return { spaceId: loaded.spaceId, tags: loaded.tags, allSpaces };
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
    const cleanFilename = normalizeAttachmentFilename(input.filename);
    return {
      uploadUrl: INTERNAL_ATTACHMENT_UPLOAD_PATH,
      method: "POST",
      maxBytes: this.maxBytes,
      filename: cleanFilename,
      mimeType: input.mimeType?.trim() || "application/octet-stream",
    };
  }

  private async tryIdempotentAttachmentRetry(
    principal: Principal,
    input: UploadAttachmentServiceInput,
    computedSha: string,
    ctx?: ExecutionContext,
  ): Promise<UploadAttachmentResult | null> {
    if (!input.id) return null;
    const existing = await this.deps.kernel.blob.getAttachmentById(principal.workspaceId, input.id);
    if (!existing) return null;
    if (!isUnrestrictedAdmin(principal)) {
      const spaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
      try {
        await assertCanBindExistingAttachment(this.deps.kernel, principal, existing, spaces);
      } catch (err) {
        if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
          throw new InkadeError("CONFLICT", `Attachment "${input.id}" conflicts with existing attachment`);
        }
        throw err;
      }
    }
    if (existing.sha256 !== computedSha) {
      throw new InkadeError("CONFLICT", `Attachment "${input.id}" exists with a different checksum`);
    }
    let current = existing;
    let createdStorageFile = false;
    let cleanupStorageKey = existing.storageKey;
    const reclaimedError = (): InkadeError =>
      new InkadeError(
        "CONFLICT",
        `Attachment "${input.id}" was reclaimed as an orphan and can no longer be retried`,
        { attachmentStatus: "reclaimed", attachmentId: existing.id },
      );
    try {
      await withWorkspaceBlobLock(principal.workspaceId, async () => {
        // S3 `putIfAbsent` must never run inside `BEGIN IMMEDIATE`: verify the active row and
        // write the content-addressed blob before opening the short recheck transaction.
        const locked = await this.deps.kernel.blob.getAttachmentById(
          principal.workspaceId,
          existing.id,
        );
        if (!locked || locked.deletedAt !== null) throw reclaimedError();
        if (locked.sha256 !== computedSha) {
          throw new InkadeError(
            "CONFLICT",
            `Attachment "${input.id}" exists with a different checksum`,
          );
        }
        cleanupStorageKey = locked.storageKey;
        createdStorageFile = await this.writeContentAddressedBlob(locked.storageKey, input.bytes);
        await this.deps.kernel.tx.runInTx(async () => {
          const rechecked = await this.deps.kernel.blob.getAttachmentById(
            principal.workspaceId,
            existing.id,
          );
          if (!rechecked || rechecked.deletedAt !== null) throw reclaimedError();
          if (rechecked.sha256 !== computedSha) {
            throw new InkadeError(
              "CONFLICT",
              `Attachment "${input.id}" exists with a different checksum`,
            );
          }
          current = rechecked;
          await cancelLiveIntentPendingUnlinks(
            this.deps.kernel,
            principal.workspaceId,
            rechecked.storageKey,
          );
        });
      });
    } catch (err) {
      if (createdStorageFile) {
        await this.releaseRolledBackStorageFile(principal.workspaceId, cleanupStorageKey);
      }
      throw err;
    }
    const binding = input.bindTarget ? await this.bindToEntity(principal, current.id, input.bindTarget, ctx) : undefined;
    if (!input.extractedText?.trim()) {
      await this.scheduleAsyncImageOcrIfConfigured(principal, current, ctx);
    }
    return { attachment: this.normalizeAttachmentRecord(current), downloadUrl: buildAttachmentDownloadUrl(current.id), createdStorageFile: false, ...(binding ? { binding } : {}) };
  }

  private async releaseRolledBackStorageFile(workspaceId: WorkspaceId, storageKey: string): Promise<void> {
    await releaseBlobOnRollback(this.blobReleaseDeps(), workspaceId, storageKey).catch((err: unknown) => {
      this.deps.logger?.warn({ err, storageKey }, "Failed to record pending unlink for rolled-back attachment blob");
      if (!this.deps.logger) ignoreExpectedError(err, "cleanup_best_effort");
    });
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
    const maxBytes = options?.maxBytes ?? this.maxBytes;
    const { computedSha, bindTargetAuth } = await validateAttachmentUploadInputAndSha(
      this.deps.kernel,
      principal,
      input,
      maxBytes,
      options?.draftScope,
    );
    const retryResult = await this.tryIdempotentAttachmentRetry(principal, input, computedSha, ctx);
    if (retryResult) return retryResult;

    const attachmentId = input.id ?? createId(ID_PREFIXES.attachment);
    const safeFilename = normalizeAttachmentFilename(input.filename);
    const mimeType = input.mimeType.trim() || "application/octet-stream";
    // Content-addressed physical path: identical bytes share one file, never overwritten (D4).
    const storageKey = contentAddressedStorageKey(principal.workspaceId, computedSha);

    let attachment!: AttachmentRecord;
    let createdStorageFile = false;
    let committed!: { readonly attachment: AttachmentRecord; readonly binding: EntityAttachmentRecord | undefined; readonly auditedInTx: boolean };
    try {
      committed = await withWorkspaceBlobLock(principal.workspaceId, async () => {
        const createdFile = await this.writeContentAddressedBlob(storageKey, input.bytes);
        createdStorageFile = createdFile;
        return await this.deps.kernel.tx.runInTx(async () => {
          const createdAttachment = await this.deps.kernel.blob.createAttachment(
            principal.workspaceId,
            {
              id: attachmentId,
              filename: safeFilename,
              mimeType,
              byteSize: input.bytes.byteLength,
              sha256: computedSha,
              storageKey,
              uploadedByActorKey: resolvePrincipalActorKey(principal),
              draftLeaseExpiresAt: this.draftLeaseExpiryIso(),
            },
          );
          // Same tx: reviving/inserting this content-addressed row clears only a stale
          // pre-commit intent; a `.quarantine/*` failed-generation ledger row must survive.
          await cancelLiveIntentPendingUnlinks(this.deps.kernel, principal.workspaceId, storageKey);
          const createdBinding = bindTargetAuth
            ? await this.deps.kernel.blob.bindEntityAttachment(principal.workspaceId, {
                spaceId: bindTargetAuth.spaceId,
                attachmentId: createdAttachment.id,
                entityType: bindTargetAuth.parsedTarget.entityType,
                entityId: bindTargetAuth.parsedTarget.entityId,
                role: bindTargetAuth.parsedTarget.role,
              })
            : undefined;
          const auditedInTx = await recordUploadAuditInTx(
            this.deps.auditService,
            principal,
            createdAttachment,
            createdBinding?.spaceId ?? null,
            ctx,
          );
          return { attachment: createdAttachment, binding: createdBinding, auditedInTx };
        });
      });
    } catch (err) {
      // Only release a file this upload created; an EEXIST reuse belongs to another live row.
      if (createdStorageFile) {
        await this.releaseRolledBackStorageFile(principal.workspaceId, storageKey);
      }
      throw err;
    }
    if (committed.auditedInTx && ctx?.auditSink) {
      ctx.auditSink.recorded = true;
    }
    attachment = committed.attachment;
    const binding = committed.binding;

    if (binding && bindTargetAuth) {
      const decodedExtracted = decodeExtractedTextPayload(attachment.extractedText)?.trim();
      if (decodedExtracted) {
        await indexBoundObjects(this.deps.kernel, {
          workspaceId: principal.workspaceId,
          blobId: attachment.id,
          indexText: decodedExtracted,
        });
      }
      enqueueBindingChangedEvent(
        this.deps.sseHub,
        principal,
        bindTargetAuth.spaceId,
        {
          entityType: bindTargetAuth.parsedTarget.entityType,
          entityId: bindTargetAuth.parsedTarget.entityId,
        },
        ctx,
      );
    }

    if (input.extractedText?.trim()) {
      attachment = await this.setAttachmentExtractedText(principal, attachment.id, input.extractedText);
    } else {
      await this.scheduleAsyncImageOcrIfConfigured(principal, attachment, ctx);
    }

    return {
      attachment: this.normalizeAttachmentRecord(attachment),
      downloadUrl: buildAttachmentDownloadUrl(attachment.id),
      createdStorageFile,
      ...(binding ? { binding } : {}),
    };
  }

  private normalizeAttachmentRecord(record: AttachmentRecord): AttachmentRecord {
    if (typeof record.extractedText !== "string") return record;
    const decoded = decodeExtractedTextPayload(record.extractedText);
    return decoded === record.extractedText ? record : { ...record, extractedText: decoded };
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

  async setAttachmentExtractedText(
    principal: Principal,
    attachmentId: AttachmentId,
    rawText: string,
  ): Promise<AttachmentRecord> {
    const cleanText = rawText.trim().slice(0, EXTRACTED_TEXT_MAX_CHARS);
    await this.getAttachment(principal, attachmentId);
    const bindings = await this.deps.kernel.blob.listBindingsForAttachment(
      principal.workspaceId,
      attachmentId,
    );
    if (bindings.length > 0) {
      let authorizedAny = false;
      for (const b of bindings) {
        try {
          await this.authorizeEntity(principal, b.entityType, b.entityId, "append");
          authorizedAny = true;
          break;
        } catch (err) {
          if (!isInkadeError(err)) throw err;
        }
      }
      if (!authorizedAny) {
        throw new InkadeError("FORBIDDEN", `Caller lacks write permission for attachment "${attachmentId}"`);
      }
    } else {
      assertNonEmptyWritePrincipal(principal, "update attachments");
    }
    const updated = await this.deps.kernel.tx.runInTx(() =>
      this.deps.kernel.blob.updateAttachmentExtraction(
        principal.workspaceId,
        attachmentId,
        cleanText.length > 0 ? cleanText : null,
        cleanText.length > 0 ? "ready" : "none",
      ),
    );
    if (!updated) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }
    if (cleanText.length > 0) {
      await indexBoundObjects(this.deps.kernel, {
        workspaceId: principal.workspaceId,
        blobId: updated.id,
        indexText: cleanText,
      });
    } else {
      await this.deps.kernel.searchRag.deleteFtsByEntityKeyPrefix(`att:${updated.id}:`);
    }
    return this.normalizeAttachmentRecord(updated);
  }

  async getAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<AttachmentRecord> {
    const attachment = await this.deps.kernel.blob.getAttachmentById(
      principal.workspaceId,
      attachmentId,
    );
    if (!attachment) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }
    if (isUnrestrictedAdmin(principal)) {
      return this.normalizeAttachmentRecord(attachment);
    }
    const [allSpaces, bindings] = await Promise.all([
      getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId),
      this.deps.kernel.blob.listBindingsForAttachment(
        principal.workspaceId,
        attachmentId,
      ),
    ]);
    for (const binding of bindings) {
      if (await canReadEntityAttachmentBinding(this.deps.kernel, principal, binding, allSpaces)) {
        return this.normalizeAttachmentRecord(attachment);
      }
    }
    if (await canReadCoverBlobHost(this.deps.kernel, principal, attachmentId, allSpaces)) {
      return this.normalizeAttachmentRecord(attachment);
    }
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
  }

  async bindToEntity(
    principal: Principal,
    attachmentId: AttachmentId,
    rawInput: BindEntityAttachmentInput,
    ctx?: ExecutionContext,
  ): Promise<EntityAttachmentRecord> {
    assertNonEmptyWritePrincipal(principal, "bind attachment");
    const parsed = bindEntityAttachmentInputSchema.parse(rawInput);

    const { spaceId, tags, allSpaces } = await this.authorizeEntity(
      principal,
      parsed.entityType,
      parsed.entityId,
      "write",
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
      allSpaces,
    );

    const existing = await this.deps.kernel.blob.getAttachmentById(
      principal.workspaceId,
      attachmentId,
      { includeDeleted: true },
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
        attachmentStatus: "missing",
      });
    }
    if (existing.deletedAt !== null) {
      throw new InkadeError(
        "CONFLICT",
        `Attachment "${attachmentId}" was reclaimed as an orphan and can no longer be bound`,
        { attachmentStatus: "reclaimed", attachmentId },
      );
    }

    // Prevent non-admin callers from stealing orphan, previously hidden, or unseen attachments.
    await assertCanBindExistingAttachment(this.deps.kernel, principal, existing, allSpaces);

    const target: EntityRef = {
      entityType: parsed.entityType,
      entityId: parsed.entityId,
    };
    const binding = await this.deps.kernel.tx.runInTx(() =>
      this.deps.kernel.blob.bindEntityAttachment(principal.workspaceId, {
        spaceId,
        attachmentId,
        entityType: target.entityType,
        entityId: target.entityId,
        role: parsed.role,
      }),
    );

    const decodedExtracted = decodeExtractedTextPayload(existing.extractedText)?.trim();
    if (decodedExtracted) {
      await indexBoundObjects(this.deps.kernel, {
        workspaceId: principal.workspaceId,
        blobId: existing.id,
        indexText: decodedExtracted,
      });
    }

    enqueueBindingChangedEvent(this.deps.sseHub, principal, spaceId, target, ctx);
    return binding;
  }

  async unbindFromEntity(
    principal: Principal,
    attachmentId: AttachmentId,
    rawInput: UnbindEntityAttachmentInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly unbound: true }> {
    assertNonEmptyWritePrincipal(principal, "unbind attachment");
    const parsed = unbindEntityAttachmentInputSchema.parse(rawInput);
    const { spaceId, tags, allSpaces } = await this.authorizeEntity(
      principal,
      parsed.entityType,
      parsed.entityId,
      "write",
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
      allSpaces,
    );
    await this.deps.kernel.tx.runInTx(async () => {
      await this.deps.kernel.blob.unbindEntityAttachment(
        principal.workspaceId,
        attachmentId,
        { entityType: parsed.entityType, entityId: parsed.entityId },
        parsed.role,
      );
      await purgeDocumentAttachmentFts(
        this.deps.kernel,
        principal.workspaceId,
        attachmentId,
        parsed.entityType,
        parsed.entityId,
      );
    });
    if (!ctx?.suppressSse) {
      const target: EntityRef = {
        entityType: parsed.entityType,
        entityId: parsed.entityId,
      };
      const publish = (): void => {
        this.deps.sseHub?.publish({
          type: "entity.changed",
          workspaceId: principal.workspaceId,
          spaceId,
          entityType: parsed.entityType,
          entityId: parsed.entityId,
          actorType: principal.actorType,
          payload: createEntityChangedPayload({
            entity: parsed.entityType,
            action: "updated",
            entityId: parsed.entityId,
            target,
          }),
        });
      };
      const postCommit = ctx?.postCommit;
      if (postCommit !== undefined) {
        postCommit.enqueueSse(publish);
      } else {
        publish();
      }
    }
    return { unbound: true };
  }

  async listEntityAttachments(
    principal: Principal,
    filter?: {
      readonly entityType?: OpenEntityType | undefined;
      readonly entityId?: string | undefined;
      readonly attachmentId?: AttachmentId | undefined;
    },
  ): Promise<readonly EntityAttachmentRecord[]> {
    if (filter?.entityType && filter?.entityId) {
      const { allSpaces, spaceId, tags } = await this.authorizeEntity(
        principal,
        filter.entityType,
        filter.entityId,
        "read",
      );
      assertScope(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
        allSpaces,
      );
      return this.deps.kernel.blob.listBindingsForEntity(
        principal.workspaceId,
        { entityType: filter.entityType, entityId: filter.entityId },
      );
    }
    if (filter?.attachmentId) {
      await this.getAttachment(principal, filter.attachmentId);
      const [allSpaces, bindings] = await Promise.all([
        getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId),
        this.deps.kernel.blob.listBindingsForAttachment(
          principal.workspaceId,
          filter.attachmentId,
        ),
      ]);
      const visible: EntityAttachmentRecord[] = [];
      for (const b of bindings) {
        if (
          isUnrestrictedAdmin(principal) ||
          (await canReadEntityAttachmentBinding(this.deps.kernel, principal, b, allSpaces))
        ) {
          visible.push(b);
        }
      }
      return visible;
    }
    return [];
  }

  /**
   * Single authoritative orphan query for preview, byte estimation, and cleanup. It is admin-only:
   * unbound attachments have no space/tag metadata of their own, so a scope-restricted admin must
   * fail closed instead of guessing a visible range.
   */
  private async findAuthorizedOrphanCandidates(
    principal: Principal,
    nowIso: string,
    attachmentIds?: readonly AttachmentId[],
  ): Promise<readonly AttachmentRecord[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    return this.deps.kernel.blob.findOrphanCandidates(
      principal.workspaceId,
      nowIso,
      attachmentIds === undefined ? undefined : { attachmentIds },
    );
  }

  async listAttachments(
    principal: Principal,
    options?: {
      readonly entityType?: OpenEntityType | undefined;
      readonly entityId?: string | undefined;
      /** Orphan preview: the same classification query the cleanup sweep uses, evaluated at the service clock. */
      readonly orphanOnly?: boolean | undefined;
    },
  ): Promise<readonly AttachmentRecord[]> {
    const hasEntityFilter = options?.entityType !== undefined || options?.entityId !== undefined;
    if ((options?.entityType !== undefined) !== (options?.entityId !== undefined)) {
      throw new InkadeError("VALIDATION_ERROR", "entityType and entityId must be provided together");
    }
    if (options?.orphanOnly === true && hasEntityFilter) {
      throw new InkadeError("VALIDATION_ERROR", "orphanOnly cannot be combined with entity filters");
    }
    if (options?.entityType && options?.entityId) {
      const { allSpaces, spaceId, tags } = await this.authorizeEntity(
        principal,
        options.entityType,
        options.entityId,
        "read",
      );
      assertScope(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.AttachmentMeta, spaceId, tags },
        allSpaces,
      );
      const records = await this.deps.kernel.blob.listAttachmentsByEntity(
        principal.workspaceId,
        { entityType: options.entityType, entityId: options.entityId },
      );
      return records.map((record) => this.normalizeAttachmentRecord(record));
    }

    const items = options?.orphanOnly
      ? await this.findAuthorizedOrphanCandidates(principal, this.nowIso())
      : await this.deps.kernel.blob.listAttachments(principal.workspaceId);
    if (isUnrestrictedAdmin(principal)) {
      return items.map((record) => this.normalizeAttachmentRecord(record));
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.kernel,
      principal.workspaceId,
    );
    const visible: AttachmentRecord[] = [];
    for (const att of items) {
      const bindings = await this.deps.kernel.blob.listBindingsForAttachment(
        principal.workspaceId,
        att.id,
      );
      let readable = false;
      for (const b of bindings) {
        if (await canReadEntityAttachmentBinding(this.deps.kernel, principal, b, allSpaces)) {
          readable = true;
          break;
        }
      }
      if (!readable) {
        readable = await canReadCoverBlobHost(this.deps.kernel, principal, att.id, allSpaces);
      }
      if (readable) {
        visible.push(this.normalizeAttachmentRecord(att));
      }
    }
    return visible;
  }

  async resolveDownloadBlob(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<ResolvedBlobHandle> {
    let attachment: AttachmentRecord;
    try {
      attachment = await this.getAttachment(principal, attachmentId);
    } catch (err) {
      if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
        const uploading = await isAttachmentReferencedByRecentReadableDocument(
          this.deps.kernel,
          principal,
          attachmentId,
        );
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
    const storageKey = normalizeAndValidateStorageKey(
      attachment.storageKey,
      principal.workspaceId,
    );
    const head = await this.blobStore.head(storageKey);
    if (!head) {
      throw new InkadeError(
        "NOT_FOUND",
        `Attachment blob "${attachmentId}" is missing on disk`,
      );
    }
    return {
      attachment,
      storageKey,
      store: this.blobStore,
      head,
    };
  }

  async downloadAttachment(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly bytes: Uint8Array }> {
    const { attachment, storageKey } = await this.resolveDownloadBlob(principal, attachmentId);
    const maxReadBytes = Math.max(this.maxBytes, MAX_PDF_BYTES);
    const bytes = await this.blobStore.getBytes(storageKey, maxReadBytes);
    if (!bytes) {
      throw new InkadeError("NOT_FOUND", `Attachment blob "${attachmentId}" is missing on disk`);
    }
    const actualHash = await sha256Hex(bytes);
    if (actualHash !== attachment.sha256) {
      throw new InkadeError("INTERNAL_ERROR", `Attachment "${attachmentId}" failed SHA-256 check`);
    }
    return { attachment, bytes };
  }

  async resolvePublicBlobById(
    workspaceId: Principal["workspaceId"],
    attachmentId: AttachmentId,
  ): Promise<ResolvedBlobHandle> {
    const attachment = await this.deps.kernel.blob.getAttachmentById(
      workspaceId,
      attachmentId,
    );
    if (!attachment) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }
    const storageKey = normalizeAndValidateStorageKey(attachment.storageKey, workspaceId);
    const head = await this.blobStore.head(storageKey);
    if (!head) {
      throw new InkadeError(
        "NOT_FOUND",
        `Attachment blob "${attachmentId}" is missing on disk`,
      );
    }
    return {
      attachment,
      storageKey,
      store: this.blobStore,
      head,
    };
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
    assertNonEmptyWritePrincipal(principal, "delete attachment");
    // Authorization: only a principal that can read the blob through a live binding may delete it.
    await this.getAttachment(principal, attachmentId);
    const deleted = await this.deps.kernel.tx.runInTx(() =>
      this.deps.kernel.blob.deleteAttachment(principal.workspaceId, attachmentId),
    );
    if (deleted.releasableStorageKey !== null) {
      const storageKey = deleted.releasableStorageKey;
      const release = (): Promise<void> =>
        releaseBlobIfUnreferenced(this.blobReleaseDeps(), principal.workspaceId, storageKey);
      const postCommit = ctx?.postCommit;
      if (postCommit !== undefined) {
        postCommit.enqueueCleanup("attachment.delete_quarantine", release);
      } else {
        await release();
      }
    }
    return { releasableStorageKey: deleted.releasableStorageKey };
  }

  private buildOrphanGcContext(): AttachmentOrphanGcContext {
    return {
      kernel: { tx: this.deps.kernel.tx, blob: this.deps.kernel.blob, searchRag: this.deps.kernel.searchRag },
      nowIso: () => this.nowIso(),
      draftLeaseExpiryIso: () => this.draftLeaseExpiryIso(),
      isUnrestrictedAdmin,
      resolvePrincipalActorKey,
      assertNonEmptyWritePrincipal,
      findAuthorizedOrphanCandidates: (principal, nowIso, attachmentIds) =>
        this.findAuthorizedOrphanCandidates(principal, nowIso, attachmentIds),
      deleteBlobsByStorageKeys: (keys) => this.deleteBlobsByStorageKeys(keys),
      retryPendingUnlinks: (workspaceId, nowIsoValue) =>
        retryPendingBlobUnlinksWithIntent(this.blobReleaseDeps(), workspaceId, nowIsoValue),
    };
  }

  async renewDraftLease(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<AttachmentRecord> {
    return renewAttachmentDraftLease(this.buildOrphanGcContext(), principal, attachmentId);
  }

  async cleanupOrphans(
    principal: Principal,
    attachmentIds?: readonly AttachmentId[],
    ctx?: ExecutionContext,
  ): Promise<OrphanCleanupOutcome> {
    return executeTransactionalOrphanCleanup(
      this.buildOrphanGcContext(),
      principal,
      attachmentIds,
      ctx,
    );
  }
}
