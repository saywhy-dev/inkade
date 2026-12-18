import type { Hono } from "hono";
import {
  attachmentExtractTextBodySchema,
  attachmentIdParamSchema,
  type BindEntityAttachmentInput,
  bindEntityAttachmentInputSchema,
  cleanupOrphansBodySchema,
  documentIdSchema,
  entityAttachmentRoleSchema,
  InkadeError,
  isInkadeError,
  listAttachmentsQuerySchema,
  openEntityTypeSchema,
  unbindEntityAttachmentInputSchema,
  type AttachmentId,
} from "@inkade/core";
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
import { attachmentUploadJsonBodySchema } from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import {
  isUnrestrictedAdmin,
  rethrowAsResourceNotFound,
} from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  buildDownloadHeaders,
  decodeBase64Payload,
  parseByteRangeHeader,
  readMultipartFileOrBase64,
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
import { restWriteCommand } from "./write-command.ts";

const SAFE_INLINE_ATTACHMENT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
]);

function parseOptionalAttachmentId(raw: unknown): AttachmentId | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new InkadeError("VALIDATION_ERROR", "Invalid attachment id format");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment id cannot be empty");
  }
  return trimmed as AttachmentId;
}

function parseOptionalSha256(raw: unknown): string | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "string") {
    throw new InkadeError("VALIDATION_ERROR", "Invalid attachment sha256 format");
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    throw new InkadeError("VALIDATION_ERROR", "Attachment sha256 cannot be empty");
  }
  return trimmed;
}

function resolveUploadBindTarget(input: {
  readonly entityType?: unknown;
  readonly entityId?: unknown;
  readonly role?: unknown;
  readonly documentId?: unknown;
}): BindEntityAttachmentInput | undefined {
  if (input.role !== undefined && input.role !== null && typeof input.role !== "string") {
    throw new InkadeError("VALIDATION_ERROR", "Invalid entity attachment role");
  }
  const roleTrimmed = typeof input.role === "string" ? input.role.trim() : "";
  const parsedRole = roleTrimmed ? entityAttachmentRoleSchema.safeParse(roleTrimmed) : null;
  if (parsedRole && !parsedRole.success) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid entity attachment role", {
      issues: parsedRole.error.issues,
    });
  }
  const role = parsedRole?.data;
  if (input.entityType !== undefined || input.entityId !== undefined) {
    const parsedTarget = bindEntityAttachmentInputSchema.safeParse({
      entityType: input.entityType,
      entityId: input.entityId,
      ...(role !== undefined ? { role } : {}),
    });
    if (!parsedTarget.success) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid attachment bindTarget payload", {
        issues: parsedTarget.error.issues,
      });
    }
    return parsedTarget.data;
  }
  if (typeof input.documentId === "string" && input.documentId.trim()) {
    const parsedDocId = documentIdSchema.safeParse(input.documentId.trim());
    if (!parsedDocId.success) {
      throw new InkadeError("VALIDATION_ERROR", "Invalid documentId format", {
        issues: parsedDocId.error.issues,
      });
    }
    return {
      entityType: "document",
      entityId: parsedDocId.data,
      role: role ?? "inline",
    };
  }
  return undefined;
}

function parseJsonAttachmentUpload(rawJson: unknown) {
  let parsed: ReturnType<typeof attachmentUploadJsonBodySchema.parse>;
  try {
    parsed = parseContractJsonValue(
      POST_ATTACHMENTS_UPLOAD_ENDPOINT,
      attachmentUploadJsonBodySchema,
      rawJson,
      "Invalid attachment upload payload",
    );
  } catch (err) {
    // Preserve array `issues[].path` (e.g. `["id"]`, `["sha256"]`) expected by existing
    // attachment parity tests while binding the JSON schema to `POST_ATTACHMENTS_UPLOAD_ENDPOINT`.
    if (
      isInkadeError(err) &&
      err.code === "VALIDATION_ERROR" &&
      Array.isArray(err.details?.issues)
    ) {
      const rawIssues = err.details.issues as readonly unknown[];
      throw new InkadeError("VALIDATION_ERROR", err.message, {
        ...err.details,
        issues: rawIssues.map((issue: unknown): unknown => {
          if (typeof issue === "object" && issue !== null && "path" in issue) {
            const record = issue as Record<string, unknown>;
            const rawPath = record.path;
            if (typeof rawPath === "string") {
              return {
                ...record,
                path: rawPath.length > 0 ? rawPath.split(".") : [],
              };
            }
          }
          return issue;
        }),
      });
    }
    throw err;
  }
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
    bytes: decodeBase64Payload(parsed.contentBase64),
    ...(parsed.extractedText ? { extractedText: parsed.extractedText } : {}),
  };
}

export function buildAttachmentStreamResponse(
  rangeHeader: string | undefined,
  resolved: { readonly attachment: { readonly filename: string; readonly mimeType: string }; readonly blobPath: string },
  options?: { readonly cacheControl?: string | undefined },
): Response {
  const { attachment, blobPath } = resolved;
  const file = Bun.file(blobPath);
  const totalBytes = file.size;
  const normalizedMime = attachment.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  const isSafeInline =
    SAFE_INLINE_ATTACHMENT_MIMES.has(normalizedMime) ||
    normalizedMime.startsWith("audio/") ||
    normalizedMime.startsWith("video/");
  const disposition = isSafeInline ? "inline" : "attachment";
  const sharedHeaders: Record<string, string> = {
    "accept-ranges": "bytes",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
    ...(options?.cacheControl ? { "cache-control": options.cacheControl } : {}),
  };
  const range = parseByteRangeHeader(rangeHeader, totalBytes);
  if (range) {
    const sliceLength = range.end - range.start + 1;
    // `.stream()` keeps Bun from re-applying the request Range to a file-backed body; the
    // slice itself is lazy, so only the requested bytes are ever read.
    return new Response(file.slice(range.start, range.end + 1).stream(), {
      status: 206,
      headers: buildDownloadHeaders({
        filename: attachment.filename,
        mimeType: attachment.mimeType || "application/octet-stream",
        byteLength: sliceLength,
        disposition,
        fallbackFilename: "attachment.bin",
        extraHeaders: {
          ...sharedHeaders,
          "content-range": `bytes ${range.start}-${range.end}/${totalBytes}`,
        },
      }),
    });
  }
  return new Response(file.stream(), {
    status: 200,
    headers: buildDownloadHeaders({
      filename: attachment.filename,
      mimeType: attachment.mimeType || "application/octet-stream",
      byteLength: totalBytes,
      disposition,
      fallbackFilename: "attachment.bin",
      extraHeaders: sharedHeaders,
    }),
  });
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
    const input = await readMultipartFileOrBase64(c, {
      defaultFilename: "attachment.bin",
      defaultMimeType: "application/octet-stream",
      missingBase64Message: "Invalid attachment upload payload",
    });
    const upload =
      input.kind === "multipart"
        ? (() => {
            const idRaw = input.formData.get("id");
            const sha256Raw = input.formData.get("sha256");
            const docIdRaw = input.formData.get("documentId");
            const entityTypeRaw = input.formData.get("entityType");
            const entityIdRaw = input.formData.get("entityId");
            const roleRaw = input.formData.get("role");
            const extractedTextRaw = input.formData.get("extractedText");
            const parsedId =
              idRaw !== null && typeof idRaw === "string" && !idRaw.trim()
                ? undefined
                : parseOptionalAttachmentId(idRaw ?? undefined);
            const parsedSha256 =
              sha256Raw !== null && typeof sha256Raw === "string" && !sha256Raw.trim()
                ? undefined
                : parseOptionalSha256(sha256Raw ?? undefined);
            const entityTypeVal =
              typeof entityTypeRaw === "string" && entityTypeRaw.trim()
                ? openEntityTypeSchema.parse(entityTypeRaw.trim())
                : undefined;
            const bindTarget = resolveUploadBindTarget({
              ...(entityTypeVal !== undefined ? { entityType: entityTypeVal } : {}),
              ...(typeof entityIdRaw === "string" && entityIdRaw.trim()
                ? { entityId: entityIdRaw.trim() }
                : {}),
              ...(typeof roleRaw === "string" && roleRaw.trim()
                ? { role: roleRaw.trim() }
                : {}),
              ...(typeof docIdRaw === "string" && docIdRaw.trim()
                ? { documentId: docIdRaw.trim() }
                : {}),
            });
            return {
              ...(parsedId !== undefined ? { id: parsedId } : {}),
              ...(parsedSha256 !== undefined ? { sha256: parsedSha256 } : {}),
              ...(bindTarget !== undefined ? { bindTarget } : {}),
              filename: input.file.filename,
              mimeType: input.file.mimeType,
              bytes: input.file.bytes,
              ...(typeof extractedTextRaw === "string" && extractedTextRaw.trim()
                ? { extractedText: extractedTextRaw.trim() }
                : {}),
            };
          })()
        : parseJsonAttachmentUpload(input.json);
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
        if (isInkadeError(err) && err.code === "FORBIDDEN" && !isUnrestrictedAdmin(principal)) {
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
        err.code === "NOT_FOUND" &&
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
      if (isInkadeError(err) && err.code === "FORBIDDEN" && !isUnrestrictedAdmin(principal)) {
        throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`);
      }
      rethrowAsResourceNotFound(err, `Attachment "${attachmentId}" not found`);
    }
      return buildAttachmentStreamResponse(c.req.header("range"), resolved);
    },
  );
}
