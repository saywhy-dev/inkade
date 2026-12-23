import type { Hono } from "hono";
import {
  createPdfAnnotationInputSchema,
  documentAssetParamSchema,
  documentIdParamSchema,
  pdfAnnotationParamSchema,
  pdfDistillPageInputSchema,
  updatePdfAnnotationInputSchema,
  OBJECT_BLOB_ROLES,
} from "@inkade/core";
import {
  DELETE_PDF_ASSET_ANNOTATION_ENDPOINT,
  GET_DOCUMENT_PDF_ASSET_ENDPOINT,
  GET_PDF_ASSETS_ENDPOINT,
  GET_PDF_ASSET_ENDPOINT,
  GET_PDF_ASSET_FILE_ENDPOINT,
  PATCH_PDF_ASSET_ANNOTATION_ENDPOINT,
  POST_PDF_ASSET_ANNOTATION_ENDPOINT,
  POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT,
  POST_PDF_UPLOAD_ENDPOINT,
} from "@inkade/core/contracts";
import {
  pdfUploadJsonBodySchema,
  pdfUploadMultipartSchema,
} from "@inkade/core/validators";
import type { InkadeServices } from "../../services/index.ts";
import { MAX_PDF_BYTES } from "../../services/blob/blob-limits.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  readMultipartFileOrBase64,
  safeParseMultipartFields,
  type MultipartOrBase64Result,
} from "../http-io.ts";
import { buildAttachmentStreamResponse } from "./attachments.ts";
import {
  contractJson,
  parseContractJsonValue,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";

/** Exactly what `uploadPdfWorkspace` consumes; never the enclosing FormData or raw JSON body. */
type PdfUploadServiceInput = Parameters<InkadeServices["pdf"]["uploadPdfWorkspace"]>[1];

/**
 * Narrows the two upload modes to the service input in one frame. The multipart `FormData` and the
 * parsed JSON body (which carries the ~67 MiB `contentBase64` string beside the decoded bytes)
 * become unreachable as soon as this returns, so only the bytes themselves are still pinned while
 * the route awaits the bounded worker wait.
 */
function projectPdfUploadBody(upload: MultipartOrBase64Result): PdfUploadServiceInput {
  if (upload.kind === "multipart") {
    const fd = upload.formData;
    const meta = safeParseMultipartFields(
      pdfUploadMultipartSchema,
      {
        spaceId: fd.get("spaceId"),
        title: fd.get("title"),
        documentId: fd.get("documentId"),
        tags: fd.get("tags"),
      },
      "Invalid PDF upload multipart fields",
    );
    return {
      filename: upload.file.filename,
      mimeType: upload.file.mimeType,
      bytes: upload.file.bytes,
      ...(meta.spaceId !== undefined ? { spaceId: meta.spaceId } : {}),
      ...(meta.title !== undefined ? { title: meta.title } : {}),
      ...(meta.documentId !== undefined ? { documentId: meta.documentId } : {}),
      ...(meta.tags ? { tags: meta.tags } : {}),
    };
  }

  const parsed = parseContractJsonValue(
    POST_PDF_UPLOAD_ENDPOINT,
    pdfUploadJsonBodySchema,
    upload.json,
    "Invalid PDF upload payload",
  );
  const filename = parsed.filename && parsed.filename.length > 0 ? parsed.filename : "document.pdf";
  const title = parsed.title && parsed.title.trim().length > 0 ? parsed.title : undefined;
  return {
    filename,
    bytes: upload.bytes,
    ...(parsed.spaceId !== undefined ? { spaceId: parsed.spaceId } : {}),
    ...(title !== undefined ? { title } : {}),
    ...(parsed.documentId !== undefined ? { documentId: parsed.documentId } : {}),
    ...(parsed.tags && parsed.tags.length > 0 ? { tags: parsed.tags } : {}),
  };
}

export function registerPdfRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(v1Subpath(GET_PDF_ASSETS_ENDPOINT), async (c) => {
    const assets = await services.pdf.listPdfAssets(c.get("principal"));
    return contractJson(c, GET_PDF_ASSETS_ENDPOINT, { assets });
  });

  router.post(v1Subpath(POST_PDF_UPLOAD_ENDPOINT), async (c) => {
    const principal = c.get("principal");
    const contentType = c.req.header("content-type") ?? "";
    const maxUploadBytes = contentType.includes("multipart/form-data")
      ? MAX_PDF_BYTES + 1024 * 1024
      : Math.ceil((MAX_PDF_BYTES * 4) / 3) + 1024 * 1024;
    // Dual-mode upload: `multipart/form-data` parses FormData fields outside single-branch
    // `validateContractJson`, JSON payloads bind to `POST_PDF_UPLOAD_ENDPOINT`.
    const body = projectPdfUploadBody(
      await readMultipartFileOrBase64(c, {
        defaultFilename: "document.pdf",
        defaultMimeType: "application/pdf",
        missingBase64Message: "contentBase64 or multipart file is required",
        maxBytes: maxUploadBytes,
      }),
    );
    const result = await services.pdf.uploadPdfWorkspace(principal, body, c.get("execCtx"));
    return contractJson(c, POST_PDF_UPLOAD_ENDPOINT, result, 201);
  });

  router.get(
    v1Subpath(GET_DOCUMENT_PDF_ASSET_ENDPOINT),
    validateContractParam(GET_DOCUMENT_PDF_ASSET_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const asset = await services.pdf.getPdfAssetByDocumentId(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, GET_DOCUMENT_PDF_ASSET_ENDPOINT, { asset });
    },
  );

  router.get(
    v1Subpath(GET_PDF_ASSET_ENDPOINT),
    validateContractParam(GET_PDF_ASSET_ENDPOINT, documentAssetParamSchema),
    async (c) => {
      const asset = await services.pdf.getPdfAssetById(
        c.get("principal"),
        c.req.valid("param").assetId,
      );
      return contractJson(c, GET_PDF_ASSET_ENDPOINT, { asset });
    },
  );

  router.get(
    v1Subpath(GET_PDF_ASSET_FILE_ENDPOINT),
    validateContractParam(GET_PDF_ASSET_FILE_ENDPOINT, documentAssetParamSchema),
    async (c) => {
      const { asset, resolved } = await services.pdf.resolvePdfAssetFile(
        c.get("principal"),
        c.req.valid("param").assetId,
      );
      return await buildAttachmentStreamResponse(c.req.header("range"), resolved, {
        disposition: OBJECT_BLOB_ROLES.byKey.Inline,
        mimeType: "application/pdf",
        filename: asset.filename ?? "document.pdf",
        fallbackFilename: "document.pdf",
      });
    },
  );

  router.post(
    v1Subpath(POST_PDF_ASSET_ANNOTATION_ENDPOINT),
    validateContractParam(POST_PDF_ASSET_ANNOTATION_ENDPOINT, documentAssetParamSchema),
    validateContractJson(POST_PDF_ASSET_ANNOTATION_ENDPOINT, createPdfAnnotationInputSchema),
    async (c) => {
      const result = await services.pdf.createAnnotation(
        c.get("principal"),
        c.req.valid("param").assetId,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_PDF_ASSET_ANNOTATION_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_PDF_ASSET_ANNOTATION_ENDPOINT),
    validateContractParam(PATCH_PDF_ASSET_ANNOTATION_ENDPOINT, pdfAnnotationParamSchema),
    validateContractJson(PATCH_PDF_ASSET_ANNOTATION_ENDPOINT, updatePdfAnnotationInputSchema),
    async (c) => {
      const { assetId, annotationId } = c.req.valid("param");
      const asset = await services.pdf.updateAnnotation(
        c.get("principal"),
        assetId,
        annotationId,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_PDF_ASSET_ANNOTATION_ENDPOINT, { asset });
    },
  );

  router.delete(
    v1Subpath(DELETE_PDF_ASSET_ANNOTATION_ENDPOINT),
    validateContractParam(DELETE_PDF_ASSET_ANNOTATION_ENDPOINT, pdfAnnotationParamSchema),
    async (c) => {
      const { assetId, annotationId } = c.req.valid("param");
      const asset = await services.pdf.deleteAnnotation(
        c.get("principal"),
        assetId,
        annotationId,
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_PDF_ASSET_ANNOTATION_ENDPOINT, { asset });
    },
  );

  router.post(
    v1Subpath(POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT),
    validateContractParam(POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT, documentAssetParamSchema),
    validateContractJson(POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT, pdfDistillPageInputSchema),
    async (c) => {
      const result = await services.pdf.distillPage(
        c.get("principal"),
        c.req.valid("param").assetId,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_PDF_ASSET_DISTILL_PAGE_ENDPOINT, result, 201);
    },
  );
}
