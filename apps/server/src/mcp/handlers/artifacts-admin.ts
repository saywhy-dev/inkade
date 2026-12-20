import { ARTIFACT_DEFAULT_HEIGHT_PX } from "@inkade/core";
import { projectDocumentReceiptForMcp } from "../projections.ts";
import {
  projectArtifactForMcp,
  projectArtifactValidationForMcp,
  projectAuditLogForMcp,
} from "../projections-docs.ts";
import { stampAuditSinkDocument, type McpToolExecutionDeps, type McpToolHandlerMap } from "./types.ts";

export function createArtifactAdminHandlers(
  deps: McpToolExecutionDeps,
): Pick<
  McpToolHandlerMap,
  "validate_document_artifact" | "upsert_document_artifact" | "get_audit_logs"
> {
  const { services } = deps;

  return {
    validate_document_artifact: (_principal, args) => {
      const validation = services.artifact.validateArtifact({
        htmlSource: args.htmlSource,
        capabilities: args.capabilities ?? {},
      });
      return Promise.resolve({
        valid: validation.valid,
        byteSize: validation.byteSize,
        title: validation.title,
        errors: [...validation.errors],
        warnings: [...validation.warnings],
      });
    },

    upsert_document_artifact: async (principal, args, ctx) => {
      if (args.artifactId !== undefined) {
        const res = await services.artifact.updateArtifact(
          principal,
          args.artifactId,
          {
            ifMatchSha256: args.ifMatchSha256,
            title: args.title,
            htmlSource: args.htmlSource,
            capabilities: args.capabilities,
            sources: args.sources,
            fallbackMarkdown: args.fallbackMarkdown,
            heightPx: args.heightPx ?? ARTIFACT_DEFAULT_HEIGHT_PX,
          },
          { requireIfMatch: true, ctx },
        );
        if (ctx.auditSink) {
          ctx.auditSink.documentId = res.artifact.documentId;
        }
        return {
          action: "updated",
          artifact: projectArtifactForMcp(res.artifact),
          validation: projectArtifactValidationForMcp(res.validation),
        };
      }

      const res = await services.artifact.createArtifact(
        principal,
        args.documentId,
        {
          title: args.title,
          htmlSource: args.htmlSource,
          capabilities: args.capabilities ?? {},
          sources: args.sources ?? [],
          fallbackMarkdown: args.fallbackMarkdown,
          heightPx: args.heightPx ?? ARTIFACT_DEFAULT_HEIGHT_PX,
          appendFenceToDocument: args.appendFenceToDocument ?? true,
        },
        ctx,
      );
      if (res.document) {
        stampAuditSinkDocument(ctx, res.document);
      } else if (ctx.auditSink) {
        ctx.auditSink.documentId = res.artifact.documentId;
      }
      return {
        action: "created",
        artifact: projectArtifactForMcp(res.artifact),
        ...(res.document ? { document: projectDocumentReceiptForMcp(res.document) } : {}),
        fenceMarkdown: res.fenceMarkdown,
        validation: projectArtifactValidationForMcp(res.validation),
      };
    },

    get_audit_logs: async (principal, args) => {
      const auditLogs = await services.audit.listLogs(principal, args);
      return {
        auditLogs: auditLogs.map(projectAuditLogForMcp),
      };
    },
  };
}
