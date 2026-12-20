import {
  extractPendingBlocks,
  InkadeError,
  type DocumentId,
  type InkadeToolArgsMap,
  type InkadeToolOutputMap,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type {
  PreparedPatchSection,
  VerifiedParsedDocument,
} from "../../services/document-service.ts";
import type { Principal } from "../../types.ts";
import {
  annotateHitsWithTrust,
  buildUntrustedDataNotice,
  deriveDocumentTrustTier,
} from "../../lib/trust.ts";
import { listRevisionSummariesPageOp } from "../../services/document/revisions.ts";
import {
  projectDocumentReadForMcp,
  projectDocumentReceiptForMcp,
  projectDocumentSummaryForMcp,
  projectOutlineNodeForMcp,
} from "../projections.ts";
import {
  projectContextPackSummaryForMcp,
  projectDocumentRevisionForMcp,
  projectRenderedContextPackForMcp,
  projectRevisionDiffForMcp,
  projectSchemaValidationForMcp,
  projectSearchHitForMcp,
  projectTemplateSummaryForMcp,
  projectUploadSpecForMcp,
} from "../projections-docs.ts";
import {
  executeUpsertDocument,
  resolveDocumentRefForMcp,
  resolveSpaceRefForMcp,
} from "../resolvers.ts";
import { stampAuditSinkDocument, type McpToolExecutionDeps, type McpToolHandlerMap } from "./types.ts";

export type DocsPacksToolNames =
  | "search_documents"
  | "list_documents"
  | "get_document"
  | "upsert_document"
  | "scaffold_document"
  | "patch_document_section"
  | "trash_document"
  | "inspect_document_revisions"
  | "clip_url"
  | "create_upload_url"
  | "get_context_pack"
  | "list_templates"
  | "create_from_template";

type ClipIngestInput = Parameters<
  McpToolExecutionDeps["services"]["clipper"]["prepareClipIngest"]
>[1];
type PreparedClipPayload = Awaited<
  ReturnType<McpToolExecutionDeps["services"]["clipper"]["prepareClipIngest"]>
>;

export interface PreparedMcpClipUrl {
  readonly input: ClipIngestInput;
  readonly prepared: PreparedClipPayload;
}

export interface PreparedMcpUpsertDocument {
  readonly preparedMarkdown?: VerifiedParsedDocument | undefined;
}

export interface PreparedMcpPatchDocumentSection {
  readonly resolvedDocId: DocumentId;
  readonly preparedPatch?: PreparedPatchSection | undefined;
}

function toPatchDocumentSectionInput(args: InkadeToolArgsMap["patch_document_section"]) {
  return {
    headingPath: args.headingPath,
    targetPendingId: args.targetPendingId,
    mode: args.mode,
    markdown: args.markdown,
    createIfMissing: args.createIfMissing,
    expectedVersion: args.expectedVersion,
    changeSummary: args.changeSummary,
  };
}

/**
 * Lock-free Markdown parse + transactional commit split for MCP `upsert_document`.
 * Large bodies parse off-thread in `prepare` before `CommandPipeline` acquires SQLite's write lock.
 */
export function createUpsertDocumentSplitHandler(deps: McpToolExecutionDeps): {
  readonly prepare: (
    principal: Principal,
    args: InkadeToolArgsMap["upsert_document"],
    ctx: ExecutionContext,
  ) => Promise<PreparedMcpUpsertDocument>;
  readonly commit: (
    principal: Principal,
    args: InkadeToolArgsMap["upsert_document"],
    prepared: PreparedMcpUpsertDocument,
    ctx: ExecutionContext,
  ) => Promise<InkadeToolOutputMap["upsert_document"]>;
} {
  const { services } = deps;
  return {
    prepare: async (_principal, args) => {
      if (args.contentMarkdown === undefined) {
        return {};
      }
      const parsed = await services.largeDocWorker.parseDocument(args.contentMarkdown);
      return { preparedMarkdown: { markdown: args.contentMarkdown, parsed } };
    },
    commit: async (principal, args, prepared, ctx) => {
      const { action, document } = await executeUpsertDocument(
        services,
        principal,
        args,
        ctx,
        prepared.preparedMarkdown,
      );
      stampAuditSinkDocument(ctx, document);
      const validation = await services.document.getSchemaValidationHints(
        principal,
        document.spaceId,
        document.properties,
      );
      return {
        action,
        document: projectDocumentReceiptForMcp(document, { returnContent: args.returnContent }),
        ...(validation ? { schemaValidation: projectSchemaValidationForMcp(validation) } : {}),
      };
    },
  };
}

/**
 * Lock-free `preparePatchDocumentSection` + transactional commit split for MCP
 * `patch_document_section`, matching REST's off-thread large-document parsing path.
 */
export function createPatchDocumentSectionSplitHandler(deps: McpToolExecutionDeps): {
  readonly prepare: (
    principal: Principal,
    args: InkadeToolArgsMap["patch_document_section"],
    ctx: ExecutionContext,
  ) => Promise<PreparedMcpPatchDocumentSection>;
  readonly commit: (
    principal: Principal,
    args: InkadeToolArgsMap["patch_document_section"],
    prepared: PreparedMcpPatchDocumentSection,
    ctx: ExecutionContext,
  ) => Promise<InkadeToolOutputMap["patch_document_section"]>;
} {
  const { services } = deps;
  return {
    prepare: async (principal, args) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const preparedPatch = await services.document.preparePatchDocumentSection(
        principal,
        resolvedDocId,
        toPatchDocumentSectionInput(args),
      );
      return { resolvedDocId, preparedPatch };
    },
    commit: async (principal, args, prepared, ctx) => {
      const document = await services.document.patchDocumentSection(
        principal,
        prepared.resolvedDocId,
        toPatchDocumentSectionInput(args),
        ctx,
        prepared.preparedPatch,
      );
      stampAuditSinkDocument(ctx, document);
      return {
        document: projectDocumentReceiptForMcp(document, { returnContent: args.returnContent }),
      };
    },
  };
}

/**
 * Lock-free `prepareClipIngest` + transactional `commitClipIngest` split for MCP `clip_url`.
 * `CommandPipeline` runs `prepare` outside SQLite's write lock and `commit` inside `kernel.withTx`
 * alongside the principal audit row.
 */
export function createClipUrlSplitHandler(deps: McpToolExecutionDeps): {
  readonly prepare: (
    principal: Principal,
    args: InkadeToolArgsMap["clip_url"],
    ctx: ExecutionContext,
  ) => Promise<PreparedMcpClipUrl>;
  readonly commit: (
    principal: Principal,
    args: InkadeToolArgsMap["clip_url"],
    prepared: PreparedMcpClipUrl,
    ctx: ExecutionContext,
  ) => Promise<InkadeToolOutputMap["clip_url"]>;
} {
  const { services } = deps;
  return {
    prepare: async (principal, args, ctx) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      if (resolvedSpaceId && ctx.auditSink) {
        ctx.auditSink.spaceId = resolvedSpaceId;
      }
      const input: ClipIngestInput = {
        url: args.url,
        spaceId: resolvedSpaceId,
        tags: [...args.tags],
        title: args.title,
        mirrorImages: args.mirrorImages,
        saveHtmlSnapshot: args.saveHtmlSnapshot,
      };
      const prepared = await services.clipper.prepareClipIngest(principal, input);
      return { input, prepared };
    },
    commit: async (principal, _args, { input, prepared }, ctx) => {
      const result = await services.clipper.commitClipIngest(principal, input, prepared, ctx);
      stampAuditSinkDocument(ctx, result.document);
      return {
        document: projectDocumentReceiptForMcp(result.document),
        mirroredImages: result.mirroredImages,
      };
    },
  };
}

const MAX_MCP_OUTLINE_NODES = 200;

export function createDocsPacksHandlers(
  deps: McpToolExecutionDeps,
): Pick<McpToolHandlerMap, DocsPacksToolNames> {
  const { services, kernel } = deps;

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
      if (args.mode !== "keyword" && args.cursor !== undefined) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Pagination cursor is only supported for mode 'keyword' (got '${args.mode}')`,
        );
      }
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
              ...(await services.search.searchPage(principal, {
                q: args.q,
                spaceId: resolvedSpaceId,
                projectId: args.projectId,
                entityType: args.entityType,
                kind: args.kind,
                tag: args.tag,
                allowedTrustTiers: args.allowedTrustTiers,
                cursor: args.cursor,
                limit: args.limit,
              })),
            }
          : {
              ...(await services.semanticSearch.hybridSearch(
                principal,
                {
                  q: args.q,
                  spaceId: resolvedSpaceId,
                  projectId: args.projectId,
                  entityType: args.entityType,
                  kind: args.kind,
                  tag: args.tag,
                  allowedTrustTiers: args.allowedTrustTiers,
                  limit: args.limit,
                  mode: args.mode,
                },
                ctx,
              )),
              nextCursor: null,
              hasMore: false,
            };

      const rawHits = searchResult.hits.map((hit) => ({
        ...hit,
        documentId: hit.documentId ?? null,
      }));
      const annotated = await annotateHitsWithTrust(kernel.proseTree, principal, rawHits);
      return {
        mode: searchResult.mode,
        hits: annotated.hits.map((hit) =>
          projectSearchHitForMcp(hit, args.responseFormat, {
            includeScoreInConcise: args.mode !== "keyword",
          }),
        ),
        nextCursor: searchResult.nextCursor,
        hasMore: searchResult.hasMore,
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
      if (args.offset !== undefined && args.offset > 0) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "offset > 0 is no longer accepted; use keyset cursor pagination instead",
        );
      }
      if (args.cursor !== undefined && args.offset !== undefined) {
        throw new InkadeError("VALIDATION_ERROR", "cursor and offset cannot be combined");
      }
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const page = await services.document.listDocumentsPage(principal, {
        spaceId: resolvedSpaceId,
        kind: args.kind,
        tag: args.tag,
        pinnedOnly: args.pinnedOnly,
        includeTrashed: args.includeTrashed,
        cursor: args.cursor,
        limit: args.limit,
        ...(args.offset !== undefined ? { offset: args.offset } : {}),
      });
      return {
        documents: page.documents.map((doc) =>
          projectDocumentSummaryForMcp(doc, args.responseFormat),
        ),
        total: page.total,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor ?? null,
        nextOffset: null,
      };
    },

    get_document: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const document = await services.document.getDocument(principal, resolvedDocId);
      stampAuditSinkDocument(ctx, document);
      const allNodes =
        document.kind === "outline"
          ? await services.outline.listNodes(principal, document.id)
          : undefined;
      const nodesTruncated = allNodes ? allNodes.length > MAX_MCP_OUTLINE_NODES : undefined;
      const boundedNodes =
        allNodes && nodesTruncated ? allNodes.slice(0, MAX_MCP_OUTLINE_NODES) : allNodes;
      const trustTier = deriveDocumentTrustTier(document);
      const untrustedDataNotice = buildUntrustedDataNotice(trustTier, document.sourceMeta);
      return {
        document: projectDocumentReadForMcp(document, {
          format: args.responseFormat,
          maxChars: args.maxChars,
        }),
        ...(boundedNodes
          ? {
              nodes: boundedNodes.map((n) => projectOutlineNodeForMcp(n, args.responseFormat)),
              totalNodes: allNodes?.length ?? boundedNodes.length,
              nodesTruncated: Boolean(nodesTruncated),
              ...(nodesTruncated
                ? {
                    nodesHint: `Returned first ${MAX_MCP_OUTLINE_NODES} of ${allNodes?.length ?? 0} nodes. Fetch full tree via GET /api/v1/documents/${document.id}/nodes.`,
                  }
                : {}),
            }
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
        toPatchDocumentSectionInput(args),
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
      if (!("sqlite" in kernel) || !kernel.sqlite) {
        throw new InkadeError("INTERNAL_ERROR", "SQLite handle required for revision summary pagination");
      }
      const page = await listRevisionSummariesPageOp(
        { kernel: { proseTree: kernel.proseTree, getCachedWorkspaceSpaces: kernel.getCachedWorkspaceSpaces, sqlite: kernel.sqlite as import("@inkade/db").InkadeDbKernel["sqlite"] } },
        principal,
        resolvedDocId,
        { limit: args.limit, cursor: args.cursor },
      );
      return {
        mode: "list",
        documentId: resolvedDocId,
        revisions: page.revisions.map(projectDocumentRevisionForMcp),
        total: page.total,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor,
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
      projectUploadSpecForMcp(
        await services.attachment.createUploadSpec(principal, args),
        args.documentId ?? null,
      ),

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
