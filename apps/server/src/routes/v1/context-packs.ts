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
  updateContextPackInputSchema,
} from "@inkade/core";
import { resolveForwardedBaseUrl, type ForwardedTrust } from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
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
      write: async (principal, input, execCtx) => {
        const { packId, ...patch } = input;
        return { pack: await contextPack.updatePack(principal, packId, patch, execCtx) };
      },
    }),

    remove: restWriteCommand<
      { readonly packId: Parameters<InkadeServices["contextPack"]["deletePack"]>[1] },
      { readonly deleted: true; readonly id: string }
    >({
      kind: "context_pack.delete",
      auditAction: "delete_context_pack",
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

  router.get("/context-packs", async (c) => {
    const packs = await services.contextPack.listPacks(c.get("principal"));
    return c.json({ packs });
  });

  router.post("/context-packs", zValidate("json", createContextPackInputSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.create,
      c.get("principal"),
      c.req.valid("json"),
      c.get("execCtx"),
    );
    return c.json(result, 201);
  });

  router.post(
    "/context-packs/render-adhoc",
    zValidate("json", renderAdhocContextPackInputSchema),
    async (c) => {
      const rendered = await services.contextPack.renderAdhoc(c.get("principal"), c.req.valid("json"));
      return c.json(rendered);
    },
  );

  router.get(
    "/context-packs/:slug",
    zValidate("param", contextPackSlugParamSchema),
    zValidate("query", readContextPackQuerySchema),
    async (c) => {
      const result = await services.contextPack.renderPackBySlug(
        c.get("principal"),
        c.req.valid("param").slug,
        c.req.valid("query").maxTokens,
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.patch(
    "/context-packs/:id",
    zValidate("param", contextPackIdParamSchema),
    zValidate("json", updateContextPackInputSchema),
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
      return c.json(result);
    },
  );

  router.delete("/context-packs/:id", zValidate("param", contextPackIdParamSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.remove,
      c.get("principal"),
      { packId: c.req.valid("param").id },
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.get("/connect/status", async (c) => {
    const { baseUrl } = resolveForwardedBaseUrl(
      c.req.raw,
      configuredBasePath,
      undefined,
      forwardedTrust,
    );
    const status = await services.contextPack.getConnectStatus(c.get("principal"), baseUrl);
    return c.json(status);
  });

  router.get("/connect/plugins/archive", async () => {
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
