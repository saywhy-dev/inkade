import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import type { Hono } from "hono";
import {
  contextPackIdParamSchema,
  contextPackSlugParamSchema,
  createContextPackInputSchema,
  InkadeError,
  readContextPackQuerySchema,
  renderAdhocContextPackInputSchema,
  type ContextPackId,
  updateContextPackInputSchema,
} from "@inkade/core";
import {
  DELETE_CONTEXT_PACK_ENDPOINT,
  GET_CONNECT_PLUGINS_ARCHIVE_ENDPOINT,
  GET_CONNECT_STATUS_ENDPOINT,
  GET_CONTEXT_PACKS_ENDPOINT,
  GET_CONTEXT_PACK_BY_SLUG_ENDPOINT,
  PATCH_CONTEXT_PACK_ENDPOINT,
  POST_CONTEXT_PACKS_ENDPOINT,
  POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT,
} from "@inkade/core/contracts";
import { resolveForwardedBaseUrl, type ForwardedTrust } from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

function createContextPackRouteCommands(services: InkadeServices) {
  const { contextPack } = services;

  return {
    create: restWriteCommand<
      Parameters<InkadeServices["contextPack"]["createPack"]>[1],
      { readonly pack: Awaited<ReturnType<InkadeServices["contextPack"]["createPack"]>> }
    >({
      kind: "context_pack.create",
      auditAction: "create_context_pack",
      mutatesSync: true,
      write: async (principal, input, execCtx) => ({
        pack: await contextPack.createPack(principal, input, execCtx),
      }),
    }),

    update: restWriteCommand<
      { readonly packId: Parameters<InkadeServices["contextPack"]["updatePack"]>[1] } & Parameters<
        InkadeServices["contextPack"]["updatePack"]
      >[2],
      { readonly pack: Awaited<ReturnType<InkadeServices["contextPack"]["updatePack"]>> }
    >({
      kind: "context_pack.update",
      auditAction: "update_context_pack",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        const { packId, ...patch } = input;
        return { pack: await contextPack.updatePack(principal, packId, patch, execCtx) };
      },
    }),

    remove: restWriteCommand<
      { readonly packId: ContextPackId },
      { readonly deleted: true; readonly id: ContextPackId }
    >({
      kind: "context_pack.delete",
      auditAction: "delete_context_pack",
      mutatesSync: true,
      write: async (principal, input, execCtx) => {
        await contextPack.deletePack(principal, input.packId, execCtx);
        return { deleted: true, id: input.packId };
      },
    }),
  };
}

export function registerContextPackRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  forwardedTrust?: ForwardedTrust,
  configuredBasePath = "",
): void {
  const commands = createContextPackRouteCommands(services);
  const { commandPipeline } = services;

  router.get(v1Subpath(GET_CONTEXT_PACKS_ENDPOINT), async (c) => {
    const packs = await services.contextPack.listPacks(c.get("principal"));
    return contractJson(c, GET_CONTEXT_PACKS_ENDPOINT, { packs });
  });

  router.post(
    v1Subpath(POST_CONTEXT_PACKS_ENDPOINT),
    validateContractJson(POST_CONTEXT_PACKS_ENDPOINT, createContextPackInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_CONTEXT_PACKS_ENDPOINT, result, 201);
    },
  );

  router.post(
    v1Subpath(POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT),
    validateContractJson(POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT, renderAdhocContextPackInputSchema),
    async (c) => {
      const rendered = await services.contextPack.renderAdhoc(c.get("principal"), c.req.valid("json"));
      return contractJson(c, POST_CONTEXT_PACK_RENDER_ADHOC_ENDPOINT, rendered);
    },
  );

  router.get(
    v1Subpath(GET_CONTEXT_PACK_BY_SLUG_ENDPOINT),
    validateContractParam(GET_CONTEXT_PACK_BY_SLUG_ENDPOINT, contextPackSlugParamSchema),
    validateContractQuery(GET_CONTEXT_PACK_BY_SLUG_ENDPOINT, readContextPackQuerySchema),
    async (c) => {
      const result = await services.contextPack.renderPackBySlug(
        c.get("principal"),
        c.req.valid("param").slug,
        c.req.valid("query").maxTokens,
        c.get("execCtx"),
      );
      return contractJson(c, GET_CONTEXT_PACK_BY_SLUG_ENDPOINT, result);
    },
  );

  router.patch(
    v1Subpath(PATCH_CONTEXT_PACK_ENDPOINT),
    validateContractParam(PATCH_CONTEXT_PACK_ENDPOINT, contextPackIdParamSchema),
    validateContractJson(PATCH_CONTEXT_PACK_ENDPOINT, updateContextPackInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          packId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return contractJson(c, PATCH_CONTEXT_PACK_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_CONTEXT_PACK_ENDPOINT),
    validateContractParam(DELETE_CONTEXT_PACK_ENDPOINT, contextPackIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { packId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_CONTEXT_PACK_ENDPOINT, result);
    },
  );

  router.get(v1Subpath(GET_CONNECT_STATUS_ENDPOINT), async (c) => {
    const { baseUrl } = resolveForwardedBaseUrl(
      c.req.raw,
      configuredBasePath,
      undefined,
      forwardedTrust,
    );
    const status = await services.contextPack.getConnectStatus(c.get("principal"), baseUrl);
    return contractJson(c, GET_CONNECT_STATUS_ENDPOINT, status);
  });

  router.get(v1Subpath(GET_CONNECT_PLUGINS_ARCHIVE_ENDPOINT), async () => {
    const configuredPath = process.env.INKADE_PLUGINS_ZIP_PATH?.trim();
    const candidatePaths = [
      ...(configuredPath ? [resolve(configuredPath)] : []),
      resolve(import.meta.dir, "../../../../../dist/ade-plugins/inkade-ade-plugins.zip"),
      resolve(process.cwd(), "dist/ade-plugins/inkade-ade-plugins.zip"),
    ];
    const archivePath = candidatePaths.find((candidate) => existsSync(candidate));
    if (!archivePath) {
      throw new InkadeError(
        "NOT_FOUND",
        "ADE plugin bundle archive not built yet. Run `bun run build:plugins` first.",
      );
    }
    const bytes = await readFile(archivePath);
    return new Response(new Uint8Array(bytes), {
      status: 200,
      headers: {
        "content-type": "application/zip",
        "content-disposition": 'attachment; filename="inkade-ade-plugins.zip"',
        "cache-control": "no-cache",
      },
    });
  });
}
