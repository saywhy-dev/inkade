import type { Hono } from "hono";
import { previewPublicSiteInputSchema } from "@inkade/core";
import {
  CREATE_SHARE_LINK_ENDPOINT,
  DELETE_SHARE_LINK_ENDPOINT,
  LIST_SHARE_LINKS_ENDPOINT,
  POST_PUBLIC_SITE_PREVIEW_ENDPOINT,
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
    mutatesSync: false,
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
    mutatesSync: false,
    write: async (principal, input, execCtx) => ({
      shareLink: await services.share.revokeShareLink(principal, input.shareLinkId, execCtx),
    }),
  });

  router.get(
    v1Subpath(LIST_SHARE_LINKS_ENDPOINT),
    validateContractQuery(LIST_SHARE_LINKS_ENDPOINT, listShareLinksQuerySchema),
    async (c) => {
      const shareLinks = await services.share.listShareLinks(
        c.get("principal"),
        c.req.valid("query").documentId,
      );
      c.header("Cache-Control", "no-store");
      return contractJson(c, LIST_SHARE_LINKS_ENDPOINT, { shareLinks });
    },
  );

  router.post(
    v1Subpath(CREATE_SHARE_LINK_ENDPOINT),
    validateContractJson(CREATE_SHARE_LINK_ENDPOINT, createShareLinkInputSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        createCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      c.header("Cache-Control", "no-store");
      return contractJson(c, CREATE_SHARE_LINK_ENDPOINT, result, 201);
    },
  );

  router.delete(
    v1Subpath(DELETE_SHARE_LINK_ENDPOINT),
    validateContractParam(DELETE_SHARE_LINK_ENDPOINT, shareLinkIdParamSchema),
    async (c) => {
      const result = await services.commandPipeline.run(
        revokeCommand,
        c.get("principal"),
        { shareLinkId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      c.header("Cache-Control", "no-store");
      return contractJson(c, DELETE_SHARE_LINK_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_PUBLIC_SITE_PREVIEW_ENDPOINT),
    validateContractJson(POST_PUBLIC_SITE_PREVIEW_ENDPOINT, previewPublicSiteInputSchema),
    async (c) => {
      const preview = await services.publicSite.previewPublicSiteScope(
        c.get("principal"),
        c.req.valid("json"),
      );
      c.header("Cache-Control", "no-store");
      return contractJson(c, POST_PUBLIC_SITE_PREVIEW_ENDPOINT, preview);
    },
  );
}
