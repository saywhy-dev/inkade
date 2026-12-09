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
  updateContextPackInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import { resolveForwardedOrigin, type ForwardedTrust } from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerContextPackRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
  forwardedTrust?: ForwardedTrust,
): void {
  router.get("/context-packs", async (c) => {
    const result = await dispatcher.dispatch({
      op: "list_context_packs",
      principal: c.get("principal"),
      input: {},
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post("/context-packs", zValidate("json", createContextPackInputSchema), async (c) => {
    const pack = await services.contextPack.createPack(c.get("principal"), c.req.valid("json"));
    return c.json({ pack }, 201);
  });

  router.get(
    "/context-packs/:slug",
    zValidate("param", contextPackSlugParamSchema),
    zValidate("query", readContextPackQuerySchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "read_context_pack",
        principal: c.get("principal"),
        input: {
          slug: c.req.valid("param").slug,
          maxTokens: c.req.valid("query").maxTokens,
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.patch(
    "/context-packs/:id",
    zValidate("param", contextPackIdParamSchema),
    zValidate("json", updateContextPackInputSchema),
    async (c) => {
      const pack = await services.contextPack.updatePack(
        c.get("principal"),
        c.req.valid("param").id,
        c.req.valid("json"),
      );
      return c.json({ pack });
    },
  );

  router.delete("/context-packs/:id", zValidate("param", contextPackIdParamSchema), async (c) => {
    const { id } = c.req.valid("param");
    await services.contextPack.deletePack(c.get("principal"), id);
    return c.json({ deleted: true, id });
  });

  router.get("/connect/status", async (c) => {
    const origin = resolveForwardedOrigin(c.req.raw, undefined, forwardedTrust);
    const status = await services.contextPack.getConnectStatus(c.get("principal"), origin);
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
