import type { Hono } from "hono";
import {
  applyDocumentTemplateInputSchema,
  createDocumentTemplateInputSchema,
  createPublicSiteInputSchema,
  createSavedViewInputSchema,
  createSpaceInputSchema,
  listSpacesQuerySchema,
  listTemplatesQuerySchema,
  publicSiteIdParamSchema,
  savedViewIdParamSchema,
  spaceIdParamSchema,
  spaceSchemaQuerySchema,
  templateIdParamSchema,
  updateDocumentTemplateInputSchema,
  updatePublicSiteInputSchema,
  updateSavedViewInputSchema,
  updateSpaceInputSchema,
  upsertSpacePropertySchemaInputSchema,
  viewQueryRequestSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import { resolveForwardedOrigin, type ForwardedTrust } from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { buildDownloadHeaders } from "../http-io.ts";
import { zValidate } from "../validation.ts";

export function registerSpaceRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
  forwardedTrust?: ForwardedTrust,
): void {
  router.get("/spaces", zValidate("query", listSpacesQuerySchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_spaces",
      principal: c.get("principal"),
      input: c.req.valid("query"),
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.get("/spaces/schemas", async (c) => {
    const schemas = await services.space.listSpaceSchemas(c.get("principal"));
    return c.json({ schemas });
  });

  router.post("/spaces", zValidate("json", createSpaceInputSchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "create_space",
      principal: c.get("principal"),
      input: c.req.valid("json"),
      ctx: c.get("execCtx"),
    });
    return c.json(result, 201);
  });

  router.get("/spaces/:id", zValidate("param", spaceIdParamSchema), async (c) => {
    const spaceId = c.req.valid("param").id;
    try {
      const space = await services.space.getSpace(c.get("principal"), spaceId);
      return c.json({ space });
    } catch (err) {
      rethrowAsResourceNotFound(err, `Space "${spaceId}" not found`);
    }
  });

  router.get("/spaces/:id/summary", zValidate("param", spaceIdParamSchema), async (c) => {
    const spaceId = c.req.valid("param").id;
    try {
      const summary = await services.space.getSpaceSummary(c.get("principal"), spaceId);
      return c.json(summary);
    } catch (err) {
      rethrowAsResourceNotFound(err, `Space "${spaceId}" not found`);
    }
  });

  router.get(
    "/spaces/:id/schema",
    zValidate("param", spaceIdParamSchema),
    zValidate("query", spaceSchemaQuerySchema),
    async (c) => {
      const query = c.req.valid("query");
      const result = await dispatcher.dispatch({
        op: "get_space_schema",
        principal: c.get("principal"),
        input: {
          spaceId: c.req.valid("param").id,
          templateId: query.templateId,
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.put(
    "/spaces/:id/schema",
    zValidate("param", spaceIdParamSchema),
    zValidate("json", upsertSpacePropertySchemaInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "upsert_space_schema",
        principal: c.get("principal"),
        input: {
          spaceId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.patch(
    "/spaces/:id",
    zValidate("param", spaceIdParamSchema),
    zValidate("json", updateSpaceInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "update_space",
        principal: c.get("principal"),
        input: {
          spaceId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.post("/spaces/:id/archive", zValidate("param", spaceIdParamSchema), async (c) => {
    const space = await services.space.archiveSpace(c.get("principal"), c.req.valid("param").id);
    return c.json({ space });
  });

  router.get("/templates", zValidate("query", listTemplatesQuerySchema), async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_templates",
      principal: c.get("principal"),
      input: { kind: c.req.valid("query").kind },
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post("/templates", zValidate("json", createDocumentTemplateInputSchema), async (c) => {
    const template = await services.template.createTemplate(
      c.get("principal"),
      c.req.valid("json"),
    );
    return c.json({ template }, 201);
  });

  router.patch(
    "/templates/:id",
    zValidate("param", templateIdParamSchema),
    zValidate("json", updateDocumentTemplateInputSchema),
    async (c) => {
      const template = await services.template.updateTemplate(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ template });
    },
  );

  router.delete("/templates/:id", zValidate("param", templateIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await services.template.deleteTemplate(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.post(
    "/templates/:id/apply",
    zValidate("param", templateIdParamSchema),
    zValidate("json", applyDocumentTemplateInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "create_from_template",
        principal: c.get("principal"),
        input: {
          templateId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result, 201);
    },
  );

  router.get("/saved-views", async (c) => {
    const savedViews = await services.savedView.listViews(c.get("principal"));
    return c.json({ savedViews });
  });

  router.post("/saved-views", zValidate("json", createSavedViewInputSchema), async (c) => {
    const savedView = await services.savedView.createView(c.get("principal"), c.req.valid("json"));
    return c.json({ savedView }, 201);
  });

  router.patch(
    "/saved-views/:id",
    zValidate("param", savedViewIdParamSchema),
    zValidate("json", updateSavedViewInputSchema),
    async (c) => {
      const savedView = await services.savedView.updateView(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ savedView });
    },
  );

  router.delete("/saved-views/:id", zValidate("param", savedViewIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await services.savedView.deleteView(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.post("/views/query", zValidate("json", viewQueryRequestSchema), async (c) => {
    const result = await services.viewQuery.queryView(c.get("principal"), c.req.valid("json"));
    return c.json(result);
  });

  router.get("/public-sites", async (c) => {
    const sites = await services.publicSite.listPublicSites(c.get("principal"));
    return c.json({ sites });
  });

  router.post("/public-sites", zValidate("json", createPublicSiteInputSchema), async (c) => {
    const site = await services.publicSite.createPublicSite(
      c.get("principal"),
      c.req.valid("json"),
    );
    return c.json({ site }, 201);
  });

  router.patch(
    "/public-sites/:id",
    zValidate("param", publicSiteIdParamSchema),
    zValidate("json", updatePublicSiteInputSchema),
    async (c) => {
      const site = await services.publicSite.updatePublicSite(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ site });
    },
  );

  router.delete("/public-sites/:id", zValidate("param", publicSiteIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await services.publicSite.deletePublicSite(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.get(
    "/public-sites/:id/export.zip",
    zValidate("param", publicSiteIdParamSchema),
    async (c) => {
      const origin = resolveForwardedOrigin(c.req.raw, undefined, forwardedTrust);
      const { filename, bytes } = await services.publicSite.exportPublicSiteZip(
        c.get("principal"),
        c.req.valid("param").id,
        { origin },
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
          fallbackFilename: "site-export.zip",
        }),
      });
    },
  );
}
