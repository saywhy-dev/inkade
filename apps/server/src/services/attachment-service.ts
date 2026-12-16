import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import {
  bindEntityAttachmentInputSchema,
  createId,
  ID_PREFIXES,
  InkadeError,
  isClientDeterministicId,
  isCustomEntityType,
  isInkadeError,
  unbindEntityAttachmentInputSchema,
  type AttachmentId,
  type AttachmentRecord,
  type BindEntityAttachmentInput,
  type DocumentId,
  type EntityAttachmentRecord,
  type EntityRef,
  type OpenEntityType,
  type Space,
  type SpaceId,
  type UnbindEntityAttachmentInput,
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
import type { Principal } from "../types.ts";
import {
  cancelLiveIntentPendingUnlinks,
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
  quarantineAndUnlinkBlob,
  resolveAttachmentsRoot,
  resolveBlobPath,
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
  hasScopeAccess,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
  type ScopeAction,
} from "./scope-guard.ts";

const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
/**
 * Default draft lease for an uploaded-but-not-yet-bound attachment. While the lease is live the
 * orphan sweep can never reclaim the bytes, which closes the "upload 201 -> another tab runs
 * cleanup -> commit binds a deleted attachment" window (P0-06).
 */
const DEFAULT_ATTACHMENT_DRAFT_LEASE_MS = 30 * 60 * 1000;
const EXTRACTED_TEXT_MAX_CHARS = 500_000;
const BINDABLE_ATTACHMENT_ENTITY_TYPES: ReadonlySet<OpenEntityType> = new Set([
  "document",
  "task",
  "project",
  "outline_node",
]);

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
  readonly maxAttachmentBytes?: number | undefined;
  /** Draft upload lease duration granted to every new upload (defaults to 30 minutes). */
  readonly draftLeaseTtlMs?: number | undefined;
  /** Injectable clock (ISO-8601 instant); production uses the wall clock. */
  readonly now?: (() => string) | undefined;
  readonly allowDirectBlobUrl?: boolean | undefined;
  readonly sseHub?: SseHub | undefined;
  readonly auditService?: AuditService | undefined;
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
  private readonly maxBytes: number;
  private readonly draftLeaseTtlMs: number;

  constructor(private readonly deps: AttachmentServiceDeps) {
    this.attachmentsRoot = resolveAttachmentsRoot(deps.blobStorageDir);
    this.maxBytes = deps.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
    this.draftLeaseTtlMs = deps.draftLeaseTtlMs ?? DEFAULT_ATTACHMENT_DRAFT_LEASE_MS;
  }

  private nowIso(): string {
    return this.deps.now ? this.deps.now() : new Date().toISOString();
  }

  private draftLeaseExpiryIso(): string {
    return new Date(Date.parse(this.nowIso()) + this.draftLeaseTtlMs).toISOString();
  }

  private resolveSafeBlobPath(storageKey: string): string {
    try {
      return resolveBlobPath(this.attachmentsRoot, storageKey);
    } catch {
      throw new InkadeError("VALIDATION_ERROR", "Invalid attachment storage key");
    }
  }

  /** Atomic content-addressed write: `wx` never overwrites a file another upload already made. */
  private async writeContentAddressedBlob(storageKey: string, bytes: Uint8Array): Promise<boolean> {
    const blobPath = this.resolveSafeBlobPath(storageKey);
    try {
      await mkdir(dirname(blobPath), { recursive: true });
      await writeFile(blobPath, bytes, { flag: "wx" });
      return true;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") return false;
      throw err;
    }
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

  private async assertUploadAuthorized(principal: Principal, bindTarget?: BindEntityAttachmentInput): Promise<void> {
    assertNonEmptyWritePrincipal(principal, "upload attachment");
    if (bindTarget) {
      const parsed = bindEntityAttachmentInputSchema.parse(bindTarget);
      const { spaceId, allSpaces } = await this.authorizeEntity(principal, parsed.entityType, parsed.entityId, "write");
      assertScope(principal.scope, "write", { entityType: "attachment_meta", spaceId }, allSpaces);
      return;
    }
    if (isUnrestrictedAdmin(principal)) return;
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const hasAnyWriteSpace = allSpaces.some((space) =>
      hasScopeAccess(principal.scope, "write", { entityType: "attachment_meta", spaceId: space.id }, allSpaces),
    );
    if (!hasAnyWriteSpace) {
      throw new InkadeError("FORBIDDEN", "Caller lacks write permission for attachment uploads");
    }
  }

  async createUploadSpec(
    principal: Principal,
    input: {
      readonly filename: string;
      readonly mimeType?: string | undefined;
      readonly byteSize?: number | undefined;
    },
  ): Promise<AttachmentUploadSpec> {
    await this.assertUploadAuthorized(principal);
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
        if (isInkadeError(err) && err.code === "NOT_FOUND") {
          throw new InkadeError("CONFLICT", `Attachment "${input.id}" conflicts with existing attachment`);
        }
        throw err;
      }
    }
    if (existing.sha256 !== computedSha) {
      throw new InkadeError("CONFLICT", `Attachment "${input.id}" exists with a different checksum`);
    }
    await withWorkspaceBlobLock(principal.workspaceId, async () => {
      await this.writeContentAddressedBlob(existing.storageKey, input.bytes);
    });
    const binding = input.bindTarget ? await this.bindToEntity(principal, existing.id, input.bindTarget, ctx) : undefined;
    return { attachment: existing, downloadUrl: buildAttachmentDownloadUrl(existing.id), createdStorageFile: false, ...(binding ? { binding } : {}) };
  }

  private async validateUploadInputAndSha(
    principal: Principal,
    input: UploadAttachmentServiceInput,
  ): Promise<string> {
    await this.assertUploadAuthorized(principal, input.bindTarget);
    if (input.bytes.byteLength === 0) {
      throw new InkadeError("VALIDATION_ERROR", "Attachment payload cannot be empty");
    }
    if (input.bytes.byteLength > this.maxBytes) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Attachment size ${input.bytes.byteLength} exceeds max limit of ${this.maxBytes} bytes`,
      );
    }
    if (input.id !== undefined && !isClientDeterministicId(ID_PREFIXES.attachment, input.id)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        'Client-supplied attachment id must match deterministic "att_<16+ chars>" format',
      );
    }
    const computedSha = await sha256Hex(input.bytes);
    if (input.sha256 && input.sha256.toLowerCase() !== computedSha) {
      throw new InkadeError("VALIDATION_ERROR", "Attachment sha256 checksum mismatch");
    }
    return computedSha;
  }

  async uploadAttachment(
    principal: Principal,
    input: UploadAttachmentServiceInput,
    ctx?: ExecutionContext,
  ): Promise<UploadAttachmentResult> {
    const computedSha = await this.validateUploadInputAndSha(principal, input);
    const retryResult = await this.tryIdempotentAttachmentRetry(principal, input, computedSha, ctx);
    if (retryResult) return retryResult;

    const attachmentId = input.id ?? createId(ID_PREFIXES.attachment);
    const safeFilename = normalizeAttachmentFilename(input.filename);
    const mimeType = input.mimeType.trim() || "application/octet-stream";
    // Content-addressed physical path: identical bytes share one file, never overwritten (D4).
    const storageKey = contentAddressedStorageKey(principal.workspaceId, computedSha);
    const blobPath = this.resolveSafeBlobPath(storageKey);

    let attachment!: AttachmentRecord;
    let createdStorageFile = false;
    await withWorkspaceBlobLock(principal.workspaceId, async () => {
      const createdFile = await this.writeContentAddressedBlob(storageKey, input.bytes);
      createdStorageFile = createdFile;
      try {
        attachment = await this.deps.kernel.tx.runInTx(() =>
          this.deps.kernel.blob.createAttachment(principal.workspaceId, {
            id: attachmentId,
            filename: safeFilename,
            mimeType,
            byteSize: input.bytes.byteLength,
            sha256: computedSha,
            storageKey,
            uploadedByActorKey: resolvePrincipalActorKey(principal),
            draftLeaseExpiresAt: this.draftLeaseExpiryIso(),
          }),
        );
      } catch (err) {
        // Only remove a file this upload created; an EEXIST reuse belongs to another live row.
        if (createdFile) await rm(blobPath, { force: true }).catch(() => undefined);
        throw err;
      }
    });

    const binding = input.bindTarget
      ? await this.bindToEntity(principal, attachment.id, input.bindTarget, ctx)
      : undefined;

    if (input.extractedText?.trim()) {
      attachment = await this.setAttachmentExtractedText(principal, attachment.id, input.extractedText);
    }

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "attachment.upload",
        fallbackResource: `attachment:${attachment.id}`,
        action: "attachment.upload",
        resource: `attachment:${attachment.id}`,
        spaceId: binding?.spaceId ?? null,
        summary: `Upload attachment ${attachment.filename}`,
        reversible: true,
      },
      ctx,
    );

    return {
      attachment,
      downloadUrl: buildAttachmentDownloadUrl(attachment.id),
      createdStorageFile,
      ...(binding ? { binding } : {}),
    };
  }

  private async indexAttachmentExtractedText(
    workspaceId: Principal["workspaceId"],
    attachment: AttachmentRecord,
    extractedText: string,
  ): Promise<void> {
    const cleanText = extractedText.trim();
    if (!cleanText) return;
    const bindings = await this.deps.kernel.blob.listBindingsForAttachment(
      workspaceId,
      attachment.id,
    );
    for (const binding of bindings) {
      if (binding.entityType !== "document") continue;
      const doc = await this.deps.kernel.proseTree.getDocumentById(
        workspaceId,
        binding.entityId as DocumentId,
      );
      if (!doc || doc.trashedAt !== null || doc.visibility === "system_hidden") continue;
      await this.deps.kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `att:${attachment.id}:${doc.id}`,
        workspaceId,
        entityType: "document",
        entitySubtype: doc.kind,
        entityId: doc.id,
        scopeRootId: doc.id,
        spaceId: doc.spaceId,
        trustTier: doc.trustTier,
        trashedAt: doc.trashedAt,
        updatedAt: doc.updatedAt,
        title: `${doc.title} (${attachment.filename})`,
        body: cleanText,
      });
    }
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
      await this.indexAttachmentExtractedText(principal.workspaceId, updated, cleanText);
    }
    return updated;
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
      return attachment;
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
        return attachment;
      }
    }
    if (await canReadCoverBlobHost(this.deps.kernel, principal, attachmentId, allSpaces)) {
      return attachment;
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
      { entityType: "attachment_meta", spaceId, tags },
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

    if (existing.extractedText?.trim()) {
      await this.indexAttachmentExtractedText(
        principal.workspaceId,
        existing,
        existing.extractedText,
      );
    }

    if (!ctx?.suppressSse) {
      const publish = (): void => {
        this.deps.sseHub?.publish({
          type: "entity.changed",
          workspaceId: principal.workspaceId,
          spaceId,
          entityType: target.entityType,
          entityId: target.entityId,
          actorType: principal.actorType,
          payload: {
            entity: target.entityType,
            action: "updated",
            entityId: target.entityId,
            target,
          },
        });
      };
      const postCommit = ctx?.postCommit;
      if (postCommit !== undefined) {
        postCommit.enqueueSse(publish);
      } else {
        publish();
      }
    }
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
      { entityType: "attachment_meta", spaceId, tags },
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
          payload: {
            entity: parsed.entityType,
            action: "updated",
            entityId: parsed.entityId,
            target,
          },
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
        { entityType: "attachment_meta", spaceId, tags },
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
        { entityType: "attachment_meta", spaceId, tags },
        allSpaces,
      );
      return this.deps.kernel.blob.listAttachmentsByEntity(
        principal.workspaceId,
        { entityType: options.entityType, entityId: options.entityId },
      );
    }

    const items = options?.orphanOnly
      ? await this.findAuthorizedOrphanCandidates(principal, this.nowIso())
      : await this.deps.kernel.blob.listAttachments(principal.workspaceId);
    if (isUnrestrictedAdmin(principal)) {
      return items;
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
        visible.push(att);
      }
    }
    return visible;
  }

  async resolveDownloadBlob(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly blobPath: string }> {
    let attachment: AttachmentRecord;
    try {
      attachment = await this.getAttachment(principal, attachmentId);
    } catch (err) {
      if (isInkadeError(err) && err.code === "NOT_FOUND") {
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
    const blobPath = this.resolveSafeBlobPath(attachment.storageKey);
    try {
      await access(blobPath);
    } catch {
      throw new InkadeError(
        "NOT_FOUND",
        `Attachment blob "${attachmentId}" is missing on disk`,
      );
    }
    return { attachment, blobPath };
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

  async resolvePublicBlobById(
    workspaceId: Principal["workspaceId"],
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly blobPath: string }> {
    const attachment = await this.deps.kernel.blob.getAttachmentById(
      workspaceId,
      attachmentId,
    );
    if (!attachment) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }
    const blobPath = this.resolveSafeBlobPath(attachment.storageKey);
    try {
      await access(blobPath);
    } catch {
      throw new InkadeError(
        "NOT_FOUND",
        `Attachment blob "${attachmentId}" is missing on disk`,
      );
    }
    return { attachment, blobPath };
  }

  /**
   * Lock-safe rollback cleanup. A content-addressed storage key can be shared with a live document
   * uploaded by a different operation; a failed import must never unlink that physical file. Only
   * the caller's own still-draft rows are tombstoned, and the file is quarantined only when no live
   * `blobs` row remains for the key.
   */
  async deleteBlobsByStorageKeys(
    storageKeys: readonly string[],
    options?: { readonly actorKey?: string | null; readonly forceUnlink?: boolean | undefined },
  ): Promise<void> {
    const uniqueKeys = [...new Set(storageKeys.filter((k) => k.trim().length > 0))];
    for (const key of uniqueKeys) {
      const workspaceId = key.split("/", 1)[0];
      if (!workspaceId) continue;
      await withWorkspaceBlobLock(workspaceId, async () => {
        if (options?.forceUnlink) {
          // Caller is rolling back a transaction that created these files, so its `blobs` rows
          // will disappear with the rollback; release the physical file unconditionally.
          const outcome = await quarantineAndUnlinkBlob(this.attachmentsRoot, key);
          if (!outcome.unlinked) {
            await this.deps.kernel.blob.recordPendingBlobUnlink(
              workspaceId as never,
              key,
              outcome.quarantinePath,
              this.nowIso(),
              outcome.errorCode,
            );
          } else {
            await this.deps.kernel.blob.deletePendingBlobUnlink(workspaceId as never, key);
          }
          return;
        }
        const allRows = await this.deps.kernel.blob.listAttachments(workspaceId as never);
        const matching = allRows.filter((row) => row.storageKey === key && row.deletedAt === null);
        if (options?.actorKey) {
          for (const draft of matching) {
            if (draft.draftLeaseExpiresAt === null || draft.uploadedByActorKey !== options.actorKey) continue;
            await this.deps.kernel.tx.runInTx(() =>
              this.deps.kernel.blob.deleteAttachment(workspaceId as never, draft.id),
            );
          }
        }
        const stillLive = (await this.deps.kernel.blob.listAttachments(workspaceId as never))
          .some((row) => row.storageKey === key && row.deletedAt === null);
        if (stillLive) {
          await cancelLiveIntentPendingUnlinks(this.deps.kernel, workspaceId, key);
          return;
        }
        const outcome = await quarantineAndUnlinkBlob(this.attachmentsRoot, key);
        if (!outcome.unlinked) {
          await this.deps.kernel.blob.recordPendingBlobUnlink(
            workspaceId as never,
            key,
            outcome.quarantinePath,
            this.nowIso(),
            outcome.errorCode,
          );
        } else {
          await this.deps.kernel.blob.deletePendingBlobUnlink(workspaceId as never, key);
        }
      });
    }
  }

  /** Drains durable pre-commit unlink intents left behind by a crash, under the workspace lock. */
  async drainPendingBlobUnlinksOnStartup(): Promise<void> {
    await drainPendingBlobUnlinksOp(this.deps.kernel, this.attachmentsRoot, this.nowIso());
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
        withWorkspaceBlobLock(principal.workspaceId, async () => {
          const outcome = await quarantineAndUnlinkBlob(this.attachmentsRoot, storageKey);
          if (!outcome.unlinked) {
            await this.deps.kernel.blob.recordPendingBlobUnlink(
              principal.workspaceId,
              storageKey,
              outcome.quarantinePath,
              this.nowIso(),
              outcome.errorCode,
            );
          } else {
            await this.deps.kernel.blob.deletePendingBlobUnlink(
              principal.workspaceId,
              storageKey,
            );
          }
        });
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
        withWorkspaceBlobLock(workspaceId, () =>
          retryPendingBlobUnlinksWithIntent(this.deps.kernel, this.attachmentsRoot, workspaceId, nowIsoValue),
        ),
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
