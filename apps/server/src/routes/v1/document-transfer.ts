import type { Hono } from "hono";
import {
  deduplicateTags,
  DOCX_MIME_TYPE,
  INKADE_EXPORT_RECEIPT_HEADERS,
  OBJECT_BLOB_ROLES,
} from "@inkade/core";
import {
  EXPORT_DOCUMENT_ENDPOINT,
  EXPORT_WORKSPACE_ZIP_ENDPOINT,
  IMPORT_DOCX_ENDPOINT,
} from "@inkade/core/contracts";
import {
  documentIdParamSchema,
  exportDocumentQuerySchema,
  importDocxJsonBodySchema,
  importDocxMultipartSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  parseContractJsonValue,
  v1Subpath,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import {
  buildDownloadHeaders,
  readMultipartFileOrBase64,
  safeParseMultipartFields,
} from "../http-io.ts";
import {
  readFixedLengthTempFileBody,
  toZeroCopyResponseBody,
} from "../../services/export/temp-file-stream.ts";

function buildDocxImportPayloadFromMultipart(params: {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly formData: FormData;
}) {
  const parsed = safeParseMultipartFields(
    importDocxMultipartSchema,
    {
      spaceId: params.formData.get("spaceId"),
      title: params.formData.get("title"),
      tags: params.formData.get("tags"),
      conflictPolicy: params.formData.get("conflictPolicy"),
    },
    "Invalid DOCX import multipart payload",
  );
  return {
    filename: params.filename,
    bytes: params.bytes,
    ...(parsed.spaceId !== undefined ? { spaceId: parsed.spaceId } : {}),
    ...(parsed.title !== undefined ? { title: parsed.title } : {}),
    ...(parsed.tags ? { tags: parsed.tags } : {}),
    ...(parsed.conflictPolicy !== undefined ? { conflictPolicy: parsed.conflictPolicy } : {}),
  };
}

export function registerDocumentTransferRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    v1Subpath(EXPORT_DOCUMENT_ENDPOINT),
    validateContractParam(EXPORT_DOCUMENT_ENDPOINT, documentIdParamSchema),
    validateContractQuery(EXPORT_DOCUMENT_ENDPOINT, exportDocumentQuerySchema),
    async (c) => {
      const { format } = c.req.valid("query");
      const docId = c.req.valid("param").id;
      if (format === "docx") {
        const { filename, bytes } = await services.export.exportDocumentDocx(
          c.get("principal"),
          docId,
          c.get("execCtx"),
        );
        return new Response(toZeroCopyResponseBody(bytes), {
          status: 200,
          headers: buildDownloadHeaders({
            filename,
            mimeType: DOCX_MIME_TYPE,
            byteLength: bytes.byteLength,
            disposition: OBJECT_BLOB_ROLES.byKey.Attachment,
            fallbackFilename: "document.docx",
          }),
        });
      }
      const { filename, markdown } = await services.export.exportDocumentMarkdown(
        c.get("principal"),
        docId,
        c.get("execCtx"),
      );
      return new Response(markdown, {
        status: 200,
        headers: buildDownloadHeaders({
          filename,
          mimeType: "text/markdown; charset=utf-8",
          disposition: OBJECT_BLOB_ROLES.byKey.Attachment,
          fallbackFilename: "document.md",
        }),
      });
    },
  );

  router.post(v1Subpath(IMPORT_DOCX_ENDPOINT), async (c) => {
    const principal = c.get("principal");
    const upload = await readMultipartFileOrBase64(c, {
      defaultFilename: "document.docx",
      defaultMimeType: DOCX_MIME_TYPE,
      missingBase64Message: "contentBase64 or multipart file is required",
    });
    const payload =
      upload.kind === "multipart"
        ? buildDocxImportPayloadFromMultipart({
            filename: upload.file.filename,
            bytes: upload.file.bytes,
            formData: upload.formData,
          })
        : (() => {
            const parsed = parseContractJsonValue(
              IMPORT_DOCX_ENDPOINT,
              importDocxJsonBodySchema,
              upload.json,
              "Invalid DOCX import payload",
            );
            const tags = parsed.tags ? deduplicateTags(parsed.tags) : undefined;
            const filename = parsed.filename?.trim();
            const title = parsed.title?.trim();
            return {
              filename: filename || "document.docx",
              bytes: upload.bytes,
              ...(parsed.spaceId !== undefined ? { spaceId: parsed.spaceId } : {}),
              ...(title ? { title } : {}),
              ...(tags && tags.length > 0 ? { tags } : {}),
              ...(parsed.conflictPolicy !== undefined
                ? { conflictPolicy: parsed.conflictPolicy }
                : {}),
            };
          })();
    const result = await services.importHub.importSingleDocx(principal, payload, c.get("execCtx"));
    return contractJson(c, IMPORT_DOCX_ENDPOINT, result, 201);
  });

  router.get(v1Subpath(EXPORT_WORKSPACE_ZIP_ENDPOINT), async (c) => {
    const signal = c.req.raw.signal;
    if (signal.aborted) {
      return new Response(null, { status: 499 });
    }
    const isHead = c.req.method.toUpperCase() === "HEAD";
    const result = await services.export.exportWorkspaceZipToFile(
      c.get("principal"),
      c.get("execCtx"),
      { recordAudit: !isHead },
    );
    if (signal.aborted) {
      await result.cleanup();
      return new Response(null, { status: 499 });
    }
    const headers = buildDownloadHeaders({
      filename: result.filename,
      mimeType: "application/zip",
      byteLength: result.byteLength,
      disposition: OBJECT_BLOB_ROLES.byKey.Attachment,
      fallbackFilename: "workspace-export.zip",
      extraHeaders: {
        "X-Inkade-Export-Completeness": result.completeness,
        "X-Inkade-Export-Attachments-Count": String(result.attachmentsCount),
        "X-Inkade-Export-Missing-Attachments-Count": String(result.missingAttachmentsCount),
        "X-Inkade-Export-Documents-Count": String(result.documentCount),
        "Access-Control-Expose-Headers": INKADE_EXPORT_RECEIPT_HEADERS.values.join(", "),
      },
    });
    if (isHead) {
      // Hono dispatches HEAD to GET handlers and drops the body without calling stream.cancel();
      // clean up the temp ZIP immediately instead of opening an unconsumed stream.
      // Use `c.newResponse` so `#preparedHeaders` (e.g. `X-Request-Id`) are preserved.
      try {
        return c.newResponse(null, 200, headers);
      } finally {
        await result.cleanup();
      }
    }
    if (signal.aborted) {
      await result.cleanup();
      return new Response(null, { status: 499 });
    }
    try {
      const body = await readFixedLengthTempFileBody(
        result.filePath,
        result.byteLength,
        () => result.cleanup(),
        signal,
      );
      return c.newResponse(body, 200, headers);
    } catch (err) {
      await result.cleanup();
      throw err;
    }
  });
}
