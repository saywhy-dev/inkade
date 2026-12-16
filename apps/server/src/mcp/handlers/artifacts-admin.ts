import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  InkadeError,
  upsertDocumentArtifactStrictSchema,
} from "@inkade/core";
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
      const parsed = upsertDocumentArtifactStrictSchema.safeParse(args);
      if (!parsed.success) {
        throw new InkadeError("VALIDATION_ERROR", "Invalid upsert_document_artifact arguments", {
          issues: parsed.error.issues,
        });
      }
      const data = parsed.data;

      if (data.artifactId) {
        const res = await services.artifact.updateArtifact(
          principal,
          data.artifactId,
          {
            ifMatchSha256: data.ifMatchSha256,
            title: data.title,
            htmlSource: data.htmlSource,
            capabilities: data.capabilities,
            sources: data.sources,
            fallbackMarkdown: data.fallbackMarkdown,
            heightPx: data.heightPx ?? ARTIFACT_DEFAULT_HEIGHT_PX,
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

      if (!data.documentId || !data.title || !data.htmlSource || !data.fallbackMarkdown) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "documentId, title, htmlSource, and fallbackMarkdown are required when creating an artifact",
        );
      }

      const res = await services.artifact.createArtifact(
        principal,
        data.documentId,
        {
          title: data.title,
          htmlSource: data.htmlSource,
          capabilities: data.capabilities ?? {},
          sources: data.sources ?? [],
          fallbackMarkdown: data.fallbackMarkdown,
          heightPx: data.heightPx ?? ARTIFACT_DEFAULT_HEIGHT_PX,
          appendFenceToDocument: data.appendFenceToDocument ?? true,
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
