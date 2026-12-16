import type { Hono } from "hono";
import {
  createDocumentArtifactInputSchema,
  documentArtifactIdParamSchema,
  documentIdParamSchema,
  submitArtifactCommentInputSchema,
  updateDocumentArtifactInputSchema,
  validateDocumentArtifactInputSchema,
} from "@inkade/core";
import {
  extractClientOriginFromHeaders,
  resolveForwardedOrigin,
  type ForwardedTrust,
} from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";
import { restWriteCommand } from "./write-command.ts";

function createArtifactRouteCommands(services: InkadeServices) {
  const { artifact } = services;

  return {
    create: restWriteCommand<
      { readonly documentId: Parameters<InkadeServices["artifact"]["createArtifact"]>[1] } & Parameters<
        InkadeServices["artifact"]["createArtifact"]
      >[2],
      Awaited<ReturnType<InkadeServices["artifact"]["createArtifact"]>>
    >({
      kind: "artifact.create",
      auditAction: "create_document_artifact",
      mutatesSync: true,
      auditTarget: (input) => ({ documentId: input.documentId }),
      write: (principal, input, execCtx) => {
        const { documentId, ...payload } = input;
        return artifact.createArtifact(principal, documentId, payload, execCtx);
      },
    }),

    update: restWriteCommand<
      { readonly artifactId: Parameters<InkadeServices["artifact"]["updateArtifact"]>[1] } & Parameters<
        InkadeServices["artifact"]["updateArtifact"]
      >[2],
      Awaited<ReturnType<InkadeServices["artifact"]["updateArtifact"]>>
    >({
      kind: "artifact.update",
      auditAction: "update_document_artifact",
      mutatesSync: true,
      auditTarget: (input) => ({ artifactId: input.artifactId }),
      write: (principal, input, execCtx) => {
        const { artifactId, ...patch } = input;
        return artifact.updateArtifact(principal, artifactId, patch, {
          requireIfMatch: true,
          ctx: execCtx,
        });
      },
    }),

    remove: restWriteCommand<
      { readonly artifactId: Parameters<InkadeServices["artifact"]["deleteArtifact"]>[1] },
      Awaited<ReturnType<InkadeServices["artifact"]["deleteArtifact"]>>
    >({
      kind: "artifact.delete",
      auditAction: "delete_document_artifact",
      mutatesSync: true,
      auditTarget: (input) => ({ artifactId: input.artifactId }),
      write: (principal, input, execCtx) =>
        artifact.deleteArtifact(principal, input.artifactId, execCtx),
    }),

    comment: restWriteCommand<
      {
        readonly artifactId: Parameters<InkadeServices["artifact"]["submitArtifactComment"]>[1];
        readonly input: Parameters<InkadeServices["artifact"]["submitArtifactComment"]>[2];
      },
      Awaited<ReturnType<InkadeServices["artifact"]["submitArtifactComment"]>>
    >({
      kind: "artifact.comment",
      auditAction: "submit_artifact_comment",
      mutatesSync: true,
      auditTarget: (input) => ({ artifactId: input.artifactId }),
      write: (principal, input, execCtx) =>
        artifact.submitArtifactComment(principal, input.artifactId, input.input, execCtx),
    }),
  };
}

export function registerArtifactRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  forwardedTrust?: ForwardedTrust,
): void {
  const commands = createArtifactRouteCommands(services);
  const { commandPipeline } = services;

  router.get("/documents/:id/artifacts", zValidate("param", documentIdParamSchema), async (c) => {
    const artifacts = await services.artifact.listArtifacts(
      c.get("principal"),
      c.req.valid("param").id,
    );
    return c.json({ artifacts });
  });

  router.post(
    "/documents/:id/artifacts",
    zValidate("param", documentIdParamSchema),
    zValidate("json", createDocumentArtifactInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.create,
        c.get("principal"),
        {
          documentId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );

  router.get("/artifacts/runtime-config", (c) => {
    return c.json(services.artifact.getRuntimeConfigStatus());
  });

  router.post(
    "/artifacts/validate",
    zValidate("json", validateDocumentArtifactInputSchema),
    (c) => {
      const result = services.artifact.validateArtifact(c.req.valid("json"));
      return c.json(result);
    },
  );

  router.get("/artifacts/:id", zValidate("param", documentArtifactIdParamSchema), async (c) => {
    const artifact = await services.artifact.getArtifact(
      c.get("principal"),
      c.req.valid("param").id,
    );
    return c.json({ artifact });
  });

  router.patch(
    "/artifacts/:id",
    zValidate("param", documentArtifactIdParamSchema),
    zValidate("json", updateDocumentArtifactInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.update,
        c.get("principal"),
        {
          artifactId: c.req.valid("param").id,
          ...c.req.valid("json"),
        },
        c.get("execCtx"),
      );
      return c.json(result);
    },
  );

  router.delete("/artifacts/:id", zValidate("param", documentArtifactIdParamSchema), async (c) => {
    const result = await commandPipeline.run(
      commands.remove,
      c.get("principal"),
      { artifactId: c.req.valid("param").id },
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post(
    "/artifacts/:id/sandbox-ticket",
    zValidate("param", documentArtifactIdParamSchema),
    async (c) => {
      const serverOrigin = resolveForwardedOrigin(c.req.raw, undefined, forwardedTrust);
      const clientOrigin = extractClientOriginFromHeaders(
        c.req.header("origin"),
        c.req.header("referer"),
      );
      const ticket = await services.artifact.issueSandboxTicket(
        c.get("principal"),
        c.req.valid("param").id,
        { serverOrigin, clientOrigin },
      );
      return c.json(ticket, 201);
    },
  );

  router.post(
    "/artifacts/:id/comments",
    zValidate("param", documentArtifactIdParamSchema),
    zValidate("json", submitArtifactCommentInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.comment,
        c.get("principal"),
        { artifactId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );
}
