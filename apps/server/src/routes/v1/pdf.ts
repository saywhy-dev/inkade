import type { Hono } from "hono";
import {
  createPdfAnnotationInputSchema,
  documentAssetParamSchema,
  documentIdParamSchema,
  documentIdSchema,
  InkadeError,
  pdfAnnotationParamSchema,
  pdfDistillPageInputSchema,
  spaceIdSchema,
  updatePdfAnnotationInputSchema,
} from "@inkade/core";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  buildDownloadHeaders,
  multipartTagsFieldSchema,
  normalizeTagValues,
  readMultipartFileOrBase64,
} from "../http-io.ts";
import { zValidate } from "../validation.ts";

function parseByteRangeHeader(
  rangeHeader: string | undefined,
  totalLength: number,
): { readonly start: number; readonly end: number } | null {
  if (!rangeHeader) return null;
  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim());
  if (!match) return null;
  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (!startRaw && !endRaw) return null;

  let start = startRaw ? Number.parseInt(startRaw, 10) : 0;
  let end = endRaw ? Number.parseInt(endRaw, 10) : totalLength - 1;
  if (!startRaw && endRaw) {
    const suffixLen = Number.parseInt(endRaw, 10);
    start = Math.max(0, totalLength - suffixLen);
    end = totalLength - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start > end || start >= totalLength) {
    return null;
  }
  return { start, end: Math.min(end, totalLength - 1) };
}

export function registerPdfRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/pdf-assets", async (c) => {
    const assets = await services.pdf.listPdfAssets(c.get("principal"));
    return c.json({ assets });
  });

  router.post("/pdf/upload", async (c) => {
    const principal = c.get("principal");
    const upload = await readMultipartFileOrBase64(c, {
      defaultFilename: "document.pdf",
      defaultMimeType: "application/pdf",
      missingBase64Message: "contentBase64 or multipart file is required",
    });

    if (upload.kind === "multipart") {
      const fd = upload.formData;
      const spaceIdRaw = fd.get("spaceId");
      const titleRaw = fd.get("title");
      const docIdRaw = fd.get("documentId");
      const tags = multipartTagsFieldSchema.parse(fd.get("tags"));

      let parsedSpaceId: ReturnType<typeof spaceIdSchema.parse> | undefined;
      if (typeof spaceIdRaw === "string" && spaceIdRaw.trim()) {
        const res = spaceIdSchema.safeParse(spaceIdRaw.trim());
        if (!res.success) {
          throw new InkadeError("VALIDATION_ERROR", "Invalid spaceId format", {
            issues: res.error.issues,
          });
        }
        parsedSpaceId = res.data;
      }

      let parsedDocId: ReturnType<typeof documentIdSchema.parse> | undefined;
      if (typeof docIdRaw === "string" && docIdRaw.trim()) {
        const res = documentIdSchema.safeParse(docIdRaw.trim());
        if (!res.success) {
          throw new InkadeError("VALIDATION_ERROR", "Invalid documentId format", {
            issues: res.error.issues,
          });
        }
        parsedDocId = res.data;
      }

      const result = await services.pdf.uploadPdfWorkspace(
        principal,
        {
          filename: upload.file.filename,
          mimeType: upload.file.mimeType,
          bytes: upload.file.bytes,
          ...(parsedSpaceId ? { spaceId: parsedSpaceId } : {}),
          ...(typeof titleRaw === "string" && titleRaw.trim() ? { title: titleRaw.trim() } : {}),
          ...(parsedDocId ? { documentId: parsedDocId } : {}),
          ...(tags ? { tags } : {}),
        },
        c.get("execCtx"),
      );
      return c.json(result, 201);
    }

    const rawJson = upload.json;
    const tags = normalizeTagValues(rawJson.tags);
    let parsedJsonSpaceId: ReturnType<typeof spaceIdSchema.parse> | undefined;
    if (typeof rawJson.spaceId === "string" && rawJson.spaceId.trim()) {
      const res = spaceIdSchema.safeParse(rawJson.spaceId.trim());
      if (!res.success) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid spaceId format", {
          issues: res.error.issues,
        });
      }
      parsedJsonSpaceId = res.data;
    }
    let parsedJsonDocId: ReturnType<typeof documentIdSchema.parse> | undefined;
    if (typeof rawJson.documentId === "string" && rawJson.documentId.trim()) {
      const res = documentIdSchema.safeParse(rawJson.documentId.trim());
      if (!res.success) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid documentId format", {
          issues: res.error.issues,
        });
      }
      parsedJsonDocId = res.data;
    }
    const result = await services.pdf.uploadPdfWorkspace(
      principal,
      {
        filename:
          typeof rawJson.filename === "string" && rawJson.filename.trim()
            ? rawJson.filename.trim()
            : "document.pdf",
        bytes: upload.bytes,
        ...(parsedJsonSpaceId ? { spaceId: parsedJsonSpaceId } : {}),
        ...(typeof rawJson.title === "string" && rawJson.title.trim()
          ? { title: rawJson.title }
          : {}),
        ...(parsedJsonDocId ? { documentId: parsedJsonDocId } : {}),
        ...(tags ? { tags } : {}),
      },
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.get("/documents/:id/pdf-asset", zValidate("param", documentIdParamSchema), async (c) => {
    const asset = await services.pdf.getPdfAssetByDocumentId(
      c.get("principal"),
      c.req.valid("param").id,
    );
    return c.json({ asset });
  });

  router.get("/pdf-assets/:assetId", zValidate("param", documentAssetParamSchema), async (c) => {
    const asset = await services.pdf.getPdfAssetById(
      c.get("principal"),
      c.req.valid("param").assetId,
    );
    return c.json({ asset });
  });

  router.get(
    "/pdf-assets/:assetId/file",
    zValidate("param", documentAssetParamSchema),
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
    "/pdf-assets/:assetId/annotations",
    zValidate("param", documentAssetParamSchema),
    zValidate("json", createPdfAnnotationInputSchema),
    async (c) => {
      const result = await services.pdf.createAnnotation(
        c.get("principal"),
        c.req.valid("param").assetId,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.patch(
    "/pdf-assets/:assetId/annotations/:annotationId",
    zValidate("param", pdfAnnotationParamSchema),
    zValidate("json", updatePdfAnnotationInputSchema),
    async (c) => {
      const { assetId, annotationId } = c.req.valid("param");
      const asset = await services.pdf.updateAnnotation(
        c.get("principal"),
        assetId,
        annotationId,
        c.req.valid("json"),
      );
      return c.json({ asset });
    },
  );

  router.delete(
    "/pdf-assets/:assetId/annotations/:annotationId",
    zValidate("param", pdfAnnotationParamSchema),
    async (c) => {
      const { assetId, annotationId } = c.req.valid("param");
      const asset = await services.pdf.deleteAnnotation(
        c.get("principal"),
        assetId,
        annotationId,
      );
      return c.json({ asset });
    },
  );

  router.post(
    "/pdf-assets/:assetId/distill-page",
    zValidate("param", documentAssetParamSchema),
    zValidate("json", pdfDistillPageInputSchema),
    async (c) => {
      const result = await services.pdf.distillPage(
        c.get("principal"),
        c.req.valid("param").assetId,
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );
}
