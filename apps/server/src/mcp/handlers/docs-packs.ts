import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  extractPendingBlocks,
  InkadeError,
  normalizeDocumentSlug,
  SEMANTIC_SEARCH_MODES,
  stripControlPlaneProperties,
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
import { assertCreateScope } from "../../services/document/write-validation.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  isWorkspaceOwnerPrincipal,
} from "../../services/scope-guard.ts";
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

function buildMcpUpsertHeaderPatch(
  args: InkadeToolArgsMap["upsert_document"],
  spaceId?: Parameters<typeof assertCreateScope>[1]["spaceId"],
) {
  return {
    ...(spaceId !== undefined ? { spaceId } : {}),
    ...(args.tags !== undefined ? { tags: [...args.tags] } : {}),
    ...(args.properties !== undefined ? { properties: args.properties } : {}),
    ...(args.sourceUrl !== undefined ? { sourceUrl: args.sourceUrl } : {}),
  };
}

async function preflightMcpUpsertDocument(
  deps: McpToolExecutionDeps,
  principal: Principal,
  args: InkadeToolArgsMap["upsert_document"],
): Promise<void> {
  const { services, kernel } = deps;
  const resolvedSpaceId = args.spaceId
    ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
    : undefined;
  if (args.documentId) {
    await services.document.prepareUpdateDocument(
      principal,
      args.documentId,
      buildMcpUpsertHeaderPatch(args, resolvedSpaceId),
    );
    return;
  }
  if (!resolvedSpaceId) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Either `documentId` (for direct update) or `spaceId` (for create / slug upsert) is required.",
    );
  }
  if (args.slug !== undefined) {
    const parsedSlug = normalizeDocumentSlug(args.slug);
    if (parsedSlug === null) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "Document slug must contain at least one URL-safe character",
      );
    }
    const matched = await services.document.findActiveDocumentsBySlug(
      principal,
      parsedSlug,
      resolvedSpaceId,
    );
    if (matched.length > 1) {
      throw new InkadeError("CONFLICT", "Document slug is already in use in this space");
    }
    if (matched.length === 1 && matched[0]) {
      await services.document.prepareUpdateDocument(
        principal,
        matched[0].id,
        buildMcpUpsertHeaderPatch(args),
      );
      return;
    }
  }
  const allSpaces = await getAllWorkspaceSpaces(kernel, principal.workspaceId);
  const targetSpace = allSpaces.find((space) => space.id === resolvedSpaceId);
  const kind = args.kind ?? targetSpace?.defaultKind ?? DOCUMENT_KINDS.byKey.Article;
  const sanitizedProps = stripControlPlaneProperties(args.properties);
  const trustTier = deriveDocumentTrustTier(
    {
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      kind,
      sourceUrl: args.sourceUrl ?? null,
      sourceMeta: null,
      properties: sanitizedProps ?? null,
      lastEditedByType: principal.actorType,
    },
    { isWorkspaceOwner: isWorkspaceOwnerPrincipal(principal) },
  );
  const explicitTags = args.tags ? [...new Set(args.tags)] : [];
  const allowlist = principal.scope.tagAllowlist;
  const deferTagMatch =
    (args.contentMarkdown?.length ?? 0) > 0 &&
    explicitTags.length === 0 &&
    allowlist !== undefined &&
    allowlist.length > 0;
  if (deferTagMatch) {
    const { tagAllowlist: _deferredTagAllowlist, ...headerScope } = principal.scope;
    assertScope(
      headerScope,
      "write",
      { entityType: CORE_ENTITY_TYPES.byKey.Document, spaceId: resolvedSpaceId, trustTier },
      allSpaces,
    );
  } else {
    assertCreateScope(
      principal,
      {
        spaceId: resolvedSpaceId,
        kind,
        title: args.title,
        tags: explicitTags,
        properties: sanitizedProps,
        sourceUrl: args.sourceUrl ?? undefined,
        actorType: principal.actorType,
        allSpaces,
      },
      explicitTags,
      trustTier,
    );
  }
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
    prepare: async (principal, args) => {
      if (args.contentMarkdown === undefined) {
        return {};
      }
      await preflightMcpUpsertDocument(deps, principal, args);
      const parsed = await services.computeJobRunner.parseDocument(args.contentMarkdown, { priority: "interactive" });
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
 * Lock-free `prepareClipIngest` + `commitClipIngest` split for MCP `clip_url`.
 * `prepare` performs only pure network/read work (zero DB or disk writes); `commit` runs with
 * `openTx: false` so attachment staging stays outside SQLite's write lock and only the document
 * bindings commit in one short transaction, awaiting exact attachment cleanup on failure.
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
      if (args.mode !== SEMANTIC_SEARCH_MODES.byKey.Keyword && args.cursor !== undefined) {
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
        args.mode === SEMANTIC_SEARCH_MODES.byKey.Keyword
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
            includeScoreInConcise: args.mode !== SEMANTIC_SEARCH_MODES.byKey.Keyword,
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
      });
      return {
        documents: page.documents.map((doc) =>
          projectDocumentSummaryForMcp(doc, args.responseFormat),
        ),
        total: page.total,
        hasMore: page.hasMore,
        nextCursor: page.nextCursor ?? null,
      };
    },

    get_document: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const document = await services.document.getDocument(principal, resolvedDocId);
      stampAuditSinkDocument(ctx, document);
      const allNodes =
        document.kind === DOCUMENT_KINDS.byKey.Outline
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
      const page = await listRevisionSummariesPageOp(
        { kernel },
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
