import type { Hono } from "hono";
import {
  applyDocumentTemplateInputSchema,
  asSpaceId,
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
  OBJECT_BLOB_ROLES,
} from "@inkade/core";
import {
  DELETE_PUBLIC_SITE_ENDPOINT,
  DELETE_SAVED_VIEW_ENDPOINT,
  DELETE_TEMPLATE_ENDPOINT,
  GET_PUBLIC_SITES_ENDPOINT,
  GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT,
  GET_SAVED_VIEWS_ENDPOINT,
  GET_SPACES_ENDPOINT,
  GET_SPACE_ENDPOINT,
  GET_SPACE_SUMMARY_ENDPOINT,
  GET_TEMPLATES_ENDPOINT,
  PATCH_PUBLIC_SITE_ENDPOINT,
  PATCH_SAVED_VIEW_ENDPOINT,
  PATCH_SPACE_ENDPOINT,
  PATCH_TEMPLATE_ENDPOINT,
  POST_PUBLIC_SITES_ENDPOINT,
  POST_SAVED_VIEWS_ENDPOINT,
  POST_SPACES_ENDPOINT,
  POST_SPACE_ARCHIVE_ENDPOINT,
  POST_TEMPLATES_ENDPOINT,
  POST_TEMPLATE_APPLY_ENDPOINT,
  POST_VIEWS_QUERY_ENDPOINT,
} from "@inkade/core/contracts";
import { defineCommand } from "../../application/command-contract.ts";
import { resolveForwardedBaseUrl, type ForwardedTrust } from "../../lib/forwarded-origin.ts";
import { computeRequestHash, readIdempotencyKey } from "../../services/idempotency-service.ts";
import type { InkadeServices } from "../../services/index.ts";
import { rethrowAsResourceNotFound } from "../../services/scope-guard.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { buildDownloadHeaders } from "../http-io.ts";
import { replayOrNull, restWriteCommand } from "./write-command.ts";

interface SpaceCreateRestInput {
  readonly input: Parameters<InkadeServices["space"]["createSpace"]>[1];
  readonly idempotencyKey?: string | null | undefined;
  readonly requestHash?: string | undefined;
}

interface SpaceCreateOutcome {
  readonly space: Awaited<ReturnType<InkadeServices["space"]["createSpace"]>>;
  readonly replayed: boolean;
}

/**
 * Mutating space / template / saved-view / public-site routes, each bound to the pipeline.
 * Spaces, templates, and saved views all append `sync_changelog` rows via `recordSyncChangeSync`,
 * so they request `sync.poke`; public sites are online-only and declare `mutatesSync: false`.
 */
function createSpaceRouteCommands(services: InkadeServices) {
  const { space, template, savedView, publicSite } = services;

  return {
    create: defineCommand<SpaceCreateRestInput, undefined, SpaceCreateOutcome>({
      kind: "space.create",
      auditAction: "create_space",
      mutatesSync: true,
      auditTarget: ({ input }) => ({ spaceId: input.input.parentId ?? null }),
      idempotency: ({ principal, input }) => {
        if (input.idempotencyKey === undefined || input.idempotencyKey === null) return undefined;
        return {
          key: input.idempotencyKey,
          scope: "create_space",
          ...(input.requestHash !== undefined ? { requestHash: input.requestHash } : {}),
          resourceId: (outcome: SpaceCreateOutcome) => outcome.space.id,
          serializeResponse: (outcome: SpaceCreateOutcome) => ({
            resourceId: outcome.space.id,
            version: 1,
          }),
          replay: async (record: { readonly resourceId: string | null }) => {
            const resourceId = record.resourceId;
            if (resourceId === null) return null;
            const existing = await replayOrNull(() =>
              space.getSpace(principal, asSpaceId(resourceId)),
            );
            return existing === null ? null : { space: existing, replayed: true };
          },
        };
      },
      commit: async ({ principal, input, execCtx }) => {
        const created = await space.createSpace(principal, input.input, execCtx);
        const sink = execCtx.auditSink;
        if (sink) {
          sink.spaceId = created.id;
          sink.resource = `space:${created.id}`;
          sink.summary = `Created space "${created.name}"`;
        }
        return { space: created, replayed: false };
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
      { readonly deleted: true; readonly id: Parameters<InkadeServices["template"]["deleteTemplate"]>[1] }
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
      { readonly deleted: true; readonly id: Parameters<InkadeServices["savedView"]["deleteView"]>[1] }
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
      mutatesSync: false,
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
      mutatesSync: false,
      write: async (principal, input) => {
        const { siteId, ...patch } = input;
        return { site: await publicSite.updatePublicSite(principal, siteId, patch) };
      },
    }),

    deletePublicSite: restWriteCommand<
      { readonly siteId: Parameters<InkadeServices["publicSite"]["deletePublicSite"]>[1] },
      { readonly deleted: true; readonly id: Parameters<InkadeServices["publicSite"]["deletePublicSite"]>[1] }
    >({
      kind: "public_site.delete",
      auditAction: "delete_public_site",
      mutatesSync: false,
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

  router.get(
    v1Subpath(GET_SPACES_ENDPOINT),
    validateContractQuery(GET_SPACES_ENDPOINT, listSpacesQuerySchema),
    async (c) => {
      const spaces = await services.space.listSpaces(c.get("principal"), {
        includeArchived: c.req.valid("query").includeArchived,
      });
      return contractJson(c, GET_SPACES_ENDPOINT, { spaces });
    },
  );

  router.post(
    v1Subpath(POST_SPACES_ENDPOINT),
    validateContractJson(POST_SPACES_ENDPOINT, createSpaceInputSchema),
    async (c) => {
      const idempotencyKey = readIdempotencyKey(c.req.raw.headers);
      const input = c.req.valid("json");
      const outcome = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        {
          input,
          ...(idempotencyKey !== null
            ? { idempotencyKey, requestHash: computeRequestHash(input) }
            : {}),
        },
        c.get("execCtx"),
      );
      return contractJson(
        c,
        POST_SPACES_ENDPOINT,
        { space: outcome.space },
        outcome.replayed ? 200 : 201,
      );
    },
  );

  router.get(
    v1Subpath(GET_SPACE_ENDPOINT),
    validateContractParam(GET_SPACE_ENDPOINT, spaceIdParamSchema),
    async (c) => {
      const spaceId = c.req.valid("param").id;
      try {
        const space = await services.space.getSpace(c.get("principal"), spaceId);
        return contractJson(c, GET_SPACE_ENDPOINT, { space });
      } catch (err) {
        rethrowAsResourceNotFound(err, `Space "${spaceId}" not found`);
      }
    },
  );

  router.get(
    v1Subpath(GET_SPACE_SUMMARY_ENDPOINT),
    validateContractParam(GET_SPACE_SUMMARY_ENDPOINT, spaceIdParamSchema),
    async (c) => {
      const spaceId = c.req.valid("param").id;
      try {
        const summary = await services.space.getSpaceSummary(c.get("principal"), spaceId);
        return contractJson(c, GET_SPACE_SUMMARY_ENDPOINT, summary);
      } catch (err) {
        rethrowAsResourceNotFound(err, `Space "${spaceId}" not found`);
      }
    },
  );

  router.patch(
    v1Subpath(PATCH_SPACE_ENDPOINT),
    validateContractParam(PATCH_SPACE_ENDPOINT, spaceIdParamSchema),
    validateContractJson(PATCH_SPACE_ENDPOINT, updateSpaceInputSchema),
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
      return contractJson(c, PATCH_SPACE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_SPACE_ARCHIVE_ENDPOINT),
    validateContractParam(POST_SPACE_ARCHIVE_ENDPOINT, spaceIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.archive,
        c.get("principal"),
        { spaceId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, POST_SPACE_ARCHIVE_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_TEMPLATES_ENDPOINT),
    validateContractQuery(GET_TEMPLATES_ENDPOINT, listTemplatesQuerySchema),
    async (c) => {
      const templates = await services.template.listTemplates(
        c.get("principal"),
        c.req.valid("query").kind,
      );
      return contractJson(c, GET_TEMPLATES_ENDPOINT, { templates });
    },
  );

  router.post(
    v1Subpath(POST_TEMPLATES_ENDPOINT),
    validateContractJson(POST_TEMPLATES_ENDPOINT, createDocumentTemplateInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.createTemplate,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_TEMPLATES_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_TEMPLATE_ENDPOINT),
    validateContractParam(PATCH_TEMPLATE_ENDPOINT, templateIdParamSchema),
    validateContractJson(PATCH_TEMPLATE_ENDPOINT, updateDocumentTemplateInputSchema),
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
      return contractJson(c, PATCH_TEMPLATE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_TEMPLATE_ENDPOINT),
    validateContractParam(DELETE_TEMPLATE_ENDPOINT, templateIdParamSchema),
    async (c) => {
      const templateId = c.req.valid("param").id;
      const result = await commandPipeline.run(
        commands.deleteTemplate,
        c.get("principal"),
        { templateId },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_TEMPLATE_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_TEMPLATE_APPLY_ENDPOINT),
    validateContractParam(POST_TEMPLATE_APPLY_ENDPOINT, templateIdParamSchema),
    validateContractJson(POST_TEMPLATE_APPLY_ENDPOINT, applyDocumentTemplateInputSchema),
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
      return contractJson(c, POST_TEMPLATE_APPLY_ENDPOINT, result, 201);
    },
  );

  router.get(v1Subpath(GET_SAVED_VIEWS_ENDPOINT), async (c) => {
    const savedViews = await services.savedView.listViews(c.get("principal"));
    return contractJson(c, GET_SAVED_VIEWS_ENDPOINT, { savedViews });
  });

  router.post(
    v1Subpath(POST_SAVED_VIEWS_ENDPOINT),
    validateContractJson(POST_SAVED_VIEWS_ENDPOINT, createSavedViewInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.createSavedView,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_SAVED_VIEWS_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_SAVED_VIEW_ENDPOINT),
    validateContractParam(PATCH_SAVED_VIEW_ENDPOINT, savedViewIdParamSchema),
    validateContractJson(PATCH_SAVED_VIEW_ENDPOINT, updateSavedViewInputSchema),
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
      return contractJson(c, PATCH_SAVED_VIEW_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_SAVED_VIEW_ENDPOINT),
    validateContractParam(DELETE_SAVED_VIEW_ENDPOINT, savedViewIdParamSchema),
    async (c) => {
      const savedViewId = c.req.valid("param").id;
      const result = await commandPipeline.run(
        commands.deleteSavedView,
        c.get("principal"),
        { savedViewId },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_SAVED_VIEW_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_VIEWS_QUERY_ENDPOINT),
    validateContractJson(POST_VIEWS_QUERY_ENDPOINT, viewQueryRequestSchema),
    async (c) => {
      const result = await services.viewQuery.queryView(c.get("principal"), c.req.valid("json"));
      return contractJson(c, POST_VIEWS_QUERY_ENDPOINT, result);
    },
  );

  router.get(v1Subpath(GET_PUBLIC_SITES_ENDPOINT), async (c) => {
    const sites = await services.publicSite.listPublicSites(c.get("principal"));
    return contractJson(c, GET_PUBLIC_SITES_ENDPOINT, { sites });
  });

  router.post(
    v1Subpath(POST_PUBLIC_SITES_ENDPOINT),
    validateContractJson(POST_PUBLIC_SITES_ENDPOINT, createPublicSiteInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.createPublicSite,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_PUBLIC_SITES_ENDPOINT, result, 201);
    },
  );

  router.patch(
    v1Subpath(PATCH_PUBLIC_SITE_ENDPOINT),
    validateContractParam(PATCH_PUBLIC_SITE_ENDPOINT, publicSiteIdParamSchema),
    validateContractJson(PATCH_PUBLIC_SITE_ENDPOINT, updatePublicSiteInputSchema),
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
      return contractJson(c, PATCH_PUBLIC_SITE_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_PUBLIC_SITE_ENDPOINT),
    validateContractParam(DELETE_PUBLIC_SITE_ENDPOINT, publicSiteIdParamSchema),
    async (c) => {
      const siteId = c.req.valid("param").id;
      const result = await commandPipeline.run(
        commands.deletePublicSite,
        c.get("principal"),
        { siteId },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_PUBLIC_SITE_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT),
    validateContractParam(GET_PUBLIC_SITE_EXPORT_ZIP_ENDPOINT, publicSiteIdParamSchema),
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
          disposition: OBJECT_BLOB_ROLES.byKey.Attachment,
          fallbackFilename: "site-export.zip",
        }),
      });
    },
  );
}
