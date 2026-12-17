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
  templateIdParamSchema,
  updateDocumentTemplateInputSchema,
  updatePublicSiteInputSchema,
  updateSavedViewInputSchema,
  updateSpaceInputSchema,
  viewQueryRequestSchema,
} from "@inkade/core";
import { resolveForwardedBaseUrl, type ForwardedTrust } from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { buildDownloadHeaders } from "../http-io.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

/**
 * Mutating space / template / saved-view / public-site routes, each bound to the pipeline.
 * Spaces, templates, and saved views all append `sync_changelog` rows via `recordSyncChangeSync`,
 * so they request `sync.poke`; public sites are online-only and omit `mutatesSync`.
 */
function createSpaceRouteCommands(services: InkadeServices) {
  const { space, template, savedView, publicSite } = services;

  return {
    create: restWriteCommand<
      Parameters<InkadeServices["space"]["createSpace"]>[1],
      { readonly space: Awaited<ReturnType<InkadeServices["space"]["createSpace"]>> }
    >({
      kind: "space.create",
      auditAction: "create_space",
      mutatesSync: true,
      auditTarget: (input) => ({ spaceId: input.parentId ?? null }),
      write: async (principal, input, execCtx) => {
        const created = await space.createSpace(principal, input, execCtx);
        const sink = execCtx.auditSink;
        if (sink) {
          sink.spaceId = created.id;
          sink.resource = `space:${created.id}`;
          sink.summary = `Created space "${created.name}"`;
        }
        return { space: created };
      },
    }),

    update: restWriteCommand<
      { readonly spaceId: Parameters<InkadeServices["space"]["updateSpace"]>[1] } & Parameters<
        InkadeServices["space"]["updateSpace"]
      >[2],
      { readonly space: Awaited<ReturnType<InkadeServices["space"]["updateSpace"]>> }
    >({
      kind: "space.update",
      auditAction: "update_space",
      mutatesSync: true,
      auditTarget: (input) => ({ spaceId: input.spaceId }),
      write: async (principal, input, execCtx) => {
        const { spaceId, ...patch } = input;
        const updated = await space.updateSpace(principal, spaceId, patch, execCtx);
        const sink = execCtx.auditSink;
        if (sink) {
          sink.spaceId = updated.id;
          sink.resource = `space:${updated.id}`;
          sink.summary = `Updated space "${updated.name}"`;
        }
        return { space: updated };
      },
    }),

    archive: restWriteCommand<
      { readonly spaceId: Parameters<InkadeServices["space"]["archiveSpace"]>[1] },
      { readonly space: Awaited<ReturnType<InkadeServices["space"]["archiveSpace"]>> }
    >({
      kind: "space.archive",
      auditAction: "archive_space",
      mutatesSync: true,
      auditTarget: (input) => ({ spaceId: input.spaceId }),
      write: async (principal, input, execCtx) => ({
        space: await space.archiveSpace(principal, input.spaceId, execCtx),
      }),
    }),

    createTemplate: restWriteCommand<
      Parameters<InkadeServices["template"]["createTemplate"]>[1],
      { readonly template: Awaited<ReturnType<InkadeServices["template"]["createTemplate"]>> }
    >({
      kind: "template.create",
      auditAction: "create_template",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        template: await template.createTemplate(principal, input, execCtx),
      }),
    }),

    updateTemplate: restWriteCommand<
      {
        readonly templateId: Parameters<InkadeServices["template"]["updateTemplate"]>[1];
      } & Parameters<InkadeServices["template"]["updateTemplate"]>[2],
      { readonly template: Awaited<ReturnType<InkadeServices["template"]["updateTemplate"]>> }
    >({
      kind: "template.update",
      auditAction: "update_template",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { templateId, ...patch } = input;
        return { template: await template.updateTemplate(principal, templateId, patch, execCtx) };
      },
    }),

    deleteTemplate: restWriteCommand<
      { readonly templateId: Parameters<InkadeServices["template"]["deleteTemplate"]>[1] },
      { readonly deleted: true; readonly id: string }
    >({
      kind: "template.delete",
      auditAction: "delete_template",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        await template.deleteTemplate(principal, input.templateId, execCtx);
        return { deleted: true, id: input.templateId };
      },
    }),

    applyTemplate: restWriteCommand<
      {
        readonly templateId: Parameters<InkadeServices["template"]["applyTemplate"]>[1];
      } & Parameters<InkadeServices["template"]["applyTemplate"]>[2],
      Awaited<ReturnType<InkadeServices["template"]["applyTemplate"]>>
    >({
      kind: "template.apply",
      auditAction: "create_from_template",
      mutatesSync: true,
      auditTarget: (input) => ({ spaceId: input.spaceId ?? null }),
      write: (principal, input, execCtx) => {
        const { templateId, ...rest } = input;
        return template.applyTemplate(principal, templateId, rest, execCtx);
      },
    }),

    createSavedView: restWriteCommand<
      Parameters<InkadeServices["savedView"]["createView"]>[1],
      { readonly savedView: Awaited<ReturnType<InkadeServices["savedView"]["createView"]>> }
    >({
      kind: "saved_view.create",
      auditAction: "create_saved_view",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        savedView: await savedView.createView(principal, input, execCtx),
      }),
    }),

    updateSavedView: restWriteCommand<
      {
        readonly savedViewId: Parameters<InkadeServices["savedView"]["updateView"]>[1];
      } & Parameters<InkadeServices["savedView"]["updateView"]>[2],
      { readonly savedView: Awaited<ReturnType<InkadeServices["savedView"]["updateView"]>> }
    >({
      kind: "saved_view.update",
      auditAction: "update_saved_view",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { savedViewId, ...patch } = input;
        return { savedView: await savedView.updateView(principal, savedViewId, patch, execCtx) };
      },
    }),

    deleteSavedView: restWriteCommand<
      { readonly savedViewId: Parameters<InkadeServices["savedView"]["deleteView"]>[1] },
      { readonly deleted: true; readonly id: string }
    >({
      kind: "saved_view.delete",
      auditAction: "delete_saved_view",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        await savedView.deleteView(principal, input.savedViewId, execCtx);
        return { deleted: true, id: input.savedViewId };
      },
    }),

    createPublicSite: restWriteCommand<
      Parameters<InkadeServices["publicSite"]["createPublicSite"]>[1],
      { readonly site: Awaited<ReturnType<InkadeServices["publicSite"]["createPublicSite"]>> }
    >({
      kind: "public_site.create",
      auditAction: "create_public_site",
      write: async (principal, input) => ({
        site: await publicSite.createPublicSite(principal, input),
      }),
    }),

    updatePublicSite: restWriteCommand<
      {
        readonly siteId: Parameters<InkadeServices["publicSite"]["updatePublicSite"]>[1];
      } & Parameters<InkadeServices["publicSite"]["updatePublicSite"]>[2],
      { readonly site: Awaited<ReturnType<InkadeServices["publicSite"]["updatePublicSite"]>> }
    >({
      kind: "public_site.update",
      auditAction: "update_public_site",
      write: async (principal, input) => {
        const { siteId, ...patch } = input;
        return { site: await publicSite.updatePublicSite(principal, siteId, patch) };
      },
    }),

    deletePublicSite: restWriteCommand<
      { readonly siteId: Parameters<InkadeServices["publicSite"]["deletePublicSite"]>[1] },
      { readonly deleted: true; readonly id: string }
    >({
      kind: "public_site.delete",
      auditAction: "delete_public_site",
      write: async (principal, input) => {
        await publicSite.deletePublicSite(principal, input.siteId);
        return { deleted: true, id: input.siteId };
      },
    }),
  };
}

export function registerSpaceRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  forwardedTrust?: ForwardedTrust,
  configuredBasePath = "",
): void {
  const commands = createSpaceRouteCommands(services);
  const { commandPipeline } = services;

  router.get("/spaces", zValidate("query", listSpacesQuerySchema), async (c) => {
    const spaces = await services.space.listSpaces(c.get("principal"), {
      includeArchived: c.req.valid("query").includeArchived,
    });
    return c.json({ spaces });
  });

  router.post("/spaces", zValidate("json", createSpaceInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.create,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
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

  router.patch(
    "/spaces/:id",
    zValidate("param", spaceIdParamSchema),
    zValidate("json", updateSpaceInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          spaceId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.post("/spaces/:id/archive", zValidate("param", spaceIdParamSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.archive,
      c.get("principal"),
      { spaceId: c.req.valid("param").id },
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.get("/templates", zValidate("query", listTemplatesQuerySchema), async (c) => {
    const templates = await services.template.listTemplates(
      c.get("principal"),
      c.req.valid("query").kind,
    );
    return c.json({ templates });
  });

  router.post("/templates", zValidate("json", createDocumentTemplateInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.createTemplate,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.patch(
    "/templates/:id",
    zValidate("param", templateIdParamSchema),
    zValidate("json", updateDocumentTemplateInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.updateTemplate,
        c.get("principal"),
        {
          templateId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete("/templates/:id", zValidate("param", templateIdParamSchema), async (c) => {
    const templateId = c.req.valid("param").id;
    const result = await commandPipeline.run(
      commands.deleteTemplate,
      c.get("principal"),
      { templateId },
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post(
    "/templates/:id/apply",
    zValidate("param", templateIdParamSchema),
    zValidate("json", applyDocumentTemplateInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.applyTemplate,
        c.get("principal"),
        {
          templateId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.get("/saved-views", async (c) => {
    const savedViews = await services.savedView.listViews(c.get("principal"));
    return c.json({ savedViews });
  });

  router.post("/saved-views", zValidate("json", createSavedViewInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.createSavedView,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.patch(
    "/saved-views/:id",
    zValidate("param", savedViewIdParamSchema),
    zValidate("json", updateSavedViewInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.updateSavedView,
        c.get("principal"),
        {
          savedViewId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete("/saved-views/:id", zValidate("param", savedViewIdParamSchema), async (c) => {
    const savedViewId = c.req.valid("param").id;
    const result = await commandPipeline.run(
      commands.deleteSavedView,
      c.get("principal"),
      { savedViewId },
      c.get("execCtx"),
    );
    return c.json(result);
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
    const result = await commandPipeline.run(
      commands.createPublicSite,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.patch(
    "/public-sites/:id",
    zValidate("param", publicSiteIdParamSchema),
    zValidate("json", updatePublicSiteInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.updatePublicSite,
        c.get("principal"),
        {
          siteId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete("/public-sites/:id", zValidate("param", publicSiteIdParamSchema), async (c) => {
    const siteId = c.req.valid("param").id;
    const result = await commandPipeline.run(
      commands.deletePublicSite,
      c.get("principal"),
      { siteId },
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.get(
    "/public-sites/:id/export.zip",
    zValidate("param", publicSiteIdParamSchema),
    async (c) => {
      const { origin, prefix } = resolveForwardedBaseUrl(
        c.req.raw,
        configuredBasePath,
        undefined,
        forwardedTrust,
      );
      const { filename, bytes } = await services.publicSite.exportPublicSiteZip(
        c.get("principal"),
        c.req.valid("param").id,
        { origin, basePath: prefix },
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
