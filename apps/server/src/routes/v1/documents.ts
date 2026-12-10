import type { Hono } from "hono";
import { z } from "zod";
import {
  asDocumentId,
  asSpaceId,
  createDocumentInputSchema,
  dailyDateSchema,
  deleteDocumentQuerySchema,
  documentGraphQuerySchema,
  documentIdParamSchema,
  type DocumentRecord,
  documentRevisionRestoreParamSchema,
  DOCX_MIME_TYPE,
  type PropertySchemaValidationResult,
  exportDocumentQuerySchema,
  importConflictPolicySchema,
  linkDocumentTargetInputSchema,
  listDocumentsQuerySchema,
  patchDocumentSectionInputSchema,
  relatedDocumentsQuerySchema,
  revisionDiffQuerySchema,
  scaffoldDocumentInputSchema,
  updateDocumentInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import {
  computeRequestHash,
  readIdempotencyKey,
} from "../../services/idempotency-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  buildDownloadHeaders,
  multipartTagsFieldSchema,
  normalizeTagValues,
  readMultipartFileOrBase64,
} from "../http-io.ts";
import { zValidate } from "../validation.ts";

type DocumentCreateResponse = {
  readonly document: DocumentRecord;
  readonly schemaValidation?: PropertySchemaValidationResult | undefined;
};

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

function registerDocumentCrudRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/documents", zValidate("query", listDocumentsQuerySchema), async (c) => {
    const result = await services.document.listDocumentsPage(
      c.get("principal"),
      c.req.valid("query"),
    );
    return c.json(result);
  });

  router.post("/documents", zValidate("json", createDocumentInputSchema), async (c) => {
    const principal = c.get("principal");
    const ctx = c.get("execCtx");
    const input = c.req.valid("json");
    const idempotencyKey = readIdempotencyKey(c.req.raw.headers);

    const runCreate = async (): Promise<DocumentCreateResponse> => {
      const result = await dispatcher.dispatch({
        op: "create_document",
        principal,
        input,
        ctx,
      });
      // `UseCaseDispatcher.dispatch` intentionally erases per-op result types at the boundary;
      // the `create_document` handler always returns `{ document, schemaValidation? }`.
      return result as DocumentCreateResponse;
    };

    if (!idempotencyKey) {
      return c.json(await runCreate(), 201);
    }

    const outcome = await services.idempotency.run<DocumentCreateResponse>({
      principal,
      scope: "create_document",
      key: idempotencyKey,
      requestHash: computeRequestHash(input),
      serializeResponse: (value) => value,
      replay: async (resourceId) => {
        try {
          const document = await services.document.getDocument(principal, asDocumentId(resourceId));
          const schemaValidation = await services.document.getSchemaValidationHints(
            principal,
            document.spaceId,
            document.properties,
          );
// intentional-fallback: best-effort lookup failed; absence is a valid fallback
          return schemaValidation ? { document, schemaValidation } : { document };
        } catch {
          return null;
        }
      },
      create: async () => {
        const value = await runCreate();
        return { value, resourceId: value.document.id };
      },
    });
    if (outcome.value !== null) {
      return c.json(outcome.value, outcome.replayed ? 200 : 201);
    }
    return c.json(outcome.replayResponse ?? {}, 200);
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

  router.post(
    "/documents/daily/:date",
    zValidate("param", z.object({ date: dailyDateSchema })),
    async (c) => {
      const { date } = c.req.valid("param");
      const result = await dispatcher.dispatch({
        op: "ensure_daily_outline",
        principal: c.get("principal"),
        input: { date },
        ctx: c.get("execCtx"),
      });
      return c.json(result, result.created === true ? 201 : 200);
    },
  );

  router.get("/documents/:id", zValidate("param", documentIdParamSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "get_document",
      principal: c.get("principal"),
      input: { documentId: c.req.valid("param").id },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.patch(
    "/documents/:id",
    zValidate("param", documentIdParamSchema),
    zValidate("json", updateDocumentInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "update_document",
        principal: c.get("principal"),
        input: {
          documentId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.delete(
    "/documents/:id",
    zValidate("param", documentIdParamSchema),
    zValidate("query", deleteDocumentQuerySchema),
    async (c) => {
      const { hard } = c.req.valid("query");
      const { id } = c.req.valid("param");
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
    },
  );

  router.post(
    "/documents/:id/patch-section",
    zValidate("param", documentIdParamSchema),
    zValidate("json", patchDocumentSectionInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "patch_document_section",
        principal: c.get("principal"),
        input: {
          documentId: c.req.valid("param").id,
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
  router.get("/documents/:id/revisions", zValidate("param", documentIdParamSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_revisions",
      principal: c.get("principal"),
      input: { documentId: c.req.valid("param").id },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.get(
    "/documents/:id/revisions/diff",
    zValidate("param", documentIdParamSchema),
    zValidate("query", revisionDiffQuerySchema),
    async (c) => {
      const { from, to } = c.req.valid("query");
      const result = await dispatcher.dispatch({
        op: "get_revision_diff",
        principal: c.get("principal"),
        input: {
          documentId: c.req.valid("param").id,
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
    zValidate("param", documentRevisionRestoreParamSchema),
    async (c) => {
      const { id, version } = c.req.valid("param");
      const document = await services.document.restoreRevision(
        c.get("principal"),
        id,
        version,
        c.get("execCtx"),
      );
      return c.json({ document });
    },
  );

  router.post("/documents/:id/trash", zValidate("param", documentIdParamSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "trash_document",
      principal: c.get("principal"),
      input: { documentId: c.req.valid("param").id },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post("/documents/:id/restore", zValidate("param", documentIdParamSchema), async (c) => {
    const document = await services.document.restoreDocument(
      c.get("principal"),
      c.req.valid("param").id,
      c.get("execCtx"),
    );
    return c.json({ document });
  });

  router.post(
    "/documents/:id/read-agent-update",
    zValidate("param", documentIdParamSchema),
    async (c) => {
      const document = await services.document.markAgentUpdateRead(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return c.json({ document });
    },
  );
}

function registerDocumentGraphRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  // Registered before outline.ts so existence-hidden documents normalize their 403 marker to
  // the same 404 the document loader returns for absent IDs.
  router.get("/documents/:id/nodes", zValidate("param", documentIdParamSchema), async (c) => {
    const documentId = c.req.valid("param").id;
    try {
      const nodes = await services.outline.listNodes(c.get("principal"), documentId);
      return c.json({ nodes });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Document "${documentId}" not found`);
    }
  });

  router.get("/documents/:id/backlinks", zValidate("param", documentIdParamSchema), async (c) => {
    const backlinks = await services.document.listBacklinks(
      c.get("principal"),
      c.req.valid("param").id,
    );
    return c.json({ backlinks });
  });

  router.get(
    "/documents/:id/unlinked-mentions",
    zValidate("param", documentIdParamSchema),
    async (c) => {
      const mentions = await services.graph.findUnlinkedMentions(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return c.json({ mentions });
    },
  );

  router.get(
    "/documents/:id/graph",
    zValidate("param", documentIdParamSchema),
    zValidate("query", documentGraphQuerySchema),
    async (c) => {
      const { depth } = c.req.valid("query");
      const graph = await services.graph.getDocumentGraph(
        c.get("principal"),
        c.req.valid("param").id,
        depth,
      );
      return c.json(graph);
    },
  );

  router.post(
    "/documents/:id/link-target",
    zValidate("param", documentIdParamSchema),
    zValidate("json", linkDocumentTargetInputSchema),
    async (c) => {
      const result = await services.document.linkDocumentTarget(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json").targetDocumentId,
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.get(
    "/documents/:id/related",
    zValidate("param", documentIdParamSchema),
    zValidate("query", relatedDocumentsQuerySchema),
    async (c) => {
      const { limit } = c.req.valid("query");
      const related = await services.semanticSearch.getRelatedDocuments(
        c.get("principal"),
        c.req.valid("param").id,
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
    zValidate("param", documentIdParamSchema),
    zValidate("query", exportDocumentQuerySchema),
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

  router.post("/documents/import-docx", async (c) => {
    const principal = c.get("principal");
    const upload = await readMultipartFileOrBase64(c, {
      defaultFilename: "document.docx",
      defaultMimeType: DOCX_MIME_TYPE,
      base64FieldNames: ["contentBase64", "payloadBase64"],
      missingBase64Message: "contentBase64, payloadBase64, or multipart file is required",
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
        : buildDocxImportPayloadFromFields({
            filename:
              typeof upload.json.filename === "string" && upload.json.filename.trim()
                ? upload.json.filename.trim()
                : "document.docx",
            bytes: upload.bytes,
            spaceIdRaw: upload.json.spaceId ?? upload.json.targetSpaceId,
            titleRaw: upload.json.title,
            tags: normalizeTagValues(upload.json.tags),
            conflictRaw: upload.json.conflictPolicy,
          });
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
      headers: buildDownloadHeaders({
        filename,
        mimeType: "application/zip",
        byteLength: bytes.byteLength,
        disposition: "attachment",
        fallbackFilename: "workspace-export.zip",
      }),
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
