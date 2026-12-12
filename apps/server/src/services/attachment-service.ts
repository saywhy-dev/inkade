import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, dirname, resolve, sep } from "node:path";
import {
  asEntityCommentId,
  bindEntityAttachmentInputSchema,
  createId,
  ID_PREFIXES,
  InkadeError,
  isClientDeterministicId,
  isInkadeError,
  unbindEntityAttachmentInputSchema,
  type AttachmentId,
  type AttachmentRecord,
  type BindEntityAttachmentInput,
  type DocumentId,
  type EntityAttachmentRecord,
  type EntityRef,
  type EntityType,
  type Space,
  type SpaceId,
  type UnbindEntityAttachmentInput,
  type WorkspaceId,
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  EntityAttachmentRepo,
  EntityCommentRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  SearchFtsRepo,
  SpaceRepo,
  TaskRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { sha256Hex } from "../auth/tokens.ts";
import {
  buildAttachmentDownloadUrl,
  INTERNAL_ATTACHMENT_UPLOAD_PATH,
  normalizeAttachmentFilename,
} from "../lib/internal-asset-urls.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  authorizePolymorphicEntity,
  type EntityAuthRepos,
} from "./entity-target-auth.ts";
import {
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  buildEntityScopePushdown,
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
export const DEFAULT_ATTACHMENT_DRAFT_LEASE_MS = 30 * 60 * 1000;
const EXTRACTED_TEXT_MAX_CHARS = 500_000;
const UPLOADING_HALF_STATE_WINDOW_MS = 15 * 60 * 1000;
const BINDABLE_ATTACHMENT_ENTITY_TYPES: ReadonlySet<EntityType> = new Set([
  "document",
  "task",
  "project",
  "outline_node",
]);

export interface AttachmentBindingAuthDeps extends EntityAuthRepos {
  readonly entityAttachmentRepo: EntityAttachmentRepo;
  readonly entityCommentRepo?: EntityCommentRepo | undefined;
}

/** Checks whether a principal can read the target referenced by an attachment binding row. */
async function canReadEntityAttachmentBinding(
  deps: EntityAuthRepos & { readonly entityCommentRepo?: EntityCommentRepo | undefined },
  principal: Principal,
  binding: EntityAttachmentRecord,
  allSpaces: readonly Space[],
  options?: { readonly allowDeletedBinding?: boolean | undefined },
): Promise<boolean> {
  if (binding.deletedAt !== null && options?.allowDeletedBinding !== true) return false;
  try {
    let targetType = binding.entityType;
    let targetId = binding.entityId;
    let commentSpaceId: SpaceId | null = null;
    if (binding.entityType === "entity_comment") {
      if (!deps.entityCommentRepo) return false;
      const comment = await deps.entityCommentRepo.getCommentById(
        principal.workspaceId,
        asEntityCommentId(binding.entityId),
      );
      if (!comment || comment.deletedAt !== null) return false;
      targetType = comment.targetType;
      targetId = comment.targetId;
      commentSpaceId = comment.spaceId;
    }
    const target = await authorizePolymorphicEntity(deps, principal, targetType, targetId, "read", "attachments");
    if (
      commentSpaceId !== null &&
      !hasScopeAccess(principal.scope, "read", { entityType: "entity_comment", spaceId: commentSpaceId, tags: target.tags }, allSpaces)
    ) {
      return false;
    }
    return hasScopeAccess(
      principal.scope,
      "read",
      { entityType: "attachment_meta", spaceId: target.spaceId, tags: target.tags },
      allSpaces,
    );
  } catch {
    // intentional-fallback: treat inaccessible or deleted bound target as unreadable
    return false;
  }
}

/** Fail-closed guard preventing callers without read access from binding an existing/orphan attachment. */
export async function assertCanBindExistingAttachment(
  deps: AttachmentBindingAuthDeps,
  principal: Principal,
  attachment: Pick<AttachmentRecord, "id" | "uploadedByActorKey">,
  allSpaces: readonly Space[],
): Promise<void> {
  if (isUnrestrictedAdmin(principal)) return;
  const priorBindings = await deps.entityAttachmentRepo.listBindingsForAttachment(
    principal.workspaceId,
    attachment.id,
    { includeDeleted: true },
  );
  const activeBindings = priorBindings.filter((b) => b.deletedAt === null);
  if (activeBindings.length > 0) {
    for (const binding of activeBindings) {
      if (!(await canReadEntityAttachmentBinding(deps, principal, binding, allSpaces))) {
        throw new InkadeError("NOT_FOUND", `Attachment "${attachment.id}" not found`);
      }
    }
    return;
  }
  if (priorBindings.length > 0) {
    for (const binding of priorBindings) {
      if (await canReadEntityAttachmentBinding(deps, principal, binding, allSpaces, { allowDeletedBinding: true })) {
        return;
      }
    }
    throw new InkadeError("NOT_FOUND", `Attachment "${attachment.id}" not found`);
  }
  if (attachment.uploadedByActorKey && attachment.uploadedByActorKey === resolvePrincipalActorKey(principal)) {
    return;
  }
  throw new InkadeError("NOT_FOUND", `Attachment "${attachment.id}" not found`);
}

/** Removes derived attachment FTS entries once no active binding connects attachment to document. */
export async function purgeDocumentAttachmentFts(
  deps: {
    readonly entityAttachmentRepo: EntityAttachmentRepo;
    readonly searchFtsRepo?: SearchFtsRepo | undefined;
  },
  workspaceId: WorkspaceId,
  attachmentId: AttachmentId,
  entityType: EntityType,
  entityId: string,
): Promise<void> {
  if (entityType !== "document" || !deps.searchFtsRepo) return;
  const remaining = await deps.entityAttachmentRepo.listBindingsForAttachment(
    workspaceId,
    attachmentId,
  );
  const stillBoundToDoc = remaining.some(
    (b) => b.entityType === "document" && b.entityId === entityId && b.deletedAt === null,
  );
  if (!stillBoundToDoc) {
    await deps.searchFtsRepo.deleteFtsByEntityKeyPrefix(`att:${attachmentId}:${entityId}`);
  }
}
const UPLOADING_HALF_STATE_MAX_DOCS = 16;

function isTokenBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  const code = ch.charCodeAt(0);
  const isDigit = code >= 48 && code <= 57;
  const isUpper = code >= 65 && code <= 90;
  const isLower = code >= 97 && code <= 122;
  return !isDigit && !isUpper && !isLower && ch !== "_" && ch !== "-";
}

function containsAttachmentIdToken(text: string, attachmentId: string): boolean {
  let idx = text.indexOf(attachmentId);
  while (idx !== -1) {
    const before = idx > 0 ? text[idx - 1] : undefined;
    const after = text[idx + attachmentId.length];
    if (isTokenBoundaryChar(before) && isTokenBoundaryChar(after)) return true;
    idx = text.indexOf(attachmentId, idx + attachmentId.length);
  }
  return false;
}

export interface AttachmentServiceDeps {
  readonly tx: TransactionRunner;
  readonly attachmentRepo: AttachmentRepo;
  readonly entityAttachmentRepo: EntityAttachmentRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly taskRepo: TaskRepo;
  readonly projectRepo: ProjectRepo;
  readonly outlineRepo: OutlineRepo;
  readonly entityTagRepo: EntityTagRepo;
  readonly searchFtsRepo?: SearchFtsRepo | undefined;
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
    const resolvedBlobDir = resolve(deps.blobStorageDir);
    this.attachmentsRoot =
      basename(resolvedBlobDir) === "attachments"
        ? resolvedBlobDir
        : resolve(resolvedBlobDir, "attachments");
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
    const target = resolve(this.attachmentsRoot, storageKey);
    const rootWithSep = this.attachmentsRoot.endsWith(sep)
      ? this.attachmentsRoot
      : `${this.attachmentsRoot}${sep}`;
    if (!target.startsWith(rootWithSep)) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid attachment storage key");
    }
    return target;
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

  private async authorizeEntity(
    principal: Principal,
    entityType: EntityType,
    entityId: string,
    action: ScopeAction,
  ): Promise<{ readonly spaceId: SpaceId; readonly tags: readonly string[]; readonly allSpaces: readonly Space[] }> {
    if (!BINDABLE_ATTACHMENT_ENTITY_TYPES.has(entityType)) {
      throw new InkadeError("VALIDATION_ERROR", `Attachments cannot bind to entityType "${entityType}"`);
    }
    const target = await authorizePolymorphicEntity(this.deps, principal, entityType, entityId, action, "attachments");
    return { spaceId: target.spaceId, tags: target.tags, allSpaces: target.allSpaces };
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
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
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
    const existing = await this.deps.attachmentRepo.getAttachmentById(principal.workspaceId, input.id);
    if (!existing) return null;
    if (!isUnrestrictedAdmin(principal)) {
      const spaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
      try {
        await assertCanBindExistingAttachment(this.deps, principal, existing, spaces);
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
    await this.ensureBlobFileExists(existing.storageKey, input.bytes);
    const binding = input.bindTarget ? await this.bindToEntity(principal, existing.id, input.bindTarget, ctx) : undefined;
    return { attachment: existing, downloadUrl: buildAttachmentDownloadUrl(existing.id), ...(binding ? { binding } : {}) };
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
    const storageKey = `${principal.workspaceId}/${attachmentId}`;
    const blobPath = this.resolveSafeBlobPath(storageKey);

    await mkdir(dirname(blobPath), { recursive: true });
    await writeFile(blobPath, input.bytes);

    let attachment: AttachmentRecord;
    try {
      attachment = await this.deps.tx.runInTx(() =>
        this.deps.attachmentRepo.createAttachment(principal.workspaceId, {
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
      await rm(blobPath, { force: true }).catch(() => undefined);
      throw err;
    }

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
      ...(binding ? { binding } : {}),
    };
  }

  private async indexAttachmentExtractedText(
    workspaceId: Principal["workspaceId"],
    attachment: AttachmentRecord,
    extractedText: string,
  ): Promise<void> {
    const cleanText = extractedText.trim();
    if (!cleanText || !this.deps.searchFtsRepo) return;
    const bindings = await this.deps.entityAttachmentRepo.listBindingsForAttachment(
      workspaceId,
      attachment.id,
    );
    for (const binding of bindings) {
      if (binding.entityType !== "document") continue;
      const doc = await this.deps.documentRepo.getDocumentById(
        workspaceId,
        binding.entityId as DocumentId,
      );
      if (!doc || doc.trashedAt !== null || doc.visibility === "system_hidden") continue;
      await this.deps.searchFtsRepo.upsertSearchIndexAndFts({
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
    const bindings = await this.deps.entityAttachmentRepo.listBindingsForAttachment(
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
    const updated = await this.deps.tx.runInTx(() =>
      this.deps.attachmentRepo.updateAttachmentExtraction(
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
    const attachment = await this.deps.attachmentRepo.getAttachmentById(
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
      getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
      this.deps.entityAttachmentRepo.listBindingsForAttachment(
        principal.workspaceId,
        attachmentId,
      ),
    ]);
    for (const binding of bindings) {
      if (await canReadEntityAttachmentBinding(this.deps, principal, binding, allSpaces)) {
        return attachment;
      }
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

    const existing = await this.deps.attachmentRepo.getAttachmentById(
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
    await assertCanBindExistingAttachment(this.deps, principal, existing, allSpaces);

    const target: EntityRef = {
      entityType: parsed.entityType,
      entityId: parsed.entityId,
    };
    const binding = await this.deps.tx.runInTx(() =>
      this.deps.entityAttachmentRepo.bindEntityAttachment(principal.workspaceId, {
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
    await this.deps.tx.runInTx(async () => {
      await this.deps.entityAttachmentRepo.unbindEntityAttachment(
        principal.workspaceId,
        attachmentId,
        { entityType: parsed.entityType, entityId: parsed.entityId },
        parsed.role,
      );
      await purgeDocumentAttachmentFts(
        this.deps,
        principal.workspaceId,
        attachmentId,
        parsed.entityType,
        parsed.entityId,
      );
    });
    if (!ctx?.suppressSse) {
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
          target: { entityType: parsed.entityType, entityId: parsed.entityId },
        },
      });
    }
    return { unbound: true };
  }

  async listEntityAttachments(
    principal: Principal,
    filter?: {
      readonly entityType?: EntityType | undefined;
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
      return this.deps.entityAttachmentRepo.listBindingsForEntity(
        principal.workspaceId,
        { entityType: filter.entityType, entityId: filter.entityId },
      );
    }
    if (filter?.attachmentId) {
      await this.getAttachment(principal, filter.attachmentId);
      const [allSpaces, bindings] = await Promise.all([
        getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId),
        this.deps.entityAttachmentRepo.listBindingsForAttachment(
          principal.workspaceId,
          filter.attachmentId,
        ),
      ]);
      const visible: EntityAttachmentRecord[] = [];
      for (const b of bindings) {
        if (
          isUnrestrictedAdmin(principal) ||
          (await canReadEntityAttachmentBinding(this.deps, principal, b, allSpaces))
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
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);
    return this.deps.attachmentRepo.findOrphanCandidates(
      principal.workspaceId,
      nowIso,
      attachmentIds === undefined ? undefined : { attachmentIds },
    );
  }

  async listAttachments(
    principal: Principal,
    options?: {
      readonly entityType?: EntityType | undefined;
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
      return this.deps.entityAttachmentRepo.listAttachmentsByEntity(
        principal.workspaceId,
        { entityType: options.entityType, entityId: options.entityId },
      );
    }

    const items = options?.orphanOnly
      ? await this.findAuthorizedOrphanCandidates(principal, this.nowIso())
      : await this.deps.attachmentRepo.listAttachments(principal.workspaceId);
    if (isUnrestrictedAdmin(principal)) {
      return items;
    }
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const visible: AttachmentRecord[] = [];
    for (const att of items) {
      const bindings = await this.deps.entityAttachmentRepo.listBindingsForAttachment(
        principal.workspaceId,
        att.id,
      );
      for (const b of bindings) {
        if (await canReadEntityAttachmentBinding(this.deps, principal, b, allSpaces)) {
          visible.push(att);
          break;
        }
      }
    }
    return visible;
  }

  private async isReferencedByRecentReadableDocument(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<boolean> {
    const allSpaces = await getAllWorkspaceSpaces(this.deps.spaceRepo, principal.workspaceId);
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "document");
    if (pushdown.isEmpty) return false;

    const cutoffMs = Date.now() - UPLOADING_HALF_STATE_WINDOW_MS;
    const downloadUrl = buildAttachmentDownloadUrl(attachmentId);
    const docs = await this.deps.documentRepo.listDocumentSummaries(principal.workspaceId, {
      spaceIds: pushdown.filter.spaceIds,
      allowedEntityTypes: pushdown.filter.allowedEntityTypes,
      tagAllowlist: pushdown.filter.tagAllowlist,
      allowedTrustTiers: pushdown.filter.allowedTrustTiers,
      includeTrashed: false,
      includeSystem: false,
      limit: UPLOADING_HALF_STATE_MAX_DOCS,
      offset: 0,
    });

    for (const summary of docs) {
      if (summary.visibility === "system_hidden" || summary.trashedAt !== null) continue;
      const createdMs = Date.parse(summary.createdAt);
      if (!Number.isFinite(createdMs) || createdMs <= cutoffMs) continue;
      if (
        !hasScopeAccess(
          principal.scope,
          "read",
          { entityType: "document", spaceId: summary.spaceId, tags: summary.tags },
          allSpaces,
        )
      ) {
        continue;
      }
      const fullDoc = await this.deps.documentRepo.getDocumentById(principal.workspaceId, summary.id);
      if (!fullDoc || fullDoc.trashedAt !== null) continue;
      if (
        fullDoc.contentMarkdown.includes(downloadUrl) ||
        containsAttachmentIdToken(fullDoc.contentMarkdown, attachmentId)
      ) {
        return true;
      }
    }
    return false;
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
    const attachment = await this.deps.attachmentRepo.getAttachmentById(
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

  /**
   * Explicitly renews the draft lease of an unclaimed upload (e.g. a long-writing page that keeps
   * the capture drawer open). Reclaimed or already-claimed attachments are not renewable.
   */
  async renewDraftLease(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<AttachmentRecord> {
    assertNonEmptyWritePrincipal(principal, "renew attachment draft lease");
    const existing = await this.deps.attachmentRepo.getAttachmentById(
      principal.workspaceId,
      attachmentId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
        attachmentStatus: "reclaimed",
      });
    }
    const actorKey = resolvePrincipalActorKey(principal);
    if (!isUnrestrictedAdmin(principal) && existing.uploadedByActorKey !== actorKey) {
      throw new InkadeError("FORBIDDEN", `Attachment "${attachmentId}" belongs to another actor`);
    }
    const renewed = await this.deps.attachmentRepo.renewDraftLease(
      principal.workspaceId,
      attachmentId,
      this.draftLeaseExpiryIso(),
    );
    if (!renewed) {
      throw new InkadeError(
        "CONFLICT",
        `Attachment "${attachmentId}" is already claimed or no longer holds a draft lease`,
        { attachmentStatus: "claimed" },
      );
    }
    return renewed;
  }

  async cleanupOrphans(
    principal: Principal,
    attachmentIds?: readonly AttachmentId[],
  ): Promise<{
    readonly deletedCount: number;
    readonly freedBytes: number;
    readonly deletedIds: readonly AttachmentId[];
    readonly skippedCount: number;
    readonly skippedIds: readonly AttachmentId[];
  }> {
    const nowIso = this.nowIso();
    const requestedIds = attachmentIds ? [...new Set(attachmentIds)] : undefined;
    const candidates = await this.findAuthorizedOrphanCandidates(principal, nowIso, requestedIds);
    const candidateIds = candidates.map((candidate) => candidate.id);

    // Phase 1 — metadata first: re-verify the confirmed preview set inside the write transaction and
    // stamp the reclamation tombstone. A concurrent claim (bind / document asset) clears the draft
    // lease in its own write transaction, so it either lands before this sweep (and the row is
    // skipped) or after it (and fails closed with CONFLICT instead of binding a half-deleted row).
    const reclaimed =
      candidateIds.length === 0
        ? []
        : await this.deps.tx.runInTx(() =>
            this.deps.attachmentRepo.reclaimOrphanCandidates(
              principal.workspaceId,
              nowIso,
              candidateIds,
            ),
          );

    // Phase 2 — only after the tombstone committed do we touch the blob store, so a crash can only
    // ever leave an unreferenced file behind, never a live row pointing at deleted bytes.
    const deletedIds: AttachmentId[] = [];
    let freedBytes = 0;
    for (const attachment of reclaimed) {
      await this.deleteBlobsByStorageKeys([attachment.storageKey]);
      await this.deps.searchFtsRepo?.deleteFtsByEntityKeyPrefix(`att:${attachment.id}:`);
      deletedIds.push(attachment.id);
      freedBytes += attachment.byteSize;
    }

    const deletedIdSet = new Set(deletedIds);
    const skippedIds = (requestedIds ?? candidateIds).filter((id) => !deletedIdSet.has(id));
    return {
      deletedCount: deletedIds.length,
      freedBytes,
      deletedIds,
      skippedCount: skippedIds.length,
      skippedIds,
    };
  }
}
