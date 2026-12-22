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
  // Clipping is dominated by external HTTP and blob uploads. `prepareClipIngest` fetches into
  // memory outside the write lock, and `commitClipIngest` stages attachment uploads in their own
  // short transactions before opening the document transaction (`openTx: false`, like import).
  const ingestCommand = defineCommand<
    Parameters<InkadeServices["clipper"]["prepareClipIngest"]>[1],
    Awaited<ReturnType<InkadeServices["clipper"]["prepareClipIngest"]>>,
    Awaited<ReturnType<InkadeServices["clipper"]["commitClipIngest"]>>
  >({
    kind: "clip.ingest_url",
    auditAction: "clip_url",
    mutating: true,
    mutatesSync: true,
    openTx: false,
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
