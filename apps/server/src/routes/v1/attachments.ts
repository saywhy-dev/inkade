import type { Hono } from "hono";
import {
  attachmentExtractTextBodySchema,
  attachmentIdParamSchema,
  attachmentJsonBodySchema,
  documentIdSchema,
  InkadeError,
  listAttachmentsQuerySchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  buildDownloadHeaders,
  decodeBase64Payload,
  readMultipartFileOrBase64,
} from "../http-io.ts";
import { zValidate } from "../validation.ts";

const SAFE_INLINE_ATTACHMENT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
]);

function parseJsonAttachmentUpload(rawJson: unknown) {
  const parsed = attachmentJsonBodySchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid attachment upload payload", {
      issues: parsed.error.issues,
    });
  }
  return {
    documentId: parsed.data.documentId ?? null,
    filename: parsed.data.filename,
    mimeType: parsed.data.mimeType,
    bytes: decodeBase64Payload(parsed.data.contentBase64),
    ...(parsed.data.extractedText ? { extractedText: parsed.data.extractedText } : {}),
  };
}

export function registerAttachmentRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/attachments", zValidate("query", listAttachmentsQuerySchema), async (c) => {
    const items = await services.attachment.listAttachments(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json({ attachments: items });
  });

  router.post("/attachments/cleanup-orphans", async (c) => {
    const result = await services.attachment.cleanupOrphans(c.get("principal"));
    return c.json(result);
  });

  router.post("/attachments", async (c) => {
    const principal = c.get("principal");
    const input = await readMultipartFileOrBase64(c, {
      defaultFilename: "attachment.bin",
      defaultMimeType: "application/octet-stream",
      missingBase64Message: "Invalid attachment upload payload",
    });
    const upload =
      input.kind === "multipart"
        ? (() => {
            const docIdRaw = input.formData.get("documentId");
            const extractedTextRaw = input.formData.get("extractedText");
            let parsedDocumentId: ReturnType<typeof documentIdSchema.parse> | null = null;
            if (typeof docIdRaw === "string" && docIdRaw.trim()) {
              const parsed = documentIdSchema.safeParse(docIdRaw.trim());
              if (!parsed.success) {
                throw new InkadeError("VALIDATION_ERROR", "Invalid documentId format", {
                  issues: parsed.error.issues,
                });
              }
              parsedDocumentId = parsed.data;
            }
            return {
              documentId: parsedDocumentId,
              filename: input.file.filename,
              mimeType: input.file.mimeType,
              bytes: input.file.bytes,
              ...(typeof extractedTextRaw === "string" && extractedTextRaw.trim()
                ? { extractedText: extractedTextRaw.trim() }
                : {}),
            };
          })()
        : parseJsonAttachmentUpload(input.json);
    const result = await services.attachment.uploadAttachment(principal, upload);
    return c.json(result, 201);
  });

  router.get("/attachments/:id", zValidate("param", attachmentIdParamSchema), async (c) => {
    const attachment = await services.attachment.getAttachment(
      c.get("principal"),
      c.req.valid("param").id,
    );
    return c.json({ attachment });
  });

  router.post(
    "/attachments/:id/extract-text",
    zValidate("param", attachmentIdParamSchema),
    zValidate("json", attachmentExtractTextBodySchema),
    async (c) => {
      const attachment = await services.attachment.setAttachmentExtractedText(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json").extractedText,
      );
      return c.json({ attachment });
    },
  );

  router.get("/attachments/:id/download", zValidate("param", attachmentIdParamSchema), async (c) => {
    const { attachment, bytes } = await services.attachment.downloadAttachment(
      c.get("principal"),
      c.req.valid("param").id,
    );
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    const normalizedMime = attachment.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    const isSafeInline =
      SAFE_INLINE_ATTACHMENT_MIMES.has(normalizedMime) ||
      normalizedMime.startsWith("audio/") ||
      normalizedMime.startsWith("video/");
    const disposition = isSafeInline ? "inline" : "attachment";
    return new Response(body, {
      status: 200,
      headers: buildDownloadHeaders({
        filename: attachment.filename,
        mimeType: attachment.mimeType || "application/octet-stream",
        byteLength: attachment.byteSize,
        disposition,
        fallbackFilename: "attachment.bin",
        extraHeaders: {
          "x-content-type-options": "nosniff",
          "content-security-policy": "default-src 'none'; sandbox",
        },
      }),
    });
  });
}
