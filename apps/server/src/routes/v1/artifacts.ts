import type { Hono } from "hono";
import {
  asDocumentArtifactId,
  asDocumentId,
  createDocumentArtifactInputSchema,
  submitArtifactCommentInputSchema,
  updateDocumentArtifactInputSchema,
  validateDocumentArtifactInputSchema,
} from "@inkade/core";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import {
  extractClientOriginFromHeaders,
  resolveForwardedOrigin,
} from "../../lib/forwarded-origin.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export function registerArtifactRoutes(
  router: Hono<InkadeAppEnv>,
  services: InkadeServices,
  dispatcher: UseCaseDispatcher,
): void {
  router.get("/documents/:id/artifacts", async (c) => {
    const artifacts = await services.artifact.listArtifacts(
      c.get("principal"),
      asDocumentId(c.req.param("id")),
    );
    return c.json({ artifacts });
  });

  router.post(
    "/documents/:id/artifacts",
    zValidate("json", createDocumentArtifactInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "create_document_artifact",
        principal: c.get("principal"),
        input: {
          documentId: asDocumentId(c.req.param("id")),
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result, 201);
    },
  );

  router.get("/artifacts/runtime-config", (c) => {
    return c.json(services.artifact.getRuntimeConfigStatus());
  });

  router.post(
    "/artifacts/validate",
    zValidate("json", validateDocumentArtifactInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "validate_document_artifact",
        principal: c.get("principal"),
        input: c.req.valid("json"),
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.get("/artifacts/:id", async (c) => {
    const artifact = await services.artifact.getArtifact(
      c.get("principal"),
      asDocumentArtifactId(c.req.param("id")),
    );
    return c.json({ artifact });
  });

  router.patch(
    "/artifacts/:id",
    zValidate("json", updateDocumentArtifactInputSchema),
    async (c) => {
      const result = await dispatcher.dispatch({
        op: "update_document_artifact",
        principal: c.get("principal"),
        input: {
          artifactId: asDocumentArtifactId(c.req.param("id")),
          ...c.req.valid("json"),
        },
        ctx: c.get("execCtx"),
      });
      return c.json(result);
    },
  );

  router.delete("/artifacts/:id", async (c) => {
    const result = await services.artifact.deleteArtifact(
      c.get("principal"),
      asDocumentArtifactId(c.req.param("id")),
      c.get("execCtx"),
    );
    return c.json(result);
  });

  router.post("/artifacts/:id/sandbox-ticket", async (c) => {
    const serverOrigin = resolveForwardedOrigin(c.req.raw);
    const clientOrigin = extractClientOriginFromHeaders(
      c.req.header("origin"),
      c.req.header("referer"),
    );
    const ticket = await services.artifact.issueSandboxTicket(
      c.get("principal"),
      asDocumentArtifactId(c.req.param("id")),
      { serverOrigin, clientOrigin },
    );
    return c.json(ticket, 201);
  });

  router.post(
    "/artifacts/:id/comments",
    zValidate("json", submitArtifactCommentInputSchema),
    async (c) => {
      const result = await services.artifact.submitArtifactComment(
        c.get("principal"),
        asDocumentArtifactId(c.req.param("id")),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return c.json(result, 201);
    },
  );
}
