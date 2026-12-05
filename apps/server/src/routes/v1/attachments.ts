import type { Hono } from "hono";
import { asAttachmentId, asDocumentId, InkadeError } from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import {
  attachmentExtractTextBodySchema,
  attachmentJsonBodySchema,
  listAttachmentsQuerySchema,
} from "./schemas.ts";

const SAFE_INLINE_ATTACHMENT_MIMES = new Set([
  "image/png",
  "image/jpeg",
  "image/jpg",
  "image/gif",
  "image/webp",
  "image/avif",
  "application/pdf",
]);

async function parseMultipartAttachmentUpload(formData: FormData) {
  const fileEntry = formData.get("file");
  if (!(fileEntry instanceof Blob)) {
    throw new InkadeError("VALIDATION_ERROR", 'Multipart field "file" is required');
  }
  const docIdRaw = formData.get("documentId");
  const filenameRaw = formData.get("filename");
  const mimeTypeRaw = formData.get("mimeType");
  const extractedTextRaw = formData.get("extractedText");
  const filename =
    typeof filenameRaw === "string" && filenameRaw.trim()
      ? filenameRaw
      : fileEntry instanceof File && fileEntry.name
        ? fileEntry.name
        : "attachment.bin";
  const mimeType =
    typeof mimeTypeRaw === "string" && mimeTypeRaw.trim()
      ? mimeTypeRaw
      : fileEntry.type || "application/octet-stream";
  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  return {
    documentId:
      typeof docIdRaw === "string" && docIdRaw.trim() ? asDocumentId(docIdRaw.trim()) : null,
    filename,
    mimeType,
    bytes,
    ...(typeof extractedTextRaw === "string" && extractedTextRaw.trim()
      ? { extractedText: extractedTextRaw.trim() }
      : {}),
  };
}

function parseJsonAttachmentUpload(rawJson: unknown) {
  const parsed = attachmentJsonBodySchema.safeParse(rawJson);
  if (!parsed.success) {
    throw new InkadeError("VALIDATION_ERROR", "Invalid attachment upload payload", {
      issues: parsed.error.issues,
    });
  }
  const buffer = Buffer.from(parsed.data.contentBase64, "base64");
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  return {
    documentId: parsed.data.documentId ?? null,
    filename: parsed.data.filename,
    mimeType: parsed.data.mimeType,
    bytes,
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
    const contentType = c.req.header("content-type") ?? "";
    const principal = c.get("principal");
    const upload = contentType.includes("multipart/form-data")
      ? await parseMultipartAttachmentUpload(await c.req.formData())
      : parseJsonAttachmentUpload(await c.req.json().catch(() => null));
    const result = await services.attachment.uploadAttachment(principal, upload);
    return c.json(result, 201);
  });

  router.get("/attachments/:id", async (c) => {
    const attachment = await services.attachment.getAttachment(
      c.get("principal"),
      asAttachmentId(c.req.param("id")),
    );
    return c.json({ attachment });
  });

  router.post(
    "/attachments/:id/extract-text",
    zValidate("json", attachmentExtractTextBodySchema),
    async (c) => {
      const attachment = await services.attachment.setAttachmentExtractedText(
        c.get("principal"),
        asAttachmentId(c.req.param("id")),
        c.req.valid("json").extractedText,
      );
      return c.json({ attachment });
    },
  );

  router.get("/attachments/:id/download", async (c) => {
    const { attachment, bytes } = await services.attachment.downloadAttachment(
      c.get("principal"),
      asAttachmentId(c.req.param("id")),
    );
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    const normalizedMime = attachment.mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
    const isSafeInline =
      SAFE_INLINE_ATTACHMENT_MIMES.has(normalizedMime) ||
      normalizedMime.startsWith("audio/") ||
      normalizedMime.startsWith("video/");
    const disposition = isSafeInline ? "inline" : "attachment";
    const rawName = attachment.filename.replace(/[\r\n"]/g, "") || "attachment.bin";
    const asciiFallback = rawName.replace(/[^\x20-\x7e]/g, "_") || "attachment.bin";
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": attachment.mimeType || "application/octet-stream",
        "content-length": String(attachment.byteSize),
        "content-disposition": `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(rawName)}`,
        "x-content-type-options": "nosniff",
        "content-security-policy": "default-src 'none'; sandbox",
      },
    });
  });
}
