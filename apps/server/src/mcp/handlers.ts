import {
  ARTIFACT_DEFAULT_HEIGHT_PX,
  extractPendingBlocks,
  InkadeError,
  todayLocalDateString,
  type ContentTrustTier,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type InkadeMcpToolName,
  type InkadeToolArgsMap,
  type InkadeToolOutputMap,
  type McpToolset,
} from "@inkade/core";
import type { DocumentRepo } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import {
  buildUntrustedDataNotice,
  deriveDocumentTrustTier,
  summarizeCollectionTrust,
} from "../lib/trust.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";
import {
  buildSpacePathIndex,
  projectArtifactForMcp,
  projectDocumentReadForMcp,
  projectDocumentReceiptForMcp,
  projectDocumentSummaryForMcp,
  projectHighlightForMcp,
  projectOutlineNodeForMcp,
  projectSpaceForMcp,
  projectTaskItemForMcp,
  projectThreadBindingForMcp,
} from "./projections.ts";
import {
  executeEnsureSpacePath,
  executeUpsertDocument,
  resolveDocumentRefForMcp,
  resolveSpaceRefForMcp,
} from "./resolvers.ts";

export interface McpToolExecutionDeps {
  readonly services: InkadeServices;
  readonly documentRepo: DocumentRepo;
  readonly activeToolsets: readonly McpToolset[];
}

export type McpToolHandlerMap = {
  readonly [K in InkadeMcpToolName]: (
    principal: Principal,
    args: InkadeToolArgsMap[K],
    ctx: ExecutionContext,
    signal?: AbortSignal,
  ) => Promise<InkadeToolOutputMap[K]>;
};

async function annotateHitsWithTrust<
  THit extends { readonly documentId: DocumentId; readonly kind: DocumentKind },
>(
  documentRepo: DocumentRepo,
  principal: Principal,
  hits: readonly THit[],
): Promise<{
  readonly hits: ReadonlyArray<
    THit & {
      readonly trustTier: ContentTrustTier;
      readonly untrustedDataNotice?: string | undefined;
    }
  >;
  readonly trustTier: ContentTrustTier;
  readonly untrustedDataNotice?: string | undefined;
}> {
  const docById = new Map<DocumentId, DocumentRecord>();
  if (hits.length > 0) {
    const uniqueIds = [...new Set(hits.map((hit) => hit.documentId))];
    const loaded = await Promise.all(
      uniqueIds.map((docId) =>
        documentRepo.getDocumentById(principal.workspaceId, docId).catch(() => null),
      ),
    );
    for (const doc of loaded) {
      if (doc) {
        docById.set(doc.id, doc);
      }
    }
  }

  const enrichedHits = hits.map((hit) => {
    const doc = docById.get(hit.documentId);
    const trustTier = deriveDocumentTrustTier(doc ?? { kind: hit.kind });
    const untrustedDataNotice = buildUntrustedDataNotice(trustTier, doc?.sourceMeta);
    return {
      ...hit,
      trustTier,
      ...(untrustedDataNotice ? { untrustedDataNotice } : {}),
    };
  });

  const summary = summarizeCollectionTrust(
    enrichedHits.map((hit) => ({
      trustTier: hit.trustTier,
      sourceMeta: docById.get(hit.documentId)?.sourceMeta,
    })),
  );

  return {
    hits: enrichedHits,
    trustTier: summary.trustTier,
    ...(summary.untrustedDataNotice ? { untrustedDataNotice: summary.untrustedDataNotice } : {}),
  };
}

export function createMcpToolHandlers(deps: McpToolExecutionDeps): McpToolHandlerMap {
  const { services, documentRepo, activeToolsets } = deps;

  return {
    // =========================================================================
    // Toolset: core
    // =========================================================================
    whoami_scope: async (principal) => {
      const info = await services.token.whoamiScope(principal);
      return {
        ...info,
        scope: { ...info.scope },
        visibleSpaceIds: info.visibleSpaces.map((s) => s.id),
        activeToolsets: [...activeToolsets],
      };
    },

    list_spaces: async (principal, args) => {
      const spaces = await services.space.listSpaces(principal, {
        includeArchived: args.includeArchived,
      });
      const pathById = buildSpacePathIndex(spaces);
      return {
        spaces: spaces.map((space) => projectSpaceForMcp(space, pathById, args.responseFormat)),
      };
    },

    ensure_space_path: async (principal, args, ctx) => {
      const result = await executeEnsureSpacePath(services, principal, args);
      const pathById = buildSpacePathIndex(result.allVisibleSpaces);
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = result.leafSpace.id;
        ctx.auditSink.resource = `space:${result.leafSpace.id}`;
        ctx.auditSink.summary =
          result.createdCount > 0
            ? `Ensured space path "${args.path.join("/")}" (created ${result.createdCount})`
            : `Resolved existing space path "${args.path.join("/")}"`;
      }
      return {
        leafSpace: projectSpaceForMcp(result.leafSpace, pathById, "detailed"),
        spaces: result.spaces.map((space) => projectSpaceForMcp(space, pathById, "concise")),
        createdCount: result.createdCount,
      };
    },

    update_space: async (principal, args, ctx) => {
      const targetSpaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      const resolvedParentId =
        args.parentId === undefined
          ? undefined
          : args.parentId === null
            ? null
            : await resolveSpaceRefForMcp(services, principal, args.parentId);

      const updated = await services.space.updateSpace(principal, targetSpaceId, {
        ...(resolvedParentId !== undefined ? { parentId: resolvedParentId } : {}),
        ...(args.name !== undefined ? { name: args.name } : {}),
        ...(args.slug !== undefined ? { slug: args.slug } : {}),
        ...(args.icon !== undefined ? { icon: args.icon } : {}),
        ...(args.color !== undefined ? { color: args.color } : {}),
        ...(args.defaultKind !== undefined ? { defaultKind: args.defaultKind } : {}),
        ...(args.sortOrder !== undefined ? { sortOrder: args.sortOrder } : {}),
      });
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = updated.id;
        ctx.auditSink.resource = `space:${updated.id}`;
        ctx.auditSink.summary = `Updated space "${updated.name}"`;
      }
      const visibleSpaces = await services.space.listSpaces(principal, { includeArchived: true });
      const pathById = buildSpacePathIndex(visibleSpaces);
      return {
        space: projectSpaceForMcp(updated, pathById, "detailed"),
      };
    },

    // =========================================================================
    // Toolset: docs
    // =========================================================================
    search_documents: async (principal, args, ctx) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;

      if (args.mode === "keyword") {
        const hits = await services.search.search(principal, {
          q: args.q,
          spaceId: resolvedSpaceId,
          kind: args.kind,
          tag: args.tag,
          limit: args.limit,
        });
        const annotated = await annotateHitsWithTrust(documentRepo, principal, hits);
        return {
          mode: "keyword",
          hits: annotated.hits.map((hit) =>
            args.responseFormat === "detailed"
              ? { ...hit, uri: `inkade://doc/${hit.documentId}` }
              : {
                  documentId: hit.documentId,
                  ...(hit.nodeId ? { nodeId: hit.nodeId } : {}),
                  spaceId: hit.spaceId,
                  kind: hit.kind,
                  title: hit.title,
                  snippet: hit.snippet,
                  trustTier: hit.trustTier,
                  ...(hit.untrustedDataNotice
                    ? { untrustedDataNotice: hit.untrustedDataNotice }
                    : {}),
                  uri: `inkade://doc/${hit.documentId}`,
                },
          ),
          trustTier: annotated.trustTier,
          ...(annotated.untrustedDataNotice
            ? { untrustedDataNotice: annotated.untrustedDataNotice }
            : {}),
        };
      }

      const result = await services.semanticSearch.hybridSearch(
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
      const annotated = await annotateHitsWithTrust(documentRepo, principal, result.hits);
      return {
        mode: result.mode,
        hits: annotated.hits.map((hit) =>
          args.responseFormat === "detailed"
            ? { ...hit, uri: `inkade://doc/${hit.documentId}` }
            : {
                documentId: hit.documentId,
                spaceId: hit.spaceId,
                kind: hit.kind,
                title: hit.title,
                snippet: hit.snippet,
                score: hit.score,
                matchSource: hit.matchSource,
                trustTier: hit.trustTier,
                ...(hit.untrustedDataNotice
                  ? { untrustedDataNotice: hit.untrustedDataNotice }
                  : {}),
                uri: `inkade://doc/${hit.documentId}`,
              },
        ),
        provider: result.provider,
        model: result.model,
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

    get_document: async (principal, args) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const document = await services.document.getDocument(principal, resolvedDocId);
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
      if (ctx.auditSink) {
        ctx.auditSink.documentId = document.id;
        ctx.auditSink.spaceId = document.spaceId;
      }
      const schemaValidation = await services.document.getSchemaValidationHints(
        principal,
        document.spaceId,
        document.properties,
      );
      return {
        action,
        document: projectDocumentReceiptForMcp(document, {
          returnContent: args.returnContent,
        }),
        ...(schemaValidation
          ? { schemaValidation: schemaValidation as unknown as Record<string, unknown> }
          : {}),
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
      if (ctx.auditSink) {
        ctx.auditSink.documentId = document.id;
        ctx.auditSink.spaceId = document.spaceId;
      }
      const pendingBlockIds = extractPendingBlocks(document.contentMarkdown).map((b) => b.id);
      const schemaValidation = await services.document.getSchemaValidationHints(
        principal,
        document.spaceId,
        document.properties,
      );
      return {
        document: projectDocumentReceiptForMcp(document, {
          returnContent: args.returnContent,
        }),
        pendingBlockIds,
        ...(schemaValidation
          ? { schemaValidation: schemaValidation as unknown as Record<string, unknown> }
          : {}),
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
      if (ctx.auditSink) {
        ctx.auditSink.documentId = document.id;
        ctx.auditSink.spaceId = document.spaceId;
      }
      return {
        document: projectDocumentReceiptForMcp(document, {
          returnContent: args.returnContent,
        }),
      };
    },

    trash_document: async (principal, args, ctx) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const document = await services.document.trashDocument(principal, resolvedDocId, ctx);
      if (ctx.auditSink) {
        ctx.auditSink.documentId = document.id;
        ctx.auditSink.spaceId = document.spaceId;
      }
      return {
        document: projectDocumentReceiptForMcp(document),
      };
    },

    inspect_document_revisions: async (principal, args) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      if (args.fromVersion !== undefined || args.toVersion !== undefined) {
        if (args.fromVersion === undefined || args.toVersion === undefined) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            "Provide both `fromVersion` and `toVersion` to compute a revision diff, or omit both to list revisions.",
          );
        }
        const diff = await services.document.getRevisionDiff(
          principal,
          resolvedDocId,
          args.fromVersion,
          args.toVersion,
        );
        return {
          mode: "diff",
          documentId: resolvedDocId,
          diff: diff as unknown as Record<string, unknown>,
        };
      }
      const revisions = await services.document.listRevisions(principal, resolvedDocId);
      return {
        mode: "list",
        documentId: resolvedDocId,
        revisions: revisions.slice(0, args.limit).map((rev) => ({
          id: rev.id,
          version: rev.version,
          changeSummary: rev.changeSummary,
          actorType: rev.actorType,
          actorId: rev.actorId,
          batchId: rev.batchId,
          createdAt: rev.createdAt,
        })),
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
      return {
        document: projectDocumentReceiptForMcp(result.document),
        mirroredImages: result.mirroredImages,
      };
    },

    create_upload_url: async (principal, args) => {
      const spec = await services.attachment.createUploadSpec(principal, args);
      return {
        uploadUrl: spec.uploadUrl,
        method: spec.method,
        contentTypes: [...spec.contentTypes],
        documentId: spec.documentId,
        filename: spec.filename,
        mimeType: spec.mimeType,
      };
    },

    get_space_schema: async (principal, args) => {
      const resolvedSpaceId = await resolveSpaceRefForMcp(services, principal, args.spaceId);
      const schema = await services.space.getSpaceSchema(principal, resolvedSpaceId, {
        templateId: args.templateId,
      });
      return {
        schema: schema ? { ...schema } : null,
      };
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
      return {
        schema: schema as unknown as Record<string, unknown>,
      };
    },

    get_context_pack: async (principal, args, ctx) => {
      if (!args.slug) {
        const packs = await services.contextPack.listPacks(principal);
        return {
          mode: "list",
          packs: packs.map((pack) => ({
            id: pack.id,
            slug: pack.slug,
            name: pack.name,
            description: pack.description,
            maxTokens: pack.maxTokens,
            uri: `inkade://pack/${pack.slug}`,
          })),
        };
      }
      const rendered = await services.contextPack.renderPackBySlug(
        principal,
        args.slug,
        args.maxTokens,
        ctx,
      );
      return {
        mode: "pack",
        ...(rendered as unknown as Record<string, unknown>),
      };
    },

    list_templates: async (principal, args) => {
      const templates = await services.template.listTemplates(principal, args.kind);
      return {
        templates: templates.map((tpl) => ({
          id: tpl.id,
          name: tpl.name,
          kind: tpl.kind,
          description: tpl.description,
          isDefaultDaily: tpl.isDefaultDaily,
          updatedAt: tpl.updatedAt,
        })),
      };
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
      return {
        document: projectDocumentReceiptForMcp(result.document),
        ...(result.nodes ? { nodesCreated: result.nodes.length } : {}),
      };
    },

    // =========================================================================
    // Toolset: outline
    // =========================================================================
    get_daily_outline: async (principal, args) => {
      const daily = await services.outline.getOrCreateDailyOutline(
        principal,
        args.date ?? todayLocalDateString(),
      );
      return {
        document: projectDocumentReceiptForMcp(daily.document),
        nodes: daily.nodes.map((n) => projectOutlineNodeForMcp(n, args.responseFormat)),
      };
    },

    append_outline_node: async (principal, args, ctx) => {
      const input: CreateOutlineNodeInput = {
        ...args,
        authorType: "agent",
      };
      const node = await services.outline.createNode(principal, input, ctx);
      return {
        node: projectOutlineNodeForMcp(node, "concise"),
      };
    },

    batch_mutate_outline: async (principal, args, ctx) => {
      const result = await services.outline.batchMutate(principal, args, ctx);
      return {
        documentId: result.documentId,
        createdIds: result.tempIdMap,
        nodes: result.nodes.map((n) => projectOutlineNodeForMcp(n, "concise")),
        appliedCount:
          result.created.length +
          result.updated.length +
          result.moved.length +
          result.deletedIds.length,
      };
    },

    list_tasks: async (principal, args) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const page = await services.task.listTasksPage(principal, {
        status: args.status,
        sourceEngine: args.sourceEngine,
        spaceId: resolvedSpaceId,
        tag: args.tag,
        priority: args.priority,
        bucket: args.bucket,
        scheduledDate: args.scheduledDate,
        dueDate: args.dueDate,
        includeAnytime: args.includeAnytime,
        limit: args.limit,
        offset: args.offset,
      });
      const nextOffset = page.hasMore ? args.offset + page.tasks.length : null;
      return {
        tasks: page.tasks.map((item) => projectTaskItemForMcp(item, args.responseFormat)),
        total: page.total,
        hasMore: page.hasMore,
        nextOffset,
      };
    },

    upsert_task: async (principal, args, ctx) => {
      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const result = await services.task.upsertTask(
        principal,
        {
          ...args,
          spaceId: resolvedSpaceId,
        },
        ctx,
      );
      if ("bindings" in result) {
        return {
          task: projectTaskItemForMcp(result, "concise"),
          node: projectOutlineNodeForMcp(result.node, "concise"),
        };
      }
      return {
        node: projectOutlineNodeForMcp(result.node, "concise"),
        ...(result.task ? { task: { ...result.task } } : {}),
        ...(result.document ? { document: projectDocumentReceiptForMcp(result.document) } : {}),
        ...(result.spawnedNextNode
          ? { spawnedNextNode: projectOutlineNodeForMcp(result.spawnedNextNode, "concise") }
          : {}),
        ...(result.deletedSpawnedNodeId !== undefined
          ? { deletedSpawnedNodeId: result.deletedSpawnedNodeId }
          : {}),
      };
    },

    // =========================================================================
    // Toolset: highlights
    // =========================================================================
    list_highlights: async (principal, args) => {
      if (args.documentId) {
        const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
        const [highlights, threads] = await Promise.all([
          services.highlight.listHighlights(principal, resolvedDocId),
          args.includeComments
            ? services.highlight.listCommentThreads(principal, resolvedDocId, args.status)
            : Promise.resolve(undefined),
        ]);
        const filtered =
          args.status === "open"
            ? highlights.filter((h) => h.resolvedAt === null)
            : args.status === "resolved"
              ? highlights.filter((h) => h.resolvedAt !== null)
              : highlights;
        return {
          highlights: filtered.map((h) => projectHighlightForMcp(h, args.responseFormat)),
          ...(threads
            ? {
                threads: threads.map((t) => ({
                  ...(t as unknown as Record<string, unknown>),
                })),
              }
            : {}),
        };
      }

      const resolvedSpaceId = args.spaceId
        ? await resolveSpaceRefForMcp(services, principal, args.spaceId)
        : undefined;
      const res = await services.highlight.listWorkspaceHighlights(principal, {
        spaceId: resolvedSpaceId,
        tag: args.tag,
        color: args.color,
        status: args.status,
        kind: args.kind,
        query: args.query,
        limit: args.limit,
        offset: args.offset,
      });
      return {
        highlights: res.highlights.map((h) => ({
          ...(h as unknown as Record<string, unknown>),
        })),
        total: res.total,
        hasMore: res.hasMore,
      };
    },

    create_highlight: async (principal, args) => {
      const resolvedDocId = await resolveDocumentRefForMcp(services, principal, args.documentId);
      const highlight = await services.highlight.createHighlight(principal, resolvedDocId, {
        quote: args.quote,
        prefixContext: args.prefixContext,
        suffixContext: args.suffixContext,
        color: args.color,
        noteMarkdown: args.noteMarkdown,
        bindingId: args.bindingId,
      });
      return {
        highlight: projectHighlightForMcp(highlight, "concise"),
      };
    },

    reply_comment_thread: async (principal, args) => {
      const res = await services.highlight.replyFromAgent(principal, args);
      return { ...(res as unknown as Record<string, unknown>) };
    },

    // =========================================================================
    // Toolset: ade
    // =========================================================================
    list_bound_threads: async (principal, args) => {
      const bindings = await services.threadBinding.listBindings(principal, {
        documentId: args.documentId,
        nodeId: args.nodeId,
        status: args.status,
      });
      return {
        bindings: bindings.map((b) => projectThreadBindingForMcp(b, args.responseFormat)),
      };
    },

    get_thread_binding: async (principal, args) => {
      const binding = await services.threadBinding.getBinding(principal, args.bindingId, {
        consumeSteering: args.consumeSteering,
      });
      return {
        binding: projectThreadBindingForMcp(binding, "detailed"),
      };
    },

    manage_thread_binding: async (principal, args, ctx) => {
      if (args.action === "bind") {
        if (!args.documentId || !args.externalThreadId || !args.title) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            "`documentId`, `externalThreadId`, and `title` are required for manage_thread_binding(action='bind').",
          );
        }
        const binding = await services.threadBinding.upsertBinding(principal, {
          documentId: args.documentId,
          nodeId: args.nodeId ?? null,
          selectionAnchor: args.selectionAnchor,
          adeKind: args.adeKind ?? "any",
          externalWorkspaceId: args.externalWorkspaceId,
          externalThreadId: args.externalThreadId,
          deepLink: args.deepLink,
          title: args.title,
          status: args.status ?? "queued",
          lastSummary: args.lastSummary,
          unreadResult: args.unreadResult ?? false,
          parentBindingId: args.parentBindingId,
          progressSteps: args.progressSteps,
          pendingApproval: args.pendingApproval,
          steeringQueue: args.steeringQueue,
        });
        return { binding: projectThreadBindingForMcp(binding, "detailed") };
      }

      if (args.action === "claim") {
        if (!args.bindingId || !args.externalThreadId) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            "`bindingId` and `externalThreadId` are required for manage_thread_binding(action='claim').",
          );
        }
        const binding = await services.threadBinding.claimBinding(principal, args.bindingId, {
          adeKind: args.adeKind,
          externalThreadId: args.externalThreadId,
          externalWorkspaceId: args.externalWorkspaceId,
          deepLink: args.deepLink,
          status: args.status,
          lastSummary: args.lastSummary,
        });
        return { binding: projectThreadBindingForMcp(binding, "detailed") };
      }

      if (!args.bindingId) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "`bindingId` is required for manage_thread_binding(action='update').",
        );
      }
      const binding = await services.threadBinding.updateBinding(
        principal,
        args.bindingId,
        {
          title: args.title,
          status: args.status,
          deepLink: args.deepLink,
          lastSummary: args.lastSummary,
          unreadResult: args.unreadResult,
          parentBindingId: args.parentBindingId,
          progressSteps: args.progressSteps,
          pendingApproval: args.pendingApproval,
          steeringQueue: args.steeringQueue,
        },
        ctx,
      );
      return { binding: projectThreadBindingForMcp(binding, "detailed") };
    },

    request_human_decision: async (principal, args, ctx) => {
      const res = await services.threadBinding.requestHumanDecision(principal, args, ctx);
      return { ...(res as unknown as Record<string, unknown>) };
    },

    poll_wake_events: async (principal, args, ctx, signal) => {
      const effectiveArgs = {
        ...args,
        adeKind: args.adeKind ?? ctx.bridgeContext?.host,
        externalThreadId: args.externalThreadId ?? ctx.bridgeContext?.sessionId,
        workspacePath: args.workspacePath ?? ctx.bridgeContext?.workspacePath,
      };
      const wakes =
        effectiveArgs.timeoutMs !== undefined && effectiveArgs.timeoutMs > 0
          ? await services.wake.waitWakeEvents(principal, effectiveArgs, signal, ctx.bridgeContext)
          : await services.wake.pollWakeEvents(principal, effectiveArgs, ctx.bridgeContext);
      return { wakes: wakes as unknown as Record<string, unknown>[] };
    },

    get_viewer_context: async (principal) => {
      const res = await services.viewerContext.getContext(principal);
      if (res.visible) {
        return {
          visible: true,
          context: { ...res.context },
        };
      }
      return {
        visible: false,
        reason: res.reason,
      };
    },

    // =========================================================================
    // Toolset: artifacts
    // =========================================================================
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
      if (args.artifactId) {
        if (!args.ifMatchSha256) {
          throw new InkadeError(
            "VALIDATION_ERROR",
            "`ifMatchSha256` is required when updating an existing artifact via upsert_document_artifact.",
          );
        }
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
        return {
          action: "updated",
          artifact: projectArtifactForMcp(res.artifact),
          validation: res.validation as unknown as Record<string, unknown>,
        };
      }

      if (!args.documentId || !args.title || !args.htmlSource || !args.fallbackMarkdown) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "`documentId`, `title`, `htmlSource`, and `fallbackMarkdown` are required when creating a new artifact.",
        );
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
      return {
        action: "created",
        artifact: projectArtifactForMcp(res.artifact),
        ...(res.document ? { document: projectDocumentReceiptForMcp(res.document) } : {}),
        fenceMarkdown: res.fenceMarkdown,
        validation: res.validation as unknown as Record<string, unknown>,
      };
    },

    // =========================================================================
    // Toolset: admin
    // =========================================================================
    get_audit_logs: async (principal, args) => {
      const auditLogs = await services.audit.listLogs(principal, args);
      return {
        auditLogs: auditLogs as unknown as Record<string, unknown>[],
      };
    },
  };
}
