import type { Hono } from "hono";
import {
  createPdfAnnotationInputSchema,
  documentAssetParamSchema,
  documentIdParamSchema,
  pdfAnnotationParamSchema,
  pdfDistillPageInputSchema,
  updatePdfAnnotationInputSchema,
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
import type { InkadeAppEnv } from "../../types.ts";
import {
  buildDownloadHeaders,
  parseByteRangeHeader,
  readMultipartFileOrBase64,
  safeParseMultipartFields,
} from "../http-io.ts";
import {
  contractJson,
  parseContractJsonValue,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";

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
    const upload = await readMultipartFileOrBase64(c, {
      defaultFilename: "document.pdf",
      defaultMimeType: "application/pdf",
      missingBase64Message: "contentBase64 or multipart file is required",
    });

    // Dual-mode upload: `multipart/form-data` parses FormData fields outside single-branch
    // `validateContractJson`; JSON payloads bind to `POST_PDF_UPLOAD_ENDPOINT` below.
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

      const result = await services.pdf.uploadPdfWorkspace(
        principal,
        {
          filename: upload.file.filename,
          mimeType: upload.file.mimeType,
          bytes: upload.file.bytes,
          ...(meta.spaceId !== undefined ? { spaceId: meta.spaceId } : {}),
          ...(meta.title !== undefined ? { title: meta.title } : {}),
          ...(meta.documentId !== undefined ? { documentId: meta.documentId } : {}),
          ...(meta.tags ? { tags: meta.tags } : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(c, POST_PDF_UPLOAD_ENDPOINT, result, 201);
    }

    const parsed = parseContractJsonValue(
      POST_PDF_UPLOAD_ENDPOINT,
      pdfUploadJsonBodySchema,
      upload.json,
      "Invalid PDF upload payload",
    );
    const filename = parsed.filename && parsed.filename.length > 0 ? parsed.filename : "document.pdf";
    const title = parsed.title && parsed.title.trim().length > 0 ? parsed.title : undefined;
    const result = await services.pdf.uploadPdfWorkspace(
      principal,
      {
        filename,
        bytes: upload.bytes,
        ...(parsed.spaceId !== undefined ? { spaceId: parsed.spaceId } : {}),
        ...(title !== undefined ? { title } : {}),
        ...(parsed.documentId !== undefined ? { documentId: parsed.documentId } : {}),
        ...(parsed.tags && parsed.tags.length > 0 ? { tags: parsed.tags } : {}),
      },
      c.get("execCtx"),
    );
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
      const { asset, bytes } = await services.pdf.downloadPdfBytes(
        c.get("principal"),
        c.req.valid("param").assetId,
      );
      const range = parseByteRangeHeader(c.req.header("range"), bytes.byteLength);
      const filename = asset.filename ?? "document.pdf";
      if (range) {
        const slice = bytes.slice(range.start, range.end + 1);
        return new Response(slice, {
          status: 206,
          headers: buildDownloadHeaders({
            filename,
            mimeType: "application/pdf",
            byteLength: slice.byteLength,
            disposition: "inline",
            fallbackFilename: "document.pdf",
            extraHeaders: {
              "accept-ranges": "bytes",
              "content-range": `bytes ${range.start}-${range.end}/${bytes.byteLength}`,
            },
          }),
        });
      }
      const body = new Uint8Array(bytes.byteLength);
      body.set(bytes);
      return new Response(body, {
        status: 200,
        headers: buildDownloadHeaders({
          filename,
          mimeType: "application/pdf",
          byteLength: bytes.byteLength,
          disposition: "inline",
          fallbackFilename: "document.pdf",
          extraHeaders: {
            "accept-ranges": "bytes",
          },
        }),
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
