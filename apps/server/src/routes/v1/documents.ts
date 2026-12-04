import type { Hono } from "hono";
import { z } from "zod";
import {
  asDocumentId,
  asSpaceId,
  createDocumentInputSchema,
  dailyDateSchema,
  DOCX_MIME_TYPE,
  importConflictPolicySchema,
  InkadeError,
  linkDocumentTargetInputSchema,
  patchDocumentSectionInputSchema,
  scaffoldDocumentInputSchema,
  updateDocumentInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import {
  deleteDocumentQuerySchema,
  documentGraphQuerySchema,
  exportDocumentQuerySchema,
  listDocumentsQuerySchema,
  multipartTagsFieldSchema,
  relatedDocumentsQuerySchema,
  revisionDiffQuerySchema,
} from "./schemas.ts";

async function parseMultipartDocxImport(fd: FormData) {
  const fileEntry = fd.get("file");
  if (!(fileEntry instanceof Blob)) {
    throw new InkadeError("VALIDATION_ERROR", 'Multipart field "file" is required');
  }
  const bytes = new Uint8Array(await fileEntry.arrayBuffer());
  const filenameRaw = fd.get("filename");
  const filename =
    (typeof filenameRaw === "string" && filenameRaw.trim()) ||
    (fileEntry instanceof File && fileEntry.name ? fileEntry.name : "document.docx");
  const spaceIdRaw = fd.get("spaceId") ?? fd.get("targetSpaceId");
  const titleRaw = fd.get("title");
  const conflictRaw = fd.get("conflictPolicy");
  const tags = multipartTagsFieldSchema.parse(fd.get("tags"));
  const conflictPolicy =
    typeof conflictRaw === "string" && conflictRaw.trim()
      ? importConflictPolicySchema.parse(conflictRaw.trim())
      : undefined;

  return {
    filename,
    bytes,
    ...(typeof spaceIdRaw === "string" && spaceIdRaw.trim()
      ? { spaceId: asSpaceId(spaceIdRaw.trim()) }
      : {}),
    ...(typeof titleRaw === "string" && titleRaw.trim() ? { title: titleRaw.trim() } : {}),
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(conflictPolicy ? { conflictPolicy } : {}),
  };
}

function parseJsonDocxImport(
  rawJson: {
    filename?: unknown;
    contentBase64?: unknown;
    payloadBase64?: unknown;
    spaceId?: unknown;
    targetSpaceId?: unknown;
    title?: unknown;
    tags?: unknown;
    conflictPolicy?: unknown;
  } | null,
) {
  const rawB64 =
    typeof rawJson?.contentBase64 === "string"
      ? rawJson.contentBase64
      : typeof rawJson?.payloadBase64 === "string"
        ? rawJson.payloadBase64
        : "";
  if (!rawB64) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "contentBase64, payloadBase64, or multipart file is required",
    );
  }
  const cleanB64 = rawB64.includes(",") ? rawB64.slice(rawB64.indexOf(",") + 1) : rawB64;
  const buf = Buffer.from(cleanB64, "base64");
  const bytes = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  const spaceRaw =
    typeof rawJson?.spaceId === "string"
      ? rawJson.spaceId
      : typeof rawJson?.targetSpaceId === "string"
        ? rawJson.targetSpaceId
        : undefined;
  const tags = Array.isArray(rawJson?.tags)
    ? rawJson.tags.map((v) => String(v).trim()).filter(Boolean)
    : undefined;
  const conflictPolicy =
    rawJson?.conflictPolicy !== undefined
      ? importConflictPolicySchema.parse(rawJson.conflictPolicy)
      : undefined;

  return {
    filename:
      typeof rawJson?.filename === "string" && rawJson.filename.trim()
        ? rawJson.filename.trim()
        : "document.docx",
    bytes,
    ...(spaceRaw && spaceRaw.trim() ? { spaceId: asSpaceId(spaceRaw.trim()) } : {}),
    ...(typeof rawJson?.title === "string" && rawJson.title.trim()
      ? { title: rawJson.title.trim() }
      : {}),
    ...(tags && tags.length > 0 ? { tags } : {}),
    ...(conflictPolicy ? { conflictPolicy } : {}),
  };
}

function sanitizeExportFilename(filename: string, fallback: string): string {
  return (
    filename
      .replace(/[^\x20-\x7E]/g, "_")
      .replace(/["\\]/g, "_")
      .trim() || fallback
  );
}

function registerDocumentCrudRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/documents", zValidate("query", listDocumentsQuerySchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_documents",
      principal: c.get("principal"),
      input: c.req.valid("query"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post("/documents", zValidate("json", createDocumentInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "create_document",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result, 201);
  });

  router.post("/documents/scaffold", zValidate("json", scaffoldDocumentInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "scaffold_document",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result, 201);
  });

  router.get(
    "/documents/daily/:date",
    zValidate("param", z.object({ date: dailyDateSchema })),
    async (c) => {
      const { date } = c.req.valid("param");
      const result = await dispatcher.dispatch({
        op: "get_daily_outline",
        principal: c.get("principal"),
        input: { date },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.get("/documents/:id", async (c) => {
    const result = await dispatcher.dispatch({
      op: "get_document",
      principal: c.get("principal"),
      input: { documentId: asDocumentId(c.req.param("id")) },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.patch("/documents/:id", zValidate("json", updateDocumentInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "update_document",
      principal: c.get("principal"),
      input: {
        documentId: asDocumentId(c.req.param("id")),
        ...c.req.valid("json"),
      },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.delete("/documents/:id", zValidate("query", deleteDocumentQuerySchema), async (c) => {
    const { hard } = c.req.valid("query");
    const id = asDocumentId(c.req.param("id"));
    if (hard) {
      await services.document.hardDeleteDocument(c.get("principal"), id, c.get("execCtx"));
      return c.json({ deleted: true, id });
    }
    const result = await dispatcher.dispatch({
      op: "trash_document",
      principal: c.get("principal"),
      input: { documentId: id },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post(
    "/documents/:id/patch-section",
    zValidate("json", patchDocumentSectionInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "patch_document_section",
        principal: c.get("principal"),
        input: {
          documentId: asDocumentId(c.req.param("id")),
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );
}

function registerDocumentRevisionRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/documents/:id/revisions", async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_revisions",
      principal: c.get("principal"),
      input: { documentId: asDocumentId(c.req.param("id")) },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.get(
    "/documents/:id/revisions/diff",
    zValidate("query", revisionDiffQuerySchema),
    async (c) => {
      const { from, to } = c.req.valid("query");
      const result = await dispatcher.dispatch({
        op: "get_revision_diff",
        principal: c.get("principal"),
        input: {
          documentId: asDocumentId(c.req.param("id")),
          fromVersion: from,
          toVersion: to,
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.post(
    "/documents/:id/revisions/:version/restore",
    zValidate("param", z.object({ id: z.string().min(1), version: z.coerce.number().int().positive() })),
    async (c) => {
      const { id, version } = c.req.valid("param");
      const document = await services.document.restoreRevision(
        c.get("principal"),
        asDocumentId(id),
        version,
        c.get("execCtx"),
      );
      return c.json({ document });
    },
  );

  router.post("/documents/:id/trash", async (c) => {
    const result = await dispatcher.dispatch({
      op: "trash_document",
      principal: c.get("principal"),
      input: { documentId: asDocumentId(c.req.param("id")) },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post("/documents/:id/restore", async (c) => {
    const document = await services.document.restoreDocument(
      c.get("principal"),
      asDocumentId(c.req.param("id")),
      c.get("execCtx"),
    );
    return c.json({ document });
  });

  router.post("/documents/:id/read-agent-update", async (c) => {
    const document = await services.document.markAgentUpdateRead(
      c.get("principal"),
      asDocumentId(c.req.param("id")),
    );
    return c.json({ document });
  });

  router.post("/documents/:id/acknowledge-silent", async (c) => {
    const document = await services.document.acknowledgeSilent(
      c.get("principal"),
      asDocumentId(c.req.param("id")),
    );
    return c.json({ document });
  });
}

function registerDocumentGraphRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get("/documents/:id/backlinks", async (c) => {
    const backlinks = await services.document.listBacklinks(
      c.get("principal"),
      asDocumentId(c.req.param("id")),
    );
    return c.json({ backlinks });
  });

  router.get("/documents/:id/unlinked-mentions", async (c) => {
    const mentions = await services.graph.findUnlinkedMentions(
      c.get("principal"),
      asDocumentId(c.req.param("id")),
    );
    return c.json({ mentions });
  });

  router.get("/documents/:id/graph", zValidate("query", documentGraphQuerySchema), async (c) => {
    const { depth } = c.req.valid("query");
    const graph = await services.graph.getDocumentGraph(
      c.get("principal"),
      asDocumentId(c.req.param("id")),
      depth,
    );
    return c.json(graph);
  });

  router.post(
    "/documents/:id/link-target",
    zValidate("json", linkDocumentTargetInputSchema),
    async (c) => {
      const result = await services.document.linkDocumentTarget(
        c.get("principal"),
        asDocumentId(c.req.param("id")),
        c.req.valid("json").targetDocumentId,
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.get(
    "/documents/:id/related",
    zValidate("query", relatedDocumentsQuerySchema),
    async (c) => {
      const { limit } = c.req.valid("query");
      const related = await services.semanticSearch.getRelatedDocuments(
        c.get("principal"),
        asDocumentId(c.req.param("id")),
        limit,
      );
      return c.json({ related });
    },
  );
}

function registerDocumentTransferRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  router.get(
    "/documents/:id/export",
    zValidate("query", exportDocumentQuerySchema),
    async (c) => {
      const { format } = c.req.valid("query");
      const docId = asDocumentId(c.req.param("id"));
      if (format === "docx") {
        const { filename, bytes } = await services.export.exportDocumentDocx(
          c.get("principal"),
          docId,
          c.get("execCtx"),
        );
        const body = new Uint8Array(bytes.byteLength);
        body.set(bytes);
        const asciiFallback = sanitizeExportFilename(filename, "document.docx");
        return new Response(body, {
          status: 200,
          headers: {
            "content-type": DOCX_MIME_TYPE,
            "content-length": String(bytes.byteLength),
            "content-disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
          },
        });
      }
      const { filename, markdown } = await services.export.exportDocumentMarkdown(
        c.get("principal"),
        docId,
        c.get("execCtx"),
      );
      const asciiFallback = sanitizeExportFilename(filename, "document.md");
      return new Response(markdown, {
        status: 200,
        headers: {
          "content-type": "text/markdown; charset=utf-8",
          "content-disposition": `attachment; filename="${asciiFallback}"; filename*=UTF-8''${encodeURIComponent(filename)}`,
        },
      });
    },
  );

  router.post("/documents/import-docx", async (c) => {
    const principal = c.get("principal");
    const contentType = c.req.header("content-type") ?? "";
    const payload = contentType.includes("multipart/form-data")
      ? await parseMultipartDocxImport(await c.req.formData())
      : parseJsonDocxImport((await c.req.json().catch(() => null)) as Parameters<typeof parseJsonDocxImport>[0]);
    const result = await services.importHub.importSingleDocx(principal, payload, c.get("execCtx"));
    return c.json(result, 201);
  });

  router.get("/export/zip", async (c) => {
    const { filename, bytes } = await services.export.exportWorkspaceZip(
      c.get("principal"),
      c.get("execCtx"),
    );
    const body = new Uint8Array(bytes.byteLength);
    body.set(bytes);
    return new Response(body, {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": `attachment; filename="${filename}"`,
      },
    });
  });
}

export function registerDocumentRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  registerDocumentCrudRoutes(router, services, dispatcher);
  registerDocumentRevisionRoutes(router, services, dispatcher);
  registerDocumentGraphRoutes(router, services);
  registerDocumentTransferRoutes(router, services);
}
