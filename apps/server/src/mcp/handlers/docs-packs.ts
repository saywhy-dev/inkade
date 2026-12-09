import {
  extractPendingBlocks,
  InkadeError,
  type SearchHit,
  type SemanticSearchHit,
} from "@inkade/core";
import {
  annotateHitsWithTrust,
  buildUntrustedDataNotice,
  deriveDocumentTrustTier,
} from "../../lib/trust.ts";
import {
  projectContextPackSummaryForMcp,
  projectDocumentReadForMcp,
  projectDocumentReceiptForMcp,
  projectDocumentRevisionForMcp,
  projectDocumentSummaryForMcp,
  projectOutlineNodeForMcp,
  projectRenderedContextPackForMcp,
  projectRevisionDiffForMcp,
  projectSchemaValidationForMcp,
  projectSearchHitForMcp,
  projectSpacePropertySchemaForMcp,
  projectTemplateSummaryForMcp,
  projectUploadSpecForMcp,
} from "../projections.ts";
import {
  executeUpsertDocument,
  resolveDocumentRefForMcp,
  resolveSpaceRefForMcp,
} from "../resolvers.ts";
import { stampAuditSinkDocument, type McpToolExecutionDeps, type McpToolHandlerMap } from "./types.ts";

export type DocsPacksToolNames =
  | "search_documents" | "list_documents" | "get_document" | "upsert_document" | "scaffold_document"
  | "patch_document_section" | "trash_document" | "inspect_document_revisions" | "clip_url"
  | "create_upload_url" | "get_space_schema" | "upsert_space_schema" | "get_context_pack"
  | "list_templates" | "create_from_template";

export function createDocsPacksHandlers(
  deps: McpToolExecutionDeps,
): Pick<McpToolHandlerMap, DocsPacksToolNames> {
  const { services, documentRepo } = deps;

  async function buildSchemaValidationField(
    principal: Parameters<McpToolHandlerMap["upsert_document"]>[0],
    spaceId: Parameters<typeof services.document.getSchemaValidationHints>[1],
    properties: Parameters<typeof services.document.getSchemaValidationHints>[2],
  ) {
    const validation = await services.document.getSchemaValidationHints(
      principal,
      spaceId,
      properties,
    );
    return validation ? { schemaValidation: projectSchemaValidationForMcp(validation) } : {};
  }

  return {
    search_documents: async (principal, args, ctx) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      if (resolvedSpaceId && ctx.auditSink) {
        ctx.auditSink.spaceId = resolvedSpaceId;
      }

      const searchResult =
        args.mode === "keyword"
          ? {
              mode: "keyword" as const,
              hits: await services.search.search(principal, {
                q: args.q,
                spaceId: resolvedSpaceId,
                kind: args.kind,
                tag: args.tag,
                limit: args.limit,
              }),
            }
          : await services.semanticSearch.hybridSearch(
              principal,
              {
                q: args.q,
                spaceId: resolvedSpaceId,
                kind: args.kind,
                tag: args.tag,
                limit: args.limit,
                mode: args.mode,
              },
              ctx,
            );

      const rawHits: ReadonlyArray<SearchHit | SemanticSearchHit> = searchResult.hits;
      const annotated = await annotateHitsWithTrust(documentRepo, principal, rawHits);
      return {
        mode: searchResult.mode,
        hits: annotated.hits.map((hit) =>
          projectSearchHitForMcp(hit, args.responseFormat, {
            includeScoreInConcise: args.mode !== "keyword",
          }),
        ),
        ...("provider" in searchResult
          ? { provider: searchResult.provider, model: searchResult.model }
          : {}),
        trustTier: annotated.trustTier,
        ...(annotated.untrustedDataNotice
          ? { untrustedDataNotice: annotated.untrustedDataNotice }
          : {}),
      };
    },

    list_documents: async (principal, args) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const page = await services.document.listDocumentsPage(principal, {
        spaceId: resolvedSpaceId,
        kind: args.kind,
        tag: args.tag,
        pinnedOnly: args.pinnedOnly,
        includeTrashed: args.includeTrashed,
        limit: args.limit,
        offset: args.offset,
      });
      const nextOffset = page.hasMore ? args.offset + page.documents.length : null;
      return {
        documents: page.documents.map((doc) =>
          projectDocumentSummaryForMcp(doc, args.responseFormat),
        ),
        total: page.total,
        hasMore: page.hasMore,
        nextOffset,
      };
    },

    get_document: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const document = await services.document.getDocument(principal, resolvedDocId);
      stampAuditSinkDocument(ctx, document);
      const nodes =
        document.kind === "outline"
          ? await services.outline.listNodes(principal, document.id)
          : undefined;
      const trustTier = deriveDocumentTrustTier(document);
      const untrustedDataNotice = buildUntrustedDataNotice(trustTier, document.sourceMeta);
      return {
        document: projectDocumentReadForMcp(document, {
          format: args.responseFormat,
          maxChars: args.maxChars,
        }),
        ...(nodes
          ? { nodes: nodes.map((n) => projectOutlineNodeForMcp(n, args.responseFormat)) }
          : {}),
        trustTier,
        ...(untrustedDataNotice ? { untrustedDataNotice } : {}),
      };
    },

    upsert_document: async (principal, args, ctx) => {
      const { action, document } = await executeUpsertDocument(services, principal, args, ctx);
      stampAuditSinkDocument(ctx, document);
      return {
        action,
        document: projectDocumentReceiptForMcp(document, { returnContent: args.returnContent }),
        ...(await buildSchemaValidationField(principal, document.spaceId, document.properties)),
      };
    },

    scaffold_document: async (principal, args, ctx) => {
      const resolvedSpaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      const document = await services.document.scaffoldDocument(
        principal,
        {
          spaceId: resolvedSpaceId,
          title: args.title,
          slug: args.slug,
          introMarkdown: args.introMarkdown,
          tags: [...args.tags],
          bindingId: args.bindingId,
          properties: args.properties,
          pinned: args.pinned,
          sections: [...args.sections],
        },
        ctx,
      );
      stampAuditSinkDocument(ctx, document);
      return {
        document: projectDocumentReceiptForMcp(document, { returnContent: args.returnContent }),
        pendingBlockIds: extractPendingBlocks(document.contentMarkdown).map((b) => b.id),
        ...(await buildSchemaValidationField(principal, document.spaceId, document.properties)),
      };
    },

    patch_document_section: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const document = await services.document.patchDocumentSection(
        principal,
        resolvedDocId,
        {
          headingPath: args.headingPath,
          targetPendingId: args.targetPendingId,
          mode: args.mode,
          markdown: args.markdown,
          createIfMissing: args.createIfMissing,
          expectedVersion: args.expectedVersion,
          changeSummary: args.changeSummary,
        },
        ctx,
      );
      stampAuditSinkDocument(ctx, document);
      return { document: projectDocumentReceiptForMcp(document, { returnContent: args.returnContent }) };
    },

    trash_document: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const document = await services.document.trashDocument(principal, resolvedDocId, ctx);
      stampAuditSinkDocument(ctx, document);
      return { document: projectDocumentReceiptForMcp(document) };
    },

    inspect_document_revisions: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      if (ctx.auditSink) ctx.auditSink.documentId = resolvedDocId;
      if (args.fromVersion !== undefined || args.toVersion !== undefined) {
        if (args.fromVersion === undefined || args.toVersion === undefined) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            "Provide both `fromVersion` and `toVersion` to compute a revision diff, or omit both to list revisions.",
          );
        }
        const diffResult = await services.document.getRevisionDiff(
          principal,
          resolvedDocId,
          args.fromVersion,
          args.toVersion,
        );
        return {
          mode: "diff",
          documentId: resolvedDocId,
          diff: {
            documentId: diffResult.documentId,
            fromVersion: diffResult.fromVersion,
            toVersion: diffResult.toVersion,
            diff: projectRevisionDiffForMcp(diffResult.diff),
          },
        };
      }
      // The service/repo already bounds this read (newest DEFAULT_REVISIONS_LIMIT rows); the slice
      // only narrows it to the tool's own `limit` (<= 100) before MCP projection.
      const revisions = await services.document.listRevisions(principal, resolvedDocId);
      return {
        mode: "list",
        documentId: resolvedDocId,
        revisions: revisions.slice(0, args.limit).map(projectDocumentRevisionForMcp),
      };
    },

    clip_url: async (principal, args, ctx) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const result = await services.clipper.ingestUrl(
        principal,
        {
          url: args.url,
          spaceId: resolvedSpaceId,
          tags: [...args.tags],
          title: args.title,
          mirrorImages: args.mirrorImages,
          saveHtmlSnapshot: args.saveHtmlSnapshot,
        },
        ctx,
      );
      stampAuditSinkDocument(ctx, result.document);
      return { document: projectDocumentReceiptForMcp(result.document), mirroredImages: result.mirroredImages };
    },

    create_upload_url: async (principal, args) =>
      projectUploadSpecForMcp(await services.attachment.createUploadSpec(principal, args)),

    get_space_schema: async (principal, args, ctx) => {
      const resolvedSpaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      if (ctx.auditSink) ctx.auditSink.spaceId = resolvedSpaceId;
      const schema = await services.space.getSpaceSchema(principal, resolvedSpaceId, {
        templateId: args.templateId,
      });
      return { schema: schema ? projectSpacePropertySchemaForMcp(schema) : null };
    },

    upsert_space_schema: async (principal, args, ctx) => {
      const resolvedSpaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      const schema = await services.space.upsertSpaceSchema(principal, resolvedSpaceId, {
        templateId: args.templateId,
        fields: args.fields,
      });
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = resolvedSpaceId;
        ctx.auditSink.resource = `space_schema:${schema.id}`;
      }
      return { schema: projectSpacePropertySchemaForMcp(schema) };
    },

    get_context_pack: async (principal, args, ctx) => {
      if (!args.slug) {
        const packs = await services.contextPack.listPacks(principal);
        return { mode: "list", packs: packs.map(projectContextPackSummaryForMcp) };
      }
      const rendered = await services.contextPack.renderPackBySlug(principal, args.slug, args.maxTokens, ctx);
      return { mode: "pack", ...projectRenderedContextPackForMcp(rendered) };
    },

    list_templates: async (principal, args) => {
      const templates = await services.template.listTemplates(principal, args.kind);
      return { templates: templates.map(projectTemplateSummaryForMcp) };
    },

    create_from_template: async (principal, args, ctx) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const result = await services.template.applyTemplate(
        principal,
        args.templateId,
        {
          spaceId: resolvedSpaceId,
          title: args.title,
          dailyDate: args.dailyDate,
          tags: args.tags ? [...args.tags] : undefined,
          variables: args.variables,
        },
        ctx,
      );
      stampAuditSinkDocument(ctx, result.document);
      return {
        document: projectDocumentReceiptForMcp(result.document),
        ...(result.nodes ? { nodesCreated: result.nodes.length } : {}),
      };
    },
  };
}
