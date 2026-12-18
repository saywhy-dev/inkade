import type { Hono } from "hono";
import { INGEST_CLIP_URL_ENDPOINT, LOOKUP_CLIP_ENDPOINT } from "@inkade/core/contracts";
import { clipLookupQuerySchema, ingestClipUrlInputSchema } from "@inkade/core/validators";
import { defineCommand } from "../../application/command-contract.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractQuery,
} from "../contract-route.ts";

export function registerClipRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  // Clipping is dominated by external HTTP (main page, Tier-2 renderer, up to 20 mirrored images).
  // `prepareClipIngest` performs every fetch into memory buffers outside the write lock, so
  // `commitClipIngest` only runs the document/attachment writes inside `BEGIN IMMEDIATE`.
  const ingestCommand = defineCommand<
    Parameters<InkadeServices["clipper"]["prepareClipIngest"]>[1],
    Awaited<ReturnType<InkadeServices["clipper"]["prepareClipIngest"]>>,
    Awaited<ReturnType<InkadeServices["clipper"]["commitClipIngest"]>>
  >({
    kind: "clip.ingest_url",
    auditAction: "clip_url",
    mutating: true,
    mutatesSync: true,
    auditTarget: ({ input }) => ({ spaceId: input.spaceId ?? null }),
    prepare: ({ principal, input }) => services.clipper.prepareClipIngest(principal, input),
    commit: ({ principal, input, prepared, execCtx }) =>
      services.clipper.commitClipIngest(principal, input, prepared, execCtx),
  });

  router.get(
    v1Subpath(LOOKUP_CLIP_ENDPOINT),
    validateContractQuery(LOOKUP_CLIP_ENDPOINT, clipLookupQuerySchema),
    async (c) => {
      const { url } = c.req.valid("query");
      const result = await services.clipper.lookupByUrl(c.get("principal"), url);
      return contractJson(c, LOOKUP_CLIP_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(INGEST_CLIP_URL_ENDPOINT),
    validateContractJson(INGEST_CLIP_URL_ENDPOINT, ingestClipUrlInputSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        ingestCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, INGEST_CLIP_URL_ENDPOINT, result, 201);
    },
  );
}
