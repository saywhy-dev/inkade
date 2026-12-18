import type { Hono } from "hono";
import {
  asSpaceId,
  deduplicateTags,
  DOCX_MIME_TYPE,
  INKADE_EXPORT_RECEIPT_HEADERS,
} from "@inkade/core";
import {
  EXPORT_DOCUMENT_ENDPOINT,
  EXPORT_WORKSPACE_ZIP_ENDPOINT,
  IMPORT_DOCX_ENDPOINT,
} from "@inkade/core/contracts";
import {
  documentIdParamSchema,
  exportDocumentQuerySchema,
  importConflictPolicySchema,
  importDocxJsonBodySchema,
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
  multipartTagsFieldSchema,
  readMultipartFileOrBase64,
} from "../http-io.ts";

function buildDocxImportPayloadFromFields(params: {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly spaceIdRaw: unknown;
  readonly titleRaw: unknown;
  readonly tags: string[] | undefined;
  readonly conflictRaw: unknown;
}) {
  const conflictPolicy =
    typeof params.conflictRaw === "string" && params.conflictRaw.trim()
      ? importConflictPolicySchema.parse(params.conflictRaw.trim())
      : undefined;

  return {
    filename: params.filename,
    bytes: params.bytes,
    ...(typeof params.spaceIdRaw === "string" && params.spaceIdRaw.trim()
      ? { spaceId: asSpaceId(params.spaceIdRaw.trim()) }
      : {}),
    ...(typeof params.titleRaw === "string" && params.titleRaw.trim()
      ? { title: params.titleRaw.trim() }
      : {}),
    ...(params.tags && params.tags.length > 0 ? { tags: params.tags } : {}),
    ...(conflictPolicy ? { conflictPolicy } : {}),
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
        const body = new Uint8Array(bytes.byteLength);
        body.set(bytes);
        return new Response(body, {
          status: 200,
          headers: buildDownloadHeaders({
            filename,
            mimeType: DOCX_MIME_TYPE,
            byteLength: bytes.byteLength,
            disposition: "attachment",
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
          disposition: "attachment",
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
        ? buildDocxImportPayloadFromFields({
            filename: upload.file.filename,
            bytes: upload.file.bytes,
            spaceIdRaw: upload.formData.get("spaceId") ?? upload.formData.get("targetSpaceId"),
            titleRaw: upload.formData.get("title"),
            tags: multipartTagsFieldSchema.parse(upload.formData.get("tags")),
            conflictRaw: upload.formData.get("conflictPolicy"),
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
              filename: filename && filename.length > 0 ? filename : "document.docx",
              bytes: upload.bytes,
              ...(parsed.spaceId !== undefined ? { spaceId: parsed.spaceId } : {}),
              ...(title && title.length > 0 ? { title } : {}),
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
    const result = await services.export.exportWorkspaceZip(
      c.get("principal"),
      c.get("execCtx"),
    );
    const body = new Uint8Array(result.bytes.byteLength);
    body.set(result.bytes);
    return new Response(body, {
      status: 200,
      headers: buildDownloadHeaders({
        filename: result.filename,
        mimeType: "application/zip",
        byteLength: result.bytes.byteLength,
        disposition: "attachment",
        fallbackFilename: "workspace-export.zip",
        extraHeaders: {
          "X-Inkade-Export-Completeness": result.completeness,
          "X-Inkade-Export-Attachments-Count": String(result.attachmentsCount),
          "X-Inkade-Export-Missing-Attachments-Count": String(result.missingAttachmentsCount),
          "X-Inkade-Export-Documents-Count": String(result.documentCount),
          "Access-Control-Expose-Headers": INKADE_EXPORT_RECEIPT_HEADERS.join(", "),
        },
      }),
    });
  });
}
