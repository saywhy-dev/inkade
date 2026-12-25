import type { Context, Hono } from "hono";
import { extname } from "node:path";
import {
  asAttachmentId,
  asEntityAttachmentId,
  asSpaceId,
  asWorkspaceId,
  attachmentExtractTextBodySchema,
  attachmentIdParamSchema,
  bindEntityAttachmentInputSchema,
  cleanupOrphansBodySchema,
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  isPlainRecord,
  listAttachmentsQuerySchema,
  sha256Hex,
  unbindEntityAttachmentInputSchema,
  type BindEntityAttachmentInput,
  type DocumentId,
  type EntityAttachmentRecord,
  type ObjectBlobRole,
  type OpenEntityType,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import { BlobRangeError, type ResolvedBlobHandle } from "../../services/blob/object-store.ts";
import {
  GET_ATTACHMENTS_ENDPOINT,
  GET_ATTACHMENT_DOWNLOAD_ENDPOINT,
  GET_ATTACHMENT_ENDPOINT,
  POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT,
  POST_ATTACHMENTS_UPLOAD_ENDPOINT,
  POST_ATTACHMENT_BIND_ENDPOINT,
  POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT,
  POST_ATTACHMENT_UNBIND_ENDPOINT,
} from "@inkade/core/contracts";
import {
  attachmentUploadJsonBodySchema,
  attachmentUploadMultipartSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import { MAX_ATTACHMENT_BYTES } from "../../services/blob/blob-limits.ts";
import {
  validateAttachmentFilename,
  validateAttachmentMimeType,
} from "../../services/attachment/upload-ops.ts";
import { isUnrestrictedAdmin } from "../../services/scope-guard.ts";
import type { InkadeAppEnv, Principal } from "../../types.ts";
import {
  buildDownloadHeaders,
  parseByteRangeHeader,
  readMultipartFileOrBase64,
  safeParseMultipartFields,
  type DownloadDisposition,
} from "../http-io.ts";
import {
  decodeHeaderMetadataValue,
  isMultipartContentType,
  isOctetStreamContentType,
  streamMultipartToTempFile,
  streamUploadToTempFile,
  type StreamedTempFile,
} from "../stream-upload.ts";
import {
  contractJson,
  parseContractJsonValue,
  parseContractOptionalJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
import { replayOrNull, restWriteCommand } from "./write-command.ts";

const SAFE_INLINE_ATTACHMENT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
]);

const FORCE_ATTACHMENT_EXTENSIONS = new Set([
  ".svg",
  ".svgz",
  ".html",
  ".htm",
  ".xhtml",
  ".xml",
  ".js",
  ".mjs",
  ".mhtml",
]);

const SAFE_INLINE_EXTENSIONS_BY_MIME: Readonly<Record<string, ReadonlySet<string>>> = {
  "image/png": new Set([".png"]),
  "image/jpeg": new Set([".jpg", ".jpeg"]),
  "image/jpg": new Set([".jpg", ".jpeg"]),
  "image/gif": new Set([".gif"]),
  "image/webp": new Set([".webp"]),
  "image/avif": new Set([".avif"]),
  "application/pdf": new Set([".pdf"]),
};

const MAGIC_PREFIX_BYTES = 64;

function safeInlineExtension(filename: string | undefined): string {
  if (!filename) return "";
  return extname(filename.trim()).toLowerCase();
}

function bytesMatchSignature(
  bytes: Uint8Array,
  signature: readonly number[],
  offset = 0,
): boolean {
  if (bytes.length < offset + signature.length) return false;
  for (let index = 0; index < signature.length; index += 1) {
    if (bytes[offset + index] !== signature[index]) return false;
  }
  return true;
}

function bytesMatchAscii(bytes: Uint8Array, text: string, offset = 0): boolean {
  if (bytes.length < offset + text.length) return false;
  for (let index = 0; index < text.length; index += 1) {
    if (bytes[offset + index] !== text.charCodeAt(index)) return false;
  }
  return true;
}

function matchesInlineMagic(mime: string, bytes: Uint8Array): boolean {
  switch (mime) {
    case "image/png":
      return bytesMatchSignature(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    case "image/jpeg":
    case "image/jpg":
      return bytesMatchSignature(bytes, [0xff, 0xd8, 0xff]);
    case "image/gif":
      return bytesMatchAscii(bytes, "GIF87a") || bytesMatchAscii(bytes, "GIF89a");
    case "image/webp":
      return bytesMatchAscii(bytes, "RIFF") && bytesMatchAscii(bytes, "WEBP", 8);
    case "image/avif":
      return (
        bytesMatchAscii(bytes, "ftyp", 4) &&
        (bytesMatchAscii(bytes, "avif", 8) ||
          bytesMatchAscii(bytes, "avis", 8) ||
          bytesMatchAscii(bytes, "mif1", 8) ||
          bytesMatchAscii(bytes, "msf1", 8))
      );
    case "application/pdf":
      return bytesMatchAscii(bytes, "%PDF-");
    default:
      return false;
  }
}

async function openMagicPrefix(
  store: ResolvedBlobHandle["store"],
  storageKey: string,
  totalBytes: number,
): Promise<Uint8Array | null> {
  const end = Math.min(MAGIC_PREFIX_BYTES - 1, totalBytes - 1);
  const opened = await store.openReadStream(storageKey, { start: 0, end });
  if (!opened) return null;
  const reader = opened.stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (total < MAGIC_PREFIX_BYTES) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      const slice = value.subarray(0, MAGIC_PREFIX_BYTES - total);
      chunks.push(slice);
      total += slice.byteLength;
      if (total >= MAGIC_PREFIX_BYTES) break;
    }
  } finally {
    await reader.cancel().then(undefined, () => undefined);
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

function readMagicPrefix(
  store: ResolvedBlobHandle["store"],
  storageKey: string,
  totalBytes: number,
): Promise<Uint8Array | null> {
  if (totalBytes <= 0) return Promise.resolve(new Uint8Array());
  return openMagicPrefix(store, storageKey, totalBytes).then(undefined, () => null);
}

function resolveUploadBindTarget(input: {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly role?: ObjectBlobRole | undefined;
  readonly documentId?: DocumentId | null | undefined;
}): BindEntityAttachmentInput | undefined {
  if (input.entityType !== undefined && input.entityId !== undefined) {
    return {
      entityType: input.entityType,
      entityId: input.entityId,
      role: input.role ?? "inline",
    };
  }
  if (input.documentId) {
    return {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: input.documentId,
      role: input.role ?? "inline",
    };
  }
  return undefined;
}

function parseJsonAttachmentUpload(rawJson: unknown, bytes: Uint8Array) {
  const parsed = parseContractJsonValue(
    POST_ATTACHMENTS_UPLOAD_ENDPOINT,
    attachmentUploadJsonBodySchema,
    rawJson,
    "Invalid attachment upload payload",
  );
  const bindTarget = resolveUploadBindTarget({
    entityType: parsed.entityType,
    entityId: parsed.entityId,
    role: parsed.role,
    documentId: parsed.documentId,
  });
  return {
    ...(parsed.id !== undefined ? { id: parsed.id } : {}),
    ...(parsed.sha256 !== undefined ? { sha256: parsed.sha256 } : {}),
    ...(bindTarget !== undefined ? { bindTarget } : {}),
    filename: parsed.filename,
    mimeType: parsed.mimeType,
    bytes,
    ...(parsed.extractedText ? { extractedText: parsed.extractedText } : {}),
  };
}

export interface AttachmentStreamResponseOptions {
  readonly cacheControl?: string | undefined;
  readonly disposition?: DownloadDisposition | undefined;
  readonly mimeType?: string | undefined;
  readonly filename?: string | undefined;
  readonly fallbackFilename?: string | undefined;
}

export async function buildAttachmentStreamResponse(
  rangeHeader: string | undefined,
  resolved: ResolvedBlobHandle,
  options?: AttachmentStreamResponseOptions,
): Promise<Response> {
  const { attachment, storageKey, store, head } = resolved;
  const totalBytes = head.size;
  const mimeType = options?.mimeType ?? attachment.mimeType ?? "application/octet-stream";
  const filename = options?.filename ?? attachment.filename;
  const fallbackFilename = options?.fallbackFilename ?? "attachment.bin";
  const normalizedMime = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const extension = safeInlineExtension(filename) || safeInlineExtension(fallbackFilename);
  const declaredSafeInline =
    SAFE_INLINE_ATTACHMENT_MIMES.has(normalizedMime) ||
    normalizedMime.startsWith("audio/") ||
    normalizedMime.startsWith("video/");
  const allowedExtensions = SAFE_INLINE_EXTENSIONS_BY_MIME[normalizedMime];
  const extensionMismatch =
    allowedExtensions !== undefined && extension.length > 0 && !allowedExtensions.has(extension);
  const forcedByExtension =
    FORCE_ATTACHMENT_EXTENSIONS.has(extension) || extensionMismatch;
  let magicMismatch = false;
  if (
    declaredSafeInline &&
    SAFE_INLINE_ATTACHMENT_MIMES.has(normalizedMime) &&
    !forcedByExtension
  ) {
    const prefix = await readMagicPrefix(store, storageKey, totalBytes);
    magicMismatch = prefix === null || !matchesInlineMagic(normalizedMime, prefix);
  }
  const mustForceAttachment = forcedByExtension || magicMismatch;
  const isSafeInline = declaredSafeInline && !mustForceAttachment;
  const disposition: DownloadDisposition = mustForceAttachment
    ? "attachment"
    : (options?.disposition ?? (isSafeInline ? "inline" : "attachment"));
  const sharedHeaders: Record<string, string> = {
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    ...(options?.cacheControl ? { "cache-control": options.cacheControl } : {}),
  };
  const buildRangeNotSatisfiable = (total: number): Response =>
    new Response(null, {
      status: 416,
      headers: buildDownloadHeaders({
        filename,
        mimeType,
        disposition,
        fallbackFilename,
        extraHeaders: {
          ...sharedHeaders,
          "content-range": `bytes */${total}`,
        },
      }),
    });
  const parsed = parseByteRangeHeader(rangeHeader, totalBytes);
  if (parsed.kind === "unsatisfiable") {
    return buildRangeNotSatisfiable(totalBytes);
  }
  try {
    const result = await store.openReadStream(
      storageKey,
      parsed.kind === "range" ? { start: parsed.start, end: parsed.end } : undefined,
    );
    if (!result) {
      throw new InkadeError(
        "NOT_FOUND",
        `Attachment blob "${attachment.id}" is missing on disk`,
      );
    }
    if (parsed.kind === "range") {
      return new Response(result.stream, {
        status: 206,
        headers: buildDownloadHeaders({
          filename,
          mimeType,
          byteLength: result.end - result.start + 1,
          disposition,
          fallbackFilename,
          extraHeaders: {
            ...sharedHeaders,
            "content-range": `bytes ${result.start}-${result.end}/${result.totalBytes}`,
          },
        }),
      });
    }
    return new Response(result.stream, {
      status: 200,
      headers: buildDownloadHeaders({
        filename,
        mimeType,
        byteLength: result.totalBytes,
        disposition,
        fallbackFilename,
        extraHeaders: sharedHeaders,
      }),
    });
  } catch (err) {
    if (err instanceof BlobRangeError) {
      return buildRangeNotSatisfiable(err.totalBytes);
    }
    throw err;
  }
}


function parseStoredAttachmentBinding(value: unknown): EntityAttachmentRecord | undefined {
  if (!isPlainRecord(value)) return undefined;
  const target = bindEntityAttachmentInputSchema.safeParse({
    entityType: value.entityType,
    entityId: value.entityId,
    role: value.role,
  });
  if (!target.success) return undefined;
  if (
    typeof value.id !== "string" ||
    typeof value.workspaceId !== "string" ||
    typeof value.spaceId !== "string" ||
    typeof value.attachmentId !== "string" ||
    typeof value.createdAt !== "string" ||
    (value.deletedAt !== null && typeof value.deletedAt !== "string")
  ) {
    return undefined;
  }
  return {
    id: asEntityAttachmentId(value.id),
    workspaceId: asWorkspaceId(value.workspaceId),
    spaceId: asSpaceId(value.spaceId),
    entityType: target.data.entityType,
    entityId: target.data.entityId,
    attachmentId: asAttachmentId(value.attachmentId),
    role: target.data.role,
    createdAt: value.createdAt,
    deletedAt: value.deletedAt,
  };
}

function parseAttachmentUploadMetadata(rawFields: {
  readonly id?: unknown;
  readonly sha256?: unknown;
  readonly entityType?: unknown;
  readonly entityId?: unknown;
  readonly role?: unknown;
  readonly documentId?: unknown;
  readonly extractedText?: unknown;
}) {
  const parsed = safeParseMultipartFields(
    attachmentUploadMultipartSchema,
    rawFields,
    "Invalid attachment upload multipart fields",
  );
  const bindTarget = resolveUploadBindTarget({
    entityType: parsed.entityType,
    entityId: parsed.entityId,
    role: parsed.role,
    documentId: parsed.documentId,
  });
  return {
    ...(parsed.id !== undefined ? { id: parsed.id } : {}),
    ...(parsed.sha256 !== undefined ? { sha256: parsed.sha256 } : {}),
    ...(bindTarget !== undefined ? { bindTarget } : {}),
    ...(parsed.extractedText !== undefined ? { extractedText: parsed.extractedText } : {}),
  };
}

function readStreamUploadMetaFields(
  req: Request,
): {
  readonly id?: string | undefined;
  readonly sha256?: string | undefined;
  readonly entityType?: string | undefined;
  readonly entityId?: string | undefined;
  readonly role?: string | undefined;
  readonly documentId?: string | undefined;
  readonly extractedText?: string | undefined;
} {
  const url = new URL(req.url, "http://127.0.0.1");
  const pick = (headerName: string, queryName: string): string | undefined =>
    decodeHeaderMetadataValue(req.headers.get(headerName)) ??
    (url.searchParams.get(queryName)?.trim() || undefined);
  return {
    id: pick("x-inkade-id", "id"),
    sha256: pick("x-inkade-sha256", "sha256"),
    entityType: pick("x-inkade-entity-type", "entityType"),
    entityId: pick("x-inkade-entity-id", "entityId"),
    role: pick("x-inkade-role", "role"),
    documentId: pick("x-inkade-document-id", "documentId"),
    extractedText: pick("x-inkade-extracted-text", "extractedText"),
  };
}

async function handleStreamedAttachmentUpload(
  c: Context<InkadeAppEnv>,
  services: InkadeServices,
  tempFile: StreamedTempFile,
  metadata: ReturnType<typeof parseAttachmentUploadMetadata>,
): Promise<Response> {
  const principal = c.get("principal");
  const fileInput = {
    ...(metadata.id !== undefined ? { id: metadata.id } : {}),
    ...(metadata.sha256 !== undefined ? { expectedSha256: metadata.sha256 } : {}),
    ...(metadata.bindTarget !== undefined ? { bindTarget: metadata.bindTarget } : {}),
    ...(metadata.extractedText !== undefined ? { extractedText: metadata.extractedText } : {}),
    sha256: tempFile.sha256,
    filename: tempFile.filename,
    mimeType: tempFile.mimeType,
    filePath: tempFile.filePath,
    byteSize: tempFile.byteSize,
  };
  const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
  if (idempotencyKey !== null) {
    const requestHash = computeRequestHash({
      id: fileInput.id ?? null,
      sha256: metadata.sha256 ?? null,
      bytesSha256: tempFile.sha256,
      byteSize: tempFile.byteSize,
      filename: fileInput.filename,
      mimeType: fileInput.mimeType,
      bindTarget: fileInput.bindTarget ?? null,
      extractedText: fileInput.extractedText ?? null,
    });
    const outcome = await services.idempotency.run({
      principal,
      scope: "upload_attachment",
      key: idempotencyKey,
      requestHash,
      serializeResponse: (value) => ({
        resourceId: value.attachment.id,
        downloadUrl: value.downloadUrl,
        binding: value.binding ?? null,
      }),
      create: async () => {
        const created = await services.attachment.uploadAttachmentFromFile(
          principal,
          fileInput,
          c.get("execCtx"),
        );
        return { value: created, resourceId: created.attachment.id };
      },
    });
    if (outcome.replayed) {
      return await buildIdempotentReplayResponse(
        c,
        services,
        principal,
        outcome.replayResponse,
        fileInput.bindTarget,
      );
    }
    const created = outcome.value;
    if (!created) {
      throw new InkadeError(
        "CONFLICT",
        "Idempotency request completed but its resource is no longer available",
        { reason: "idempotency_resource_unavailable" },
      );
    }
    return contractJson(
      c,
      POST_ATTACHMENTS_UPLOAD_ENDPOINT,
      {
        attachment: created.attachment,
        downloadUrl: created.downloadUrl,
        ...(created.binding ? { binding: created.binding } : {}),
      },
      201,
    );
  }
  const result = await services.attachment.uploadAttachmentFromFile(
    principal,
    fileInput,
    c.get("execCtx"),
  );
  return contractJson(
    c,
    POST_ATTACHMENTS_UPLOAD_ENDPOINT,
    {
      attachment: result.attachment,
      downloadUrl: result.downloadUrl,
      ...(result.binding ? { binding: result.binding } : {}),
    },
    201,
  );
}

async function buildIdempotentReplayResponse(
  c: Context<InkadeAppEnv>,
  services: InkadeServices,
  principal: Principal,
  replayResponse: unknown,
  uploadBindTarget: BindEntityAttachmentInput | undefined,
): Promise<Response> {
  const stored = isPlainRecord(replayResponse) ? replayResponse : null;
  const resourceId =
    stored && typeof stored["resourceId"] === "string" ? stored["resourceId"] : null;
  const existing = resourceId
    ? await replayOrNull(() =>
        services.attachment.getAttachment(principal, asAttachmentId(resourceId)),
      )
    : null;
  if (!existing || existing.deletedAt !== null) {
    throw new InkadeError(
      "CONFLICT",
      "Idempotency request completed but its resource is no longer available",
      { reason: "idempotency_resource_unavailable" },
    );
  }
  const downloadUrl =
    stored && typeof stored["downloadUrl"] === "string"
      ? stored["downloadUrl"]
      : `/api/v1/attachments/${existing.id}/download`;
  let replayBinding = stored ? parseStoredAttachmentBinding(stored["binding"]) : undefined;
  if (!replayBinding && uploadBindTarget) {
    const bindings = await replayOrNull(() =>
      services.attachment.listEntityAttachments(principal, {
        attachmentId: existing.id,
      }),
    );
    replayBinding = bindings?.find(
      (binding) =>
        binding.entityType === uploadBindTarget.entityType &&
        binding.entityId === uploadBindTarget.entityId &&
        binding.role === uploadBindTarget.role,
    );
  }
  return contractJson(
    c,
    POST_ATTACHMENTS_UPLOAD_ENDPOINT,
    {
      attachment: existing,
      downloadUrl,
      ...(replayBinding ? { binding: replayBinding } : {}),
    },
    200,
  );
}

export function registerAttachmentRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    v1Subpath(GET_ATTACHMENTS_ENDPOINT),
    validateContractQuery(GET_ATTACHMENTS_ENDPOINT, listAttachmentsQuerySchema),
    async (c) => {
      const items = await services.attachment.listAttachments(
        c.get("principal"),
        c.req.valid("query"),
      );
      return contractJson(c, GET_ATTACHMENTS_ENDPOINT, { attachments: items });
    },
  );

  const cleanupOrphansCommand = restWriteCommand<
    { readonly attachmentIds: Parameters<InkadeServices["attachment"]["cleanupOrphans"]>[1] },
    Awaited<ReturnType<InkadeServices["attachment"]["cleanupOrphans"]>>
  >({
    kind: "attachment.cleanup_orphans",
    auditAction: "cleanup_orphan_attachments",
    mutatesSync: true,
    write: (principal, input, execCtx) =>
      services.attachment.cleanupOrphans(principal, input.attachmentIds, execCtx),
  });

  const bindCommand = restWriteCommand<
    {
      readonly attachmentId: Parameters<InkadeServices["attachment"]["bindToEntity"]>[1];
      readonly binding: Parameters<InkadeServices["attachment"]["bindToEntity"]>[2];
    },
    { readonly binding: Awaited<ReturnType<InkadeServices["attachment"]["bindToEntity"]>> }
  >({
    kind: "attachment.bind",
    auditAction: "bind_attachment",
    mutatesSync: true,
    write: async (principal, input, execCtx) => ({
      binding: await services.attachment.bindToEntity(
        principal,
        input.attachmentId,
        input.binding,
        execCtx,
      ),
    }),
  });

  const unbindCommand = restWriteCommand<
    {
      readonly attachmentId: Parameters<InkadeServices["attachment"]["unbindFromEntity"]>[1];
      readonly binding: Parameters<InkadeServices["attachment"]["unbindFromEntity"]>[2];
    },
    { readonly deleted: true; readonly unbound: true }
  >({
    kind: "attachment.unbind",
    auditAction: "unbind_attachment",
    mutatesSync: true,
    write: async (principal, input, execCtx) => {
      await services.attachment.unbindFromEntity(
        principal,
        input.attachmentId,
        input.binding,
        execCtx,
      );
      return { deleted: true, unbound: true };
    },
  });

  const extractTextCommand = restWriteCommand<
    {
      readonly attachmentId: Parameters<InkadeServices["attachment"]["setAttachmentExtractedText"]>[1];
      readonly extractedText: string;
    },
    { readonly attachment: Awaited<ReturnType<InkadeServices["attachment"]["setAttachmentExtractedText"]>> }
  >({
    kind: "attachment.extract_text",
    auditAction: "extract_attachment_text",
    mutatesSync: true,
    write: async (principal, input) => ({
      attachment: await services.attachment.setAttachmentExtractedText(
        principal,
        input.attachmentId,
        input.extractedText,
      ),
    }),
  });

  router.post(v1Subpath(POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT), async (c) => {
    const body = await parseContractOptionalJson(
      c,
      POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT,
      cleanupOrphansBodySchema,
      { message: "Invalid cleanup-orphans body" },
    );
    const result = await services.commandPipeline.run(
      cleanupOrphansCommand,
      c.get("principal"),
      { attachmentIds: body.attachmentIds },
      c.get("execCtx"),
    );
    return contractJson(c, POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT, result);
  });

  // Triple-mode upload: `application/octet-stream` and `multipart/form-data` stream straight to a
  // `0600` temp file with incremental SHA-256 and pass it to `uploadAttachmentFromFile`; JSON
  // Base64 payloads stay bound via `parseContractJsonValue` inside `parseJsonAttachmentUpload`.
  router.post(v1Subpath(POST_ATTACHMENTS_UPLOAD_ENDPOINT), async (c) => {
    const principal = c.get("principal");
    const contentType = c.req.header("content-type") ?? "";
    if (isOctetStreamContentType(contentType)) {
      const streamed = await streamUploadToTempFile(c.req.raw, {
        maxBytes: MAX_ATTACHMENT_BYTES,
        defaultFilename: "attachment.bin",
        defaultMimeType: "application/octet-stream",
        exceedErrorCode: "VALIDATION_ERROR",
        exceedMessage: (maxBytes, actualBytes) =>
          actualBytes !== undefined
            ? `Attachment size ${actualBytes} exceeds max limit of ${maxBytes} bytes`
            : `Attachment size exceeds max limit of ${maxBytes} bytes`,
      });
      try {
        const metadata = parseAttachmentUploadMetadata(readStreamUploadMetaFields(c.req.raw));
        return await handleStreamedAttachmentUpload(c, services, streamed.file, metadata);
      } finally {
        await streamed.cleanup();
      }
    }
    if (isMultipartContentType(contentType)) {
      const streamed = await streamMultipartToTempFile(c.req.raw, {
        maxBytes: MAX_ATTACHMENT_BYTES,
        defaultFilename: "attachment.bin",
        defaultMimeType: "application/octet-stream",
        exceedErrorCode: "VALIDATION_ERROR",
        exceedMessage: (maxBytes, actualBytes) =>
          actualBytes !== undefined
            ? `Attachment size ${actualBytes} exceeds max limit of ${maxBytes} bytes`
            : `Attachment size exceeds max limit of ${maxBytes} bytes`,
      });
      try {
        if (!streamed.file) {
          throw new InkadeError("VALIDATION_ERROR", 'Multipart field "file" is required');
        }
        const pickField = (name: string): FormDataEntryValue | null => {
          const unexpected = streamed.fileFieldNames.get(name);
          if (unexpected !== undefined) return new File([], unexpected);
          return streamed.fields.get(name) ?? null;
        };
        const metadata = parseAttachmentUploadMetadata({
          id: pickField("id"),
          sha256: pickField("sha256"),
          entityType: pickField("entityType"),
          entityId: pickField("entityId"),
          role: pickField("role"),
          documentId: pickField("documentId"),
          extractedText: pickField("extractedText"),
        });
        if (streamed.fileFieldNames.has("filename")) {
          throw new InkadeError("VALIDATION_ERROR", 'Multipart field "filename" must be text');
        }
        if (streamed.fileFieldNames.has("mimeType")) {
          throw new InkadeError("VALIDATION_ERROR", 'Multipart field "mimeType" must be text');
        }
        const rawFilenameOverride = streamed.fields.get("filename");
        const rawMimeTypeOverride = streamed.fields.get("mimeType");
        const resolvedFile: StreamedTempFile = {
          ...streamed.file,
          filename:
            rawFilenameOverride !== undefined && rawFilenameOverride !== ""
              ? validateAttachmentFilename(rawFilenameOverride)
              : streamed.file.filename,
          mimeType:
            rawMimeTypeOverride !== undefined && rawMimeTypeOverride !== ""
              ? validateAttachmentMimeType(rawMimeTypeOverride)
              : streamed.file.mimeType,
        };
        return await handleStreamedAttachmentUpload(c, services, resolvedFile, metadata);
      } finally {
        await streamed.cleanup();
      }
    }
    const maxUploadBytes = Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 1024 * 1024;
    const input = await readMultipartFileOrBase64(c, {
      defaultFilename: "attachment.bin",
      defaultMimeType: "application/octet-stream",
      missingBase64Message: "Invalid attachment upload payload",
      maxBytes: maxUploadBytes,
    });
    if (input.kind !== "json") {
      throw new InkadeError("VALIDATION_ERROR", "Invalid attachment upload payload");
    }
    const upload = parseJsonAttachmentUpload(input.json, input.bytes);
    const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
    if (idempotencyKey !== null) {
      const requestHash = computeRequestHash({
        id: upload.id ?? null,
        sha256: upload.sha256 ?? null,
        bytesSha256: sha256Hex(upload.bytes),
        byteSize: upload.bytes.byteLength,
        filename: upload.filename,
        mimeType: upload.mimeType,
        bindTarget: upload.bindTarget ?? null,
        extractedText: upload.extractedText ?? null,
      });
      const outcome = await services.idempotency.run({
        principal,
        scope: "upload_attachment",
        key: idempotencyKey,
        requestHash,
        serializeResponse: (value) => ({
          resourceId: value.attachment.id,
          downloadUrl: value.downloadUrl,
          binding: value.binding ?? null,
        }),
        create: async () => {
          const created = await services.attachment.uploadAttachment(
            principal,
            upload,
            c.get("execCtx"),
          );
          return { value: created, resourceId: created.attachment.id };
        },
      });
      if (outcome.replayed) {
        return await buildIdempotentReplayResponse(
          c,
          services,
          principal,
          outcome.replayResponse,
          upload.bindTarget,
        );
      }
      const created = outcome.value;
      if (!created) {
        throw new InkadeError(
          "CONFLICT",
          "Idempotency request completed but its resource is no longer available",
          { reason: "idempotency_resource_unavailable" },
        );
      }
      return contractJson(
        c,
        POST_ATTACHMENTS_UPLOAD_ENDPOINT,
        {
          attachment: created.attachment,
          downloadUrl: created.downloadUrl,
          ...(created.binding ? { binding: created.binding } : {}),
        },
        201,
      );
    }
    const result = await services.attachment.uploadAttachment(principal, upload, c.get("execCtx"));
    return contractJson(
      c,
      POST_ATTACHMENTS_UPLOAD_ENDPOINT,
      {
        attachment: result.attachment,
        downloadUrl: result.downloadUrl,
        ...(result.binding ? { binding: result.binding } : {}),
      },
      201,
    );
  });

  router.get(
    v1Subpath(GET_ATTACHMENT_ENDPOINT),
    validateContractParam(GET_ATTACHMENT_ENDPOINT, attachmentIdParamSchema),
    async (c) => {
      const principal = c.get("principal");
      const attachmentId = c.req.valid("param").id;
      try {
        const attachment = await services.attachment.getAttachment(principal, attachmentId);
        return contractJson(c, GET_ATTACHMENT_ENDPOINT, { attachment });
      } catch (err) {
        if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.Forbidden && !isUnrestrictedAdmin(principal)) {
          throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
        }
        throw err;
      }
    },
  );

  router.post(
    v1Subpath(POST_ATTACHMENT_BIND_ENDPOINT),
    validateContractParam(POST_ATTACHMENT_BIND_ENDPOINT, attachmentIdParamSchema),
    validateContractJson(POST_ATTACHMENT_BIND_ENDPOINT, bindEntityAttachmentInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const attachmentId = c.req.valid("param").id;
      const result = await services.commandPipeline.run(
        bindCommand,
        principal,
        { attachmentId, binding: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, POST_ATTACHMENT_BIND_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_ATTACHMENT_UNBIND_ENDPOINT),
    validateContractParam(POST_ATTACHMENT_UNBIND_ENDPOINT, attachmentIdParamSchema),
    validateContractJson(POST_ATTACHMENT_UNBIND_ENDPOINT, unbindEntityAttachmentInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const attachmentId = c.req.valid("param").id;
      const result = await services.commandPipeline.run(
        unbindCommand,
        principal,
        { attachmentId, binding: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, POST_ATTACHMENT_UNBIND_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT),
    validateContractParam(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT, attachmentIdParamSchema),
    validateContractJson(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT, attachmentExtractTextBodySchema),
    async (c) => {
      const principal = c.get("principal");
      const attachmentId = c.req.valid("param").id;
      const result = await services.commandPipeline.run(
        extractTextCommand,
        principal,
        { attachmentId, extractedText: c.req.valid("json").extractedText },
        c.get("execCtx"),
      );
      return contractJson(c, POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_ATTACHMENT_DOWNLOAD_ENDPOINT),
    validateContractParam(GET_ATTACHMENT_DOWNLOAD_ENDPOINT, attachmentIdParamSchema),
    async (c) => {
    const principal = c.get("principal");
    const attachmentId = c.req.valid("param").id;
    let resolved: Awaited<
      ReturnType<InkadeServices["attachment"]["resolveDownloadBlob"]>
    >;
    try {
      resolved = await services.attachment.resolveDownloadBlob(principal, attachmentId);
    } catch (err) {
      if (
        isInkadeError(err) &&
        err.code === INKADE_ERROR_CODES.byKey.NotFound &&
        err.details?.attachmentStatus === "uploading"
      ) {
        return c.json(
          {
            error: {
              code: err.code,
              message: err.message,
              details: err.details,
            },
          },
          404,
          {
            "x-inkade-attachment-status": "uploading",
            "cache-control": "no-store",
          },
        );
      }
      if (isInkadeError(err) && err.code === INKADE_ERROR_CODES.byKey.Forbidden && !isUnrestrictedAdmin(principal)) {
        throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
      }
      throw err;
    }
      return await buildAttachmentStreamResponse(c.req.header("range"), resolved);
    },
  );
}
