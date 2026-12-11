import { access, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import {
  bindEntityAttachmentInputSchema,
  createId,
  ID_PREFIXES,
  InkadeError,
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
} from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  EntityAttachmentRepo,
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
  assertAdminPrincipal,
  assertNonEmptyWritePrincipal,
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isUnrestrictedAdmin,
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
  type ScopeAction,
} from "./scope-guard.ts";

const DEFAULT_MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024;
const EXTRACTED_TEXT_MAX_CHARS = 500_000;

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

  constructor(private readonly deps: AttachmentServiceDeps) {
    this.attachmentsRoot = resolve(deps.blobStorageDir);
    this.maxBytes = deps.maxAttachmentBytes ?? DEFAULT_MAX_ATTACHMENT_BYTES;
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
  ): Promise<{ readonly spaceId: SpaceId; readonly allSpaces: readonly Space[] }> {
    switch (entityType) {
      case "document": {
        const loaded = await loadAuthorizedActiveDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          entityId as DocumentId,
          action,
        );
        return { spaceId: loaded.doc.spaceId, allSpaces: loaded.allSpaces };
      }
      case "task": {
        const loaded = await loadAuthorizedTask(
          { taskRepo: this.deps.taskRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          entityId as Parameters<typeof loadAuthorizedTask>[2],
          action,
        );
        return { spaceId: loaded.task.spaceId, allSpaces: loaded.allSpaces };
      }
      case "project": {
        const loaded = await loadAuthorizedProject(
          {
            projectRepo: this.deps.projectRepo,
            spaceRepo: this.deps.spaceRepo,
            entityTagRepo: this.deps.entityTagRepo,
          },
          principal,
          entityId as Parameters<typeof loadAuthorizedProject>[2],
          action,
        );
        return { spaceId: loaded.project.spaceId, allSpaces: loaded.allSpaces };
      }
      case "outline_node": {
        const docId = await this.deps.outlineRepo.findDocumentIdByNodeId(
          principal.workspaceId,
          entityId as Parameters<OutlineRepo["findDocumentIdByNodeId"]>[1],
        );
        if (!docId) {
          throw new InkadeError("NOT_FOUND", `Outline node "${entityId}" not found`);
        }
        const loaded = await loadAuthorizedActiveDocument(
          { documentRepo: this.deps.documentRepo, spaceRepo: this.deps.spaceRepo },
          principal,
          docId,
          action,
        );
        return { spaceId: loaded.doc.spaceId, allSpaces: loaded.allSpaces };
      }
      default:
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Attachments cannot bind to entityType "${entityType}"`,
        );
    }
  }

  private async canReadEntityBinding(
    principal: Principal,
    binding: EntityAttachmentRecord,
    allSpaces: readonly Space[],
  ): Promise<boolean> {
    if (
      !hasScopeAccess(
        principal.scope,
        "read",
        { entityType: "attachment_meta", spaceId: binding.spaceId },
        allSpaces,
      )
    ) {
      return false;
    }
    try {
      await this.authorizeEntity(principal, binding.entityType, binding.entityId, "read");
      return true;
    } catch {
      // intentional-fallback: treat inaccessible or deleted bound target as unreadable
      return false;
    }
  }

  private async assertUploadAuthorized(
    principal: Principal,
    bindTarget?: BindEntityAttachmentInput,
  ): Promise<void> {
    assertNonEmptyWritePrincipal(principal, "upload attachment");
    if (bindTarget) {
      const parsed = bindEntityAttachmentInputSchema.parse(bindTarget);
      const { spaceId, allSpaces } = await this.authorizeEntity(
        principal,
        parsed.entityType,
        parsed.entityId,
        "write",
      );
      assertScope(
        principal.scope,
        "write",
        { entityType: "attachment_meta", spaceId },
        allSpaces,
      );
      return;
    }

    if (isUnrestrictedAdmin(principal)) return;
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    const hasAnyWriteSpace = allSpaces.some((space) =>
      hasScopeAccess(
        principal.scope,
        "write",
        { entityType: "attachment_meta", spaceId: space.id },
        allSpaces,
      ),
    );
    if (!hasAnyWriteSpace) {
      throw new InkadeError(
        "FORBIDDEN",
        "Caller lacks write permission for attachment uploads",
      );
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

  async uploadAttachment(
    principal: Principal,
    input: UploadAttachmentServiceInput,
    ctx?: ExecutionContext,
  ): Promise<UploadAttachmentResult> {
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

    const computedSha = sha256Hex(input.bytes);
    if (input.sha256 && input.sha256.toLowerCase() !== computedSha) {
      throw new InkadeError("VALIDATION_ERROR", "Attachment sha256 checksum mismatch");
    }

    const attachmentId = input.id ?? createId(ID_PREFIXES.attachment);
    if (input.id) {
      const existing = await this.deps.attachmentRepo.getAttachmentById(
        principal.workspaceId,
        input.id,
      );
      if (existing) {
        if (existing.sha256 !== computedSha) {
          throw new InkadeError(
            "CONFLICT",
            `Attachment "${input.id}" exists with a different checksum`,
          );
        }
        await this.ensureBlobFileExists(existing.storageKey, input.bytes);
        const binding = input.bindTarget
          ? await this.bindToEntity(principal, existing.id, input.bindTarget, ctx)
          : undefined;
        return {
          attachment: existing,
          downloadUrl: buildAttachmentDownloadUrl(existing.id),
          ...(binding ? { binding } : {}),
        };
      }
    }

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
        }),
      );
    } catch (err) {
      await rm(blobPath, { force: true }).catch(() => undefined);
      throw err;
    }

    if (input.extractedText?.trim()) {
      attachment = await this.setAttachmentExtractedText(
        principal,
        attachment.id,
        input.extractedText,
      );
    }

    const binding = input.bindTarget
      ? await this.bindToEntity(principal, attachment.id, input.bindTarget, ctx)
      : undefined;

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

  async setAttachmentExtractedText(
    principal: Principal,
    attachmentId: AttachmentId,
    rawText: string,
  ): Promise<AttachmentRecord> {
    const cleanText = rawText.trim().slice(0, EXTRACTED_TEXT_MAX_CHARS);
    await this.getAttachment(principal, attachmentId);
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
      if (await this.canReadEntityBinding(principal, binding, allSpaces)) {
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

    const existing = await this.deps.attachmentRepo.getAttachmentById(
      principal.workspaceId,
      attachmentId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
    }

    const { spaceId, allSpaces } = await this.authorizeEntity(
      principal,
      parsed.entityType,
      parsed.entityId,
      "write",
    );
    assertScope(
      principal.scope,
      "write",
      { entityType: "attachment_meta", spaceId },
      allSpaces,
    );

    // Prevent non-admin callers from stealing attachments already bound exclusively to an unseen space.
    if (!isUnrestrictedAdmin(principal)) {
      const priorBindings = await this.deps.entityAttachmentRepo.listBindingsForAttachment(
        principal.workspaceId,
        attachmentId,
      );
      if (priorBindings.length > 0) {
        let canReadAnyPrior = false;
        for (const b of priorBindings) {
          if (await this.canReadEntityBinding(principal, b, allSpaces)) {
            canReadAnyPrior = true;
            break;
          }
        }
        if (!canReadAnyPrior) {
          throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
        }
      }
    }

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
    const { spaceId } = await this.authorizeEntity(
      principal,
      parsed.entityType,
      parsed.entityId,
      "write",
    );
    await this.deps.tx.runInTx(() =>
      this.deps.entityAttachmentRepo.unbindEntityAttachment(
        principal.workspaceId,
        attachmentId,
        { entityType: parsed.entityType, entityId: parsed.entityId },
        parsed.role,
      ),
    );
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
      const { allSpaces, spaceId } = await this.authorizeEntity(
        principal,
        filter.entityType,
        filter.entityId,
        "read",
      );
      assertScope(
        principal.scope,
        "read",
        { entityType: "attachment_meta", spaceId },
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
          (await this.canReadEntityBinding(principal, b, allSpaces))
        ) {
          visible.push(b);
        }
      }
      return visible;
    }
    return [];
  }

  async listAttachments(
    principal: Principal,
    options?: { readonly entityType?: EntityType | undefined; readonly entityId?: string | undefined },
  ): Promise<readonly AttachmentRecord[]> {
    if (options?.entityType && options?.entityId) {
      const { allSpaces, spaceId } = await this.authorizeEntity(
        principal,
        options.entityType,
        options.entityId,
        "read",
      );
      assertScope(
        principal.scope,
        "read",
        { entityType: "attachment_meta", spaceId },
        allSpaces,
      );
      return this.deps.entityAttachmentRepo.listAttachmentsByEntity(
        principal.workspaceId,
        { entityType: options.entityType, entityId: options.entityId },
      );
    }

    const items = await this.deps.attachmentRepo.listAttachments(principal.workspaceId);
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
        if (await this.canReadEntityBinding(principal, b, allSpaces)) {
          visible.push(att);
          break;
        }
      }
    }
    return visible;
  }

  async resolveDownloadBlob(
    principal: Principal,
    attachmentId: AttachmentId,
  ): Promise<{ readonly attachment: AttachmentRecord; readonly blobPath: string }> {
    const attachment = await this.getAttachment(principal, attachmentId);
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
    const bytes = await readFile(blobPath);
    return { attachment, bytes: new Uint8Array(bytes) };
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

  async cleanupOrphans(principal: Principal): Promise<{
    readonly deletedCount: number;
    readonly freedBytes: number;
    readonly deletedIds: readonly AttachmentId[];
  }> {
    assertAdminPrincipal(principal, "Cleaning up orphan attachments requires admin privileges");
    const orphans = await this.deps.attachmentRepo.findOrphanAttachments(
      principal.workspaceId,
    );
    const deletedIds: AttachmentId[] = [];
    let freedBytes = 0;

    for (const att of orphans) {
      const blobPath = this.resolveSafeBlobPath(att.storageKey);
      await rm(blobPath, { force: true }).catch((err) => {
        console.warn("Orphan blob removal failed:", att.id, err);
      });
      await this.deps.attachmentRepo.deleteAttachment(principal.workspaceId, att.id);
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
