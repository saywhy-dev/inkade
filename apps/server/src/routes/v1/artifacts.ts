import type { Hono } from "hono";
import {
  CREATE_DOCUMENT_ARTIFACT_ENDPOINT,
  DELETE_ARTIFACT_ENDPOINT,
  GET_ARTIFACT_ENDPOINT,
  GET_ARTIFACT_RUNTIME_CONFIG_ENDPOINT,
  ISSUE_ARTIFACT_SANDBOX_TICKET_ENDPOINT,
  LIST_DOCUMENT_ARTIFACTS_ENDPOINT,
  SUBMIT_ARTIFACT_COMMENT_ENDPOINT,
  UPDATE_ARTIFACT_ENDPOINT,
  VALIDATE_ARTIFACT_ENDPOINT,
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
    v1Subpath(LIST_DOCUMENT_ARTIFACTS_ENDPOINT),
    validateContractParam(LIST_DOCUMENT_ARTIFACTS_ENDPOINT, documentIdParamSchema),
    async (c) => {
      const artifacts = await services.artifact.listArtifacts(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, LIST_DOCUMENT_ARTIFACTS_ENDPOINT, { artifacts });
    },
  );

  router.post(
    v1Subpath(CREATE_DOCUMENT_ARTIFACT_ENDPOINT),
    validateContractParam(CREATE_DOCUMENT_ARTIFACT_ENDPOINT, documentIdParamSchema),
    validateContractJson(CREATE_DOCUMENT_ARTIFACT_ENDPOINT, createDocumentArtifactInputSchema),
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
      return contractJson(c, CREATE_DOCUMENT_ARTIFACT_ENDPOINT, result, 201);
    },
  );

  router.get(v1Subpath(GET_ARTIFACT_RUNTIME_CONFIG_ENDPOINT), (c) => {
    return contractJson(c, GET_ARTIFACT_RUNTIME_CONFIG_ENDPOINT, services.artifact.getRuntimeConfigStatus());
  });

  router.post(
    v1Subpath(VALIDATE_ARTIFACT_ENDPOINT),
    validateContractJson(VALIDATE_ARTIFACT_ENDPOINT, validateDocumentArtifactInputSchema),
    (c) => {
      const result = services.artifact.validateArtifact(c.req.valid("json"));
      return contractJson(c, VALIDATE_ARTIFACT_ENDPOINT, result);
    },
  );

  router.get(
    v1Subpath(GET_ARTIFACT_ENDPOINT),
    validateContractParam(GET_ARTIFACT_ENDPOINT, documentArtifactIdParamSchema),
    async (c) => {
      const artifact = await services.artifact.getArtifact(
        c.get("principal"),
        c.req.valid("param").id,
      );
      return contractJson(c, GET_ARTIFACT_ENDPOINT, { artifact });
    },
  );

  router.patch(
    v1Subpath(UPDATE_ARTIFACT_ENDPOINT),
    validateContractParam(UPDATE_ARTIFACT_ENDPOINT, documentArtifactIdParamSchema),
    validateContractJson(UPDATE_ARTIFACT_ENDPOINT, updateDocumentArtifactInputSchema),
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
      return contractJson(c, UPDATE_ARTIFACT_ENDPOINT, result);
    },
  );

  router.delete(
    v1Subpath(DELETE_ARTIFACT_ENDPOINT),
    validateContractParam(DELETE_ARTIFACT_ENDPOINT, documentArtifactIdParamSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.remove,
        c.get("principal"),
        { artifactId: c.req.valid("param").id },
        c.get("execCtx"),
      );
      return contractJson(c, DELETE_ARTIFACT_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(ISSUE_ARTIFACT_SANDBOX_TICKET_ENDPOINT),
    validateContractParam(ISSUE_ARTIFACT_SANDBOX_TICKET_ENDPOINT, documentArtifactIdParamSchema),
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
      return contractJson(c, ISSUE_ARTIFACT_SANDBOX_TICKET_ENDPOINT, ticket, 201);
    },
  );

  router.post(
    v1Subpath(SUBMIT_ARTIFACT_COMMENT_ENDPOINT),
    validateContractParam(SUBMIT_ARTIFACT_COMMENT_ENDPOINT, documentArtifactIdParamSchema),
    validateContractJson(SUBMIT_ARTIFACT_COMMENT_ENDPOINT, submitArtifactCommentInputSchema),
    async (c) => {
      const result = await commandPipeline.run(
        commands.comment,
        c.get("principal"),
        { artifactId: c.req.valid("param").id, input: c.req.valid("json") },
        c.get("execCtx"),
      );
      return contractJson(c, SUBMIT_ARTIFACT_COMMENT_ENDPOINT, result, 201);
    },
  );
}
