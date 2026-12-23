import type { Hono } from "hono";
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
  isUnrestrictedAdmin,
  rethrowAsResourceNotFound,
} from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  buildDownloadHeaders,
  parseByteRangeHeader,
  readMultipartFileOrBase64,
  safeParseMultipartFields,
  type DownloadDisposition,
} from "../http-io.ts";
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
  const isSafeInline =
    SAFE_INLINE_ATTACHMENT_MIMES.has(normalizedMime) ||
    normalizedMime.startsWith("audio/") ||
    normalizedMime.startsWith("video/");
  const disposition = options?.disposition ?? (isSafeInline ? "inline" : "attachment");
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

  // Dual-mode upload: JSON payloads bind via `parseContractJsonValue` inside `parseJsonAttachmentUpload`;
  // `multipart/form-data` uploads read streamed FormData fields outside single-branch `validateContractJson`.
  router.post(v1Subpath(POST_ATTACHMENTS_UPLOAD_ENDPOINT), async (c) => {
    const principal = c.get("principal");
    const contentType = c.req.header("content-type") ?? "";
    const maxUploadBytes = contentType.includes("multipart/form-data")
      ? MAX_ATTACHMENT_BYTES + 1024 * 1024
      : Math.ceil((MAX_ATTACHMENT_BYTES * 4) / 3) + 1024 * 1024;
    const input = await readMultipartFileOrBase64(c, {
      defaultFilename: "attachment.bin",
      defaultMimeType: "application/octet-stream",
      missingBase64Message: "Invalid attachment upload payload",
      maxBytes: maxUploadBytes,
    });
    const upload =
      input.kind === "multipart"
        ? (() => {
            const parsed = safeParseMultipartFields(
              attachmentUploadMultipartSchema,
              {
                id: input.formData.get("id"),
                sha256: input.formData.get("sha256"),
                entityType: input.formData.get("entityType"),
                entityId: input.formData.get("entityId"),
                role: input.formData.get("role"),
                documentId: input.formData.get("documentId"),
                extractedText: input.formData.get("extractedText"),
              },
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
              filename: input.file.filename,
              mimeType: input.file.mimeType,
              bytes: input.file.bytes,
              ...(parsed.extractedText !== undefined
                ? { extractedText: parsed.extractedText }
                : {}),
            };
          })()
        : parseJsonAttachmentUpload(input.json, input.bytes);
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
        const stored = isPlainRecord(outcome.replayResponse) ? outcome.replayResponse : null;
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
        let replayBinding = stored
          ? parseStoredAttachmentBinding(stored["binding"])
          : undefined;
        const uploadBindTarget = upload.bindTarget;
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
        rethrowAsResourceNotFound(err, `Attachment "${attachmentId}" not found`);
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
      try {
        const result = await services.commandPipeline.run(
          bindCommand,
          principal,
          { attachmentId, binding: c.req.valid("json") },
          c.get("execCtx"),
        );
        return contractJson(c, POST_ATTACHMENT_BIND_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Attachment "${attachmentId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(POST_ATTACHMENT_UNBIND_ENDPOINT),
    validateContractParam(POST_ATTACHMENT_UNBIND_ENDPOINT, attachmentIdParamSchema),
    validateContractJson(POST_ATTACHMENT_UNBIND_ENDPOINT, unbindEntityAttachmentInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const attachmentId = c.req.valid("param").id;
      try {
        const result = await services.commandPipeline.run(
          unbindCommand,
          principal,
          { attachmentId, binding: c.req.valid("json") },
          c.get("execCtx"),
        );
        return contractJson(c, POST_ATTACHMENT_UNBIND_ENDPOINT, result);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Attachment "${attachmentId}" not found`);
      }
    },
  );

  router.post(
    v1Subpath(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT),
    validateContractParam(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT, attachmentIdParamSchema),
    validateContractJson(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT, attachmentExtractTextBodySchema),
    async (c) => {
      const principal = c.get("principal");
      const attachmentId = c.req.valid("param").id;
      try {
        const result = await services.commandPipeline.run(
          extractTextCommand,
          principal,
          { attachmentId, extractedText: c.req.valid("json").extractedText },
          c.get("execCtx"),
        );
        return contractJson(c, POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT, result);
      } catch (err) {
        // An attachment whose parent document is hidden or trashed is already a NOT_FOUND from the
        // service; visible-but-insufficient permissions keep their 403 denial.
        rethrowAsResourceNotFound(err, `Attachment "${attachmentId}" not found`);
      }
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
      rethrowAsResourceNotFound(err, `Attachment "${attachmentId}" not found`);
    }
      return await buildAttachmentStreamResponse(c.req.header("range"), resolved);
    },
  );
}
