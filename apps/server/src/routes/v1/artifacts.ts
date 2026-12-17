import type { Hono } from "hono";
import {
  createDocumentArtifactEndpoint,
  deleteArtifactEndpoint,
  getArtifactEndpoint,
  getArtifactRuntimeConfigEndpoint,
  issueArtifactSandboxTicketEndpoint,
  listDocumentArtifactsEndpoint,
  submitArtifactCommentEndpoint,
  updateArtifactEndpoint,
  validateArtifactEndpoint,
} from "@inkade/core/contracts";
import {
  createDocumentArtifactInputSchema,
  documentArtifactIdParamSchema,
  documentIdParamSchema,
  submitArtifactCommentInputSchema,
  updateDocumentArtifactInputSchema,
  validateDocumentArtifactInputSchema,
} from "@inkade/core/validators";
import {
  extractClientOriginFromHeaders,
  resolveForwardedOrigin,
  type ForwardedTrust,
} from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
} from "../contract-route.ts";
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

  router.get(
    v1Subpath(listDocumentArtifactsEndpoint),
    validateContractParam(documentIdParamSchema),
    async (c) => {
      const artifacts = await services.artifact.listArtifacts(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, listDocumentArtifactsEndpoint, { artifacts });
    },
  );

  router.post(
    v1Subpath(createDocumentArtifactEndpoint),
    validateContractParam(documentIdParamSchema),
    validateContractJson(createDocumentArtifactInputSchema),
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
      return contractJson(c, createDocumentArtifactEndpoint, result, 201);
    },
  );

  router.get(v1Subpath(getArtifactRuntimeConfigEndpoint), (c) => {
    return contractJson(c, getArtifactRuntimeConfigEndpoint, services.artifact.getRuntimeConfigStatus());
  });

  router.post(
    v1Subpath(validateArtifactEndpoint),
    validateContractJson(validateDocumentArtifactInputSchema),
    (c) => {
      const result = services.artifact.validateArtifact(c.req.valid("json"));
      return contractJson(c, validateArtifactEndpoint, result);
    },
  );

  router.get(
    v1Subpath(getArtifactEndpoint),
    validateContractParam(documentArtifactIdParamSchema),
    async (c) => {
      const artifact = await services.artifact.getArtifact(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, getArtifactEndpoint, { artifact });
    },
  );

  router.patch(
    v1Subpath(updateArtifactEndpoint),
    validateContractParam(documentArtifactIdParamSchema),
    validateContractJson(updateDocumentArtifactInputSchema),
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
      return contractJson(c, updateArtifactEndpoint, result);
    },
  );

  router.delete(
    v1Subpath(deleteArtifactEndpoint),
    validateContractParam(documentArtifactIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { artifactId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, deleteArtifactEndpoint, result);
    },
  );

  router.post(
    v1Subpath(issueArtifactSandboxTicketEndpoint),
    validateContractParam(documentArtifactIdParamSchema),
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
      return contractJson(c, issueArtifactSandboxTicketEndpoint, ticket, 201);
    },
  );

  router.post(
    v1Subpath(submitArtifactCommentEndpoint),
    validateContractParam(documentArtifactIdParamSchema),
    validateContractJson(submitArtifactCommentInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.comment,
        c.get("principal"),
        { artifactId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, submitArtifactCommentEndpoint, result, 201);
    },
  );
}
