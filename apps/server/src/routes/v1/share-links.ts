import type { Hono } from "hono";
import {
  createShareLinkEndpoint,
  deleteShareLinkEndpoint,
  listShareLinksEndpoint,
} from "@inkade/core/contracts";
import {
  createShareLinkInputSchema,
  listShareLinksQuerySchema,
  shareLinkIdParamSchema,
} from "@inkade/core/validators";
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

export function registerShareLinkRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
): void {
  const createCommand = restWriteCommand<
    Parameters<InkadeServices["share"]["createShareLink"]>[1],
    { readonly shareLink: Awaited<ReturnType<InkadeServices["share"]["createShareLink"]>> }
  >({
    kind: "share_link.create",
    auditAction: "create_share_link",
    write: async (principal, input, execCtx) => ({
      shareLink: await services.share.createShareLink(principal, input, execCtx),
    }),
  });

  const revokeCommand = restWriteCommand<
    { readonly shareLinkId: Parameters<InkadeServices["share"]["revokeShareLink"]>[1] },
    { readonly shareLink: Awaited<ReturnType<InkadeServices["share"]["revokeShareLink"]>> }
  >({
    kind: "share_link.revoke",
    auditAction: "revoke_share_link",
    write: async (principal, input, execCtx) => ({
      shareLink: await services.share.revokeShareLink(principal, input.shareLinkId, execCtx),
    }),
  });

  router.get(
    v1Subpath(listShareLinksEndpoint),
    validateContractQuery(listShareLinksQuerySchema),
    async (c) => {
      const shareLinks = await services.share.listShareLinks(
        c.get("principal"),
        c.req.valid("query").documentId,
      );
      return contractJson(c, listShareLinksEndpoint, { shareLinks });
    },
  );

  router.post(
    v1Subpath(createShareLinkEndpoint),
    validateContractJson(createShareLinkInputSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        createCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, createShareLinkEndpoint, result, 201);
    },
  );

  router.delete(
    v1Subpath(deleteShareLinkEndpoint),
    validateContractParam(shareLinkIdParamSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        revokeCommand,
        c.get("principal"),
        { shareLinkId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, deleteShareLinkEndpoint, result);
    },
  );
}
