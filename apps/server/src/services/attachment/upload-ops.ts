import { lstat } from "node:fs/promises";
import {
  createId,
  ID_PREFIXES,
  INKADE_ERROR_CODES,
  InkadeError,
  isClientDeterministicId,
  isInkadeError,
  type AttachmentId,
  type AttachmentRecord,
  type BindEntityAttachmentInput,
  type EntityAttachmentRecord,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  buildAttachmentDownloadUrl,
  normalizeAttachmentFilename,
} from "../../lib/internal-asset-urls.ts";
import type { Principal } from "../../types.ts";
import {
  enqueueBindingChangedEvent,
  recordUploadAuditInTx,
  type UploadBindTargetAuth,
} from "../attachment-service-helpers.ts";
import {
  assertAttachmentUploadAuthorized,
  validateAttachmentUploadInputAndSha,
  type AttachmentDraftScope,
} from "../attachment-upload-auth.ts";
import { assertCanBindExistingAttachment } from "../attachment-binding-auth.ts";
import { cancelLiveIntentPendingUnlinks } from "../blob/blob-unlink-ops.ts";
import {
  decodeExtractedTextPayload,
  indexBoundObjects,
} from "../blob/derivative-commands.ts";
import type { BlobObjectStore } from "../blob/object-store.ts";
import {
  contentAddressedStorageKey,
  withWorkspaceBlobLock,
} from "../blob-workspace-lock.ts";
import {
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
  resolvePrincipalActorKey,
} from "../scope-guard.ts";
import {
  normalizeAttachmentRecord,
  type AttachmentOpsContext,
  type UploadAttachmentFromFileInput,
  type UploadAttachmentResult,
  type UploadAttachmentServiceInput,
} from "./types.ts";

const SHA256_HEX_RE = /^[0-9a-f]{64}$/i;
const CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;
const MAX_ATTACHMENT_FILENAME_CHARS = 255;
const MAX_ATTACHMENT_MIME_TYPE_CHARS = 160;
const SAFE_MIME_TYPE_RE =
  /^[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}\/[A-Za-z0-9][A-Za-z0-9!#$&^_.+-]{0,126}(?:\s*;\s*[A-Za-z0-9!#$&^_.+-]+=(?:[A-Za-z0-9!#$&^_.+-]+|"[^"\\\x00-\x1f\x7f]*"))*$/;

/** Validates attachment filenames before storage or header serialization (rejects control chars and oversize values). */
export function validateAttachmentFilename(raw: string): string {
  if (CONTROL_CHAR_RE.test(raw)) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment filename contains invalid control characters");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment filename cannot be empty");
  }
  if (trimmed.length > MAX_ATTACHMENT_FILENAME_CHARS) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Attachment filename exceeds max length of ${MAX_ATTACHMENT_FILENAME_CHARS} characters`,
    );
  }
  return trimmed;
}

/** Validates attachment MIME types against a safe RFC-style `type/subtype` syntax with optional compliant parameters. */
export function validateAttachmentMimeType(raw: string): string {
  if (CONTROL_CHAR_RE.test(raw)) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment mimeType contains invalid control characters");
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment mimeType cannot be empty");
  }
  if (trimmed.length > MAX_ATTACHMENT_MIME_TYPE_CHARS) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Attachment mimeType exceeds max length of ${MAX_ATTACHMENT_MIME_TYPE_CHARS} characters`,
    );
  }
  if (!SAFE_MIME_TYPE_RE.test(trimmed)) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment mimeType is invalid");
  }
  return trimmed;
}

type BlobWriteSource =
  | { readonly kind: "bytes"; readonly bytes: Uint8Array }
  | { readonly kind: "file"; readonly filePath: string; readonly byteSize: number };

interface NormalizedUploadRequest {
  readonly id?: AttachmentId | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly computedSha: string;
  readonly extractedText?: string | undefined;
  readonly bindTarget?: BindEntityAttachmentInput | undefined;
  readonly bindTargetAuth: UploadBindTargetAuth | undefined;
  readonly source: BlobWriteSource;
}

async function writeBlobSourceIfAbsent(
  blobStore: BlobObjectStore,
  storageKey: string,
  source: BlobWriteSource,
  contentType: string,
): Promise<boolean> {
  if (source.kind === "bytes") {
    return blobStore.putIfAbsent(storageKey, source.bytes);
  }
  if (typeof blobStore.putFileIfAbsent === "function") {
    return blobStore.putFileIfAbsent(storageKey, source.filePath, source.byteSize, contentType);
  }
  // Fallback for custom/mock BlobObjectStore implementations that omit putFileIfAbsent.
  const bytes = await Bun.file(source.filePath).bytes();
  return blobStore.putIfAbsent(storageKey, bytes, contentType);
}

async function validateUploadFromFile(
  ops: AttachmentOpsContext,
  principal: Principal,
  input: UploadAttachmentFromFileInput,
  maxBytes: number,
  draftScope?: AttachmentDraftScope,
): Promise<{
  readonly computedSha: string;
  readonly bindTargetAuth: UploadBindTargetAuth | undefined;
}> {
  const bindTargetAuth = await assertAttachmentUploadAuthorized(
    ops.kernel,
    principal,
    input.bindTarget,
    draftScope,
  );
  if (!Number.isSafeInteger(input.byteSize) || input.byteSize <= 0) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment payload cannot be empty");
  }
  if (input.byteSize > maxBytes) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Attachment size ${input.byteSize} exceeds max limit of ${maxBytes} bytes`,
    );
  }
  if (input.id !== undefined && !isClientDeterministicId(ID_PREFIXES.attachment, input.id)) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      'Client-supplied attachment id must match deterministic "att_<16+ chars>" format',
    );
  }
  const normalizedSha = input.sha256.trim().toLowerCase();
  if (!SHA256_HEX_RE.test(normalizedSha)) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment sha256 checksum is invalid");
  }
  if (input.expectedSha256 && input.expectedSha256.trim().toLowerCase() !== normalizedSha) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment sha256 checksum mismatch");
  }
  let fileStat: Awaited<ReturnType<typeof lstat>>;
  try {
    fileStat = await lstat(input.filePath);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Uploaded attachment temp file is unavailable");
  }
  if (!fileStat.isFile()) {
    throw new InkadeError("VALIDATION_ERROR", "Uploaded attachment temp path is not a regular file");
  }
  if (fileStat.size !== input.byteSize) {
    throw new InkadeError("VALIDATION_ERROR", "Uploaded attachment byte size mismatch");
  }
  return { computedSha: normalizedSha, bindTargetAuth };
}

async function tryIdempotentAttachmentRetry(
  ops: AttachmentOpsContext,
  principal: Principal,
  request: NormalizedUploadRequest,
  ctx?: ExecutionContext,
): Promise<UploadAttachmentResult | null> {
  if (!request.id) return null;
  const existing = await ops.kernel.blob.getAttachmentById(principal.workspaceId, request.id);
  if (!existing) return null;
  if (!isUnrestrictedAdmin(principal)) {
    const spaces = await getAllWorkspaceSpaces(ops.kernel, principal.workspaceId);
    try {
      await assertCanBindExistingAttachment(ops.kernel, principal, existing, spaces);
    } catch (err) {
      if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.NotFound) {
        throw new InkadeError("CONFLICT", `Attachment "${request.id}" conflicts with existing attachment`);
      }
      throw err;
    }
  }
  if (existing.sha256 !== request.computedSha) {
    throw new InkadeError("CONFLICT", `Attachment "${request.id}" exists with a different checksum`);
  }
  let current = existing;
  let createdStorageFile = false;
  let cleanupStorageKey = existing.storageKey;
  const reclaimedError = (): InkadeError =>
    new InkadeError(
      "CONFLICT",
      `Attachment "${request.id}" was reclaimed as an orphan and can no longer be retried`,
      { attachmentStatus: "reclaimed", attachmentId: existing.id },
    );
  try {
    await withWorkspaceBlobLock(principal.workspaceId, async () => {
      // S3 `putIfAbsent`/`putFileIfAbsent` must never run inside `BEGIN IMMEDIATE`: verify the
      // active row and write the content-addressed blob before opening the short recheck tx.
      const locked = await ops.kernel.blob.getAttachmentById(principal.workspaceId, existing.id);
      if (!locked || locked.deletedAt !== null) throw reclaimedError();
      if (locked.sha256 !== request.computedSha) {
        throw new InkadeError(
          "CONFLICT",
          `Attachment "${request.id}" exists with a different checksum`,
        );
      }
      cleanupStorageKey = locked.storageKey;
      createdStorageFile = await writeBlobSourceIfAbsent(
        ops.blobStore,
        locked.storageKey,
        request.source,
        request.mimeType,
      );
      await ops.kernel.tx.runInTx(async () => {
        const rechecked = await ops.kernel.blob.getAttachmentById(principal.workspaceId, existing.id);
        if (!rechecked || rechecked.deletedAt !== null) throw reclaimedError();
        if (rechecked.sha256 !== request.computedSha) {
          throw new InkadeError(
            "CONFLICT",
            `Attachment "${request.id}" exists with a different checksum`,
          );
        }
        current = rechecked;
        await cancelLiveIntentPendingUnlinks(
          ops.kernel,
          principal.workspaceId,
          rechecked.storageKey,
        );
      });
    });
  } catch (err) {
    if (createdStorageFile) {
      await ops.releaseRolledBackStorageFile(principal.workspaceId, cleanupStorageKey);
    }
    throw err;
  }
  const binding = request.bindTarget
    ? await ops.bindToEntity(principal, current.id, request.bindTarget, ctx)
    : undefined;
  if (!request.extractedText?.trim()) {
    await ops.scheduleAsyncImageOcrIfConfigured(principal, current, ctx);
  }
  return {
    attachment: normalizeAttachmentRecord(current),
    downloadUrl: buildAttachmentDownloadUrl(current.id),
    createdStorageFile: false,
    ...(binding ? { binding } : {}),
  };
}

async function commitNormalizedUpload(
  ops: AttachmentOpsContext,
  principal: Principal,
  request: NormalizedUploadRequest,
  ctx?: ExecutionContext,
): Promise<UploadAttachmentResult> {
  const retryResult = await tryIdempotentAttachmentRetry(ops, principal, request, ctx);
  if (retryResult) return retryResult;

  const attachmentId = request.id ?? createId(ID_PREFIXES.attachment);
  // Content-addressed physical path: identical bytes share one file, never overwritten (D4).
  const storageKey = contentAddressedStorageKey(principal.workspaceId, request.computedSha);

  let attachment!: AttachmentRecord;
  let createdStorageFile = false;
  let committed!: {
    readonly attachment: AttachmentRecord;
    readonly binding: EntityAttachmentRecord | undefined;
    readonly auditedInTx: boolean;
  };
  try {
    committed = await withWorkspaceBlobLock(principal.workspaceId, async () => {
      const createdFile = await writeBlobSourceIfAbsent(
        ops.blobStore,
        storageKey,
        request.source,
        request.mimeType,
      );
      createdStorageFile = createdFile;
      return await ops.kernel.tx.runInTx(async () => {
        const createdAttachment = await ops.kernel.blob.createAttachment(principal.workspaceId, {
          id: attachmentId,
          filename: request.filename,
          mimeType: request.mimeType,
          byteSize: request.byteSize,
          sha256: request.computedSha,
          storageKey,
          uploadedByActorKey: resolvePrincipalActorKey(principal),
          draftLeaseExpiresAt: ops.draftLeaseExpiryIso(),
        });
        // Same tx: reviving/inserting this content-addressed row clears only a stale
        // pre-commit intent; a `.quarantine/*` failed-generation ledger row must survive.
        await cancelLiveIntentPendingUnlinks(ops.kernel, principal.workspaceId, storageKey);
        const createdBinding = request.bindTargetAuth
          ? await ops.kernel.blob.bindEntityAttachment(principal.workspaceId, {
              spaceId: request.bindTargetAuth.spaceId,
              attachmentId: createdAttachment.id,
              entityType: request.bindTargetAuth.parsedTarget.entityType,
              entityId: request.bindTargetAuth.parsedTarget.entityId,
              role: request.bindTargetAuth.parsedTarget.role,
            })
          : undefined;
        const auditedInTx = await recordUploadAuditInTx(
          ops.auditService,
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
      await ops.releaseRolledBackStorageFile(principal.workspaceId, storageKey);
    }
    throw err;
  }
  if (committed.auditedInTx && ctx?.auditSink) {
    ctx.auditSink.recorded = true;
  }
  attachment = committed.attachment;
  const binding = committed.binding;

  if (binding && request.bindTargetAuth) {
    const decodedExtracted = decodeExtractedTextPayload(attachment.extractedText)?.trim();
    if (decodedExtracted) {
      await indexBoundObjects(ops.kernel, {
        workspaceId: principal.workspaceId,
        blobId: attachment.id,
        indexText: decodedExtracted,
      });
    }
    enqueueBindingChangedEvent(
      ops.sseHub,
      principal,
      request.bindTargetAuth.spaceId,
      {
        entityType: request.bindTargetAuth.parsedTarget.entityType,
        entityId: request.bindTargetAuth.parsedTarget.entityId,
      },
      ctx,
    );
  }

  if (request.extractedText?.trim()) {
    attachment = await ops.setAttachmentExtractedText(
      principal,
      attachment.id,
      request.extractedText,
    );
  } else {
    await ops.scheduleAsyncImageOcrIfConfigured(principal, attachment, ctx);
  }

  return {
    attachment: normalizeAttachmentRecord(attachment),
    downloadUrl: buildAttachmentDownloadUrl(attachment.id),
    createdStorageFile,
    ...(binding ? { binding } : {}),
  };
}

export async function uploadAttachmentOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  input: UploadAttachmentServiceInput,
  ctx?: ExecutionContext,
  options?: {
    readonly maxBytes?: number | undefined;
    readonly draftScope?: AttachmentDraftScope | undefined;
  },
): Promise<UploadAttachmentResult> {
  const maxBytes = options?.maxBytes ?? ops.maxBytes;
  const { computedSha, bindTargetAuth } = await validateAttachmentUploadInputAndSha(
    ops.kernel,
    principal,
    input,
    maxBytes,
    options?.draftScope,
  );
  return commitNormalizedUpload(
    ops,
    principal,
    {
      ...(input.id !== undefined ? { id: input.id } : {}),
      filename: normalizeAttachmentFilename(input.filename),
      mimeType: input.mimeType.trim() || "application/octet-stream",
      byteSize: input.bytes.byteLength,
      computedSha,
      ...(input.extractedText !== undefined ? { extractedText: input.extractedText } : {}),
      ...(input.bindTarget !== undefined ? { bindTarget: input.bindTarget } : {}),
      bindTargetAuth,
      source: { kind: "bytes", bytes: input.bytes },
    },
    ctx,
  );
}

/**
 * Temp-file-backed streaming upload entry point: never buffers the whole payload in RAM when
 * paired with local or S3 `putFileIfAbsent`. Caller owns temp-file cleanup in `finally`.
 */
export async function uploadAttachmentFromFileOp(
  ops: AttachmentOpsContext,
  principal: Principal,
  input: UploadAttachmentFromFileInput,
  ctx?: ExecutionContext,
  options?: {
    readonly maxBytes?: number | undefined;
    readonly draftScope?: AttachmentDraftScope | undefined;
  },
): Promise<UploadAttachmentResult> {
  const maxBytes = options?.maxBytes ?? ops.maxBytes;
  const validatedFilename = validateAttachmentFilename(input.filename);
  const validatedMimeType = validateAttachmentMimeType(input.mimeType);
  const { computedSha, bindTargetAuth } = await validateUploadFromFile(
    ops,
    principal,
    input,
    maxBytes,
    options?.draftScope,
  );
  return commitNormalizedUpload(
    ops,
    principal,
    {
      ...(input.id !== undefined ? { id: input.id } : {}),
      filename: normalizeAttachmentFilename(validatedFilename),
      mimeType: validatedMimeType,
      byteSize: input.byteSize,
      computedSha,
      ...(input.extractedText !== undefined ? { extractedText: input.extractedText } : {}),
      ...(input.bindTarget !== undefined ? { bindTarget: input.bindTarget } : {}),
      bindTargetAuth,
      source: { kind: "file", filePath: input.filePath, byteSize: input.byteSize },
    },
    ctx,
  );
}
