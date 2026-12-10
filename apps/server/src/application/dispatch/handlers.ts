import { todayLocalDateString } from "@inkade/core";
import type { DocumentRepo } from "@inkade/db";
import {
  annotateHitsWithTrust,
  buildUntrustedDataNotice,
  deriveDocumentTrustTier,
} from "../../lib/trust.ts";
import type { ServerLogger } from "../../logger.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { UseCaseDispatcherDeps, RestUseCaseHandlerMap } from "./types.ts";

interface HandlerDeps {
  readonly services: InkadeServices;
  readonly documentRepo: DocumentRepo;
  readonly logger: ServerLogger | undefined;
  readonly serverInstanceId: string;
}

function createDocumentHandlers({ services, documentRepo, logger, serverInstanceId }: HandlerDeps): Partial<RestUseCaseHandlerMap> {
  return {
    whoami_scope: async (principal) => ({
      ...(await services.token.whoamiScope(principal)),
      serverInstanceId,
    }),
    list_spaces: async (principal, args) => ({
      spaces: await services.space.listSpaces(principal, {
        includeArchived: args.includeArchived,
      }),
    }),
    create_space: async (principal, args, ctx) => {
      const space = await services.space.createSpace(principal, args);
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = space.id;
        ctx.auditSink.resource = `space:${space.id}`;
        ctx.auditSink.summary = `Created space "${space.name}"`;
      }
      return { space };
    },
    update_space: async (principal, args, ctx) => {
      const { spaceId, ...input } = args;
      const space = await services.space.updateSpace(principal, spaceId, input);
      if (ctx.auditSink) {
        ctx.auditSink.spaceId = space.id;
        ctx.auditSink.resource = `space:${space.id}`;
        ctx.auditSink.summary = `Updated space "${space.name}"`;
      }
      return { space };
    },
    search_documents: async (principal, args) => {
      const hits = await services.search.search(principal, {
        q: args.q,
        spaceId: args.spaceId,
        kind: args.kind,
        tag: args.tag,
        limit: args.limit ?? 25,
      });
      return { ...(await annotateHitsWithTrust(documentRepo, principal, hits, logger)) };
    },
    get_document: async (principal, args) => {
      const document = await services.document.getDocument(principal, args.documentId);
      const nodes =
        document.kind === "outline"
          ? await services.outline.listNodes(principal, document.id)
          : undefined;
      const trustTier = deriveDocumentTrustTier(document);
      const untrustedDataNotice = buildUntrustedDataNotice(trustTier, document.sourceMeta);
      return {
        ...(nodes ? { document, nodes } : { document }),
        trustTier,
        ...(untrustedDataNotice ? { untrustedDataNotice } : {}),
      };
    },
    create_document: async (principal, args, ctx) => {
      const document = await services.document.createDocument(principal, args, ctx);
      const schemaValidation = await services.document.getSchemaValidationHints(
        principal,
        document.spaceId,
        document.properties,
      );
      return schemaValidation ? { document, schemaValidation } : { document };
    },
    scaffold_document: async (principal, args, ctx) => {
      const document = await services.document.scaffoldDocument(principal, args, ctx);
      const schemaValidation = await services.document.getSchemaValidationHints(
        principal,
        document.spaceId,
        document.properties,
      );
      return schemaValidation ? { document, schemaValidation } : { document };
    },
    patch_document_section: async (principal, args, ctx) => {
      const { documentId, ...patchInput } = args;
      return {
        document: await services.document.patchDocumentSection(
          principal,
          documentId,
          patchInput,
          ctx,
        ),
      };
    },
    update_document: async (principal, args, ctx) => {
      const { documentId, ...updateInput } = args;
      const document = await services.document.updateDocument(
        principal,
        documentId,
        updateInput,
        ctx,
      );
      const schemaValidation = await services.document.getSchemaValidationHints(
        principal,
        document.spaceId,
        document.properties,
      );
      return schemaValidation ? { document, schemaValidation } : { document };
    },
    trash_document: async (principal, args, ctx) => ({
      document: await services.document.trashDocument(principal, args.documentId, ctx),
    }),
    list_revisions: async (principal, args) => ({
      revisions: await services.document.listRevisions(principal, args.documentId),
    }),
    get_revision_diff: async (principal, args) => ({
      ...(await services.document.getRevisionDiff(
        principal,
        args.documentId,
        args.fromVersion,
        args.toVersion,
      )),
    }),
  };
}

function createOutlineHandlers({ services }: HandlerDeps): Partial<RestUseCaseHandlerMap> {
  return {
    get_daily_outline: async (principal, args) => ({
      ...(await services.outline.getDailyOutline(
        principal,
        args.date ?? todayLocalDateString(),
      )),
    }),
    ensure_daily_outline: async (principal, args, ctx) => ({
      ...(await services.outline.getOrCreateDailyOutline(
        principal,
        args.date ?? todayLocalDateString(),
        ctx,
      )),
    }),
    append_outline_node: async (principal, args, ctx) => ({
      node: await services.outline.createNode(
        principal,
        {
          ...args,
          authorType: args.authorType ?? "human",
        },
        ctx,
      ),
    }),
    update_outline_node: async (principal, args, ctx) => {
      const { nodeId, documentId, ...input } = args;
      const res = await services.outline.updateNodeWithResult(
        principal,
        nodeId,
        input,
        documentId,
        ctx,
      );
      return {
        node: res.node,
        ...(res.spawnedNextNode ? { spawnedNextNode: res.spawnedNextNode } : {}),
        ...(res.deletedSpawnedNodeId ? { deletedSpawnedNodeId: res.deletedSpawnedNodeId } : {}),
      };
    },
  };
}

function createCollabHandlers({ services }: HandlerDeps): Partial<RestUseCaseHandlerMap> {
  return {
    bind_thread: async (principal, args) => ({
      binding: await services.threadBinding.upsertBinding(principal, args),
    }),
    update_thread_binding: async (principal, args, ctx) => {
      const { bindingId, ...input } = args;
      return {
        binding: await services.threadBinding.updateBinding(principal, bindingId, input, ctx),
      };
    },
    list_bound_threads: async (principal, args) => ({
      bindings: await services.threadBinding.listBindings(principal, args),
    }),
    claim_thread_binding: async (principal, args) => {
      const { bindingId, ...claimInput } = args;
      return {
        binding: await services.threadBinding.claimBinding(principal, bindingId, claimInput),
      };
    },
    get_thread_binding: async (principal, args) => ({
      binding: await services.threadBinding.getBinding(principal, args.bindingId, {
        consumeSteering: args.consumeSteering,
      }),
    }),
    clip_url: async (principal, args, ctx) => ({
      ...(await services.clipper.ingestUrl(principal, args, ctx)),
    }),
    batch_mutate_outline: async (principal, args, ctx) => ({
      ...(await services.outline.batchMutate(principal, args, ctx)),
    }),
    reschedule_task: async (principal, args, ctx) => {
      const result = await services.task.rescheduleTask(principal, args, ctx);
      return {
        node: result.node,
        ...(result.document ? { document: result.document } : {}),
        ...(result.task ? { task: result.task } : {}),
        ...(result.spawnedNextNode ? { spawnedNextNode: result.spawnedNextNode } : {}),
        ...(result.deletedSpawnedNodeId
          ? { deletedSpawnedNodeId: result.deletedSpawnedNodeId }
          : {}),
      };
    },
    list_highlights: async (principal, args) => ({
      highlights: await services.highlight.listHighlights(principal, args.documentId),
    }),
    create_highlight: async (principal, args) => {
      const { documentId, ...input } = args;
      return {
        highlight: await services.highlight.createHighlight(principal, documentId, input),
      };
    },
    list_templates: async (principal, args) => ({
      templates: await services.template.listTemplates(principal, args.kind),
    }),
    create_from_template: async (principal, args, ctx) => {
      const { templateId, ...rest } = args;
      return {
        ...(await services.template.applyTemplate(principal, templateId, rest, ctx)),
      };
    },
  };
}

function createSystemHandlers({ services, documentRepo, logger }: HandlerDeps): Partial<RestUseCaseHandlerMap> {
  return {
    get_audit_logs: async (principal, args) => ({
      auditLogs: await services.audit.listLogs(principal, args),
    }),
    semantic_search: async (principal, args, ctx) => {
      const result = await services.semanticSearch.hybridSearch(
        principal,
        {
          q: args.q,
          spaceId: args.spaceId,
          kind: args.kind,
          tag: args.tag,
          limit: args.limit ?? 20,
          mode: args.mode ?? "hybrid",
        },
        ctx,
      );
      const annotated = await annotateHitsWithTrust(documentRepo, principal, result.hits, logger);
      return {
        ...result,
        ...annotated,
      };
    },
    request_human_decision: async (principal, args, ctx) => ({
      ...(await services.threadBinding.requestHumanDecision(principal, args, ctx)),
    }),
    get_space_schema: async (principal, args) => ({
      schema: await services.space.getSpaceSchema(principal, args.spaceId, {
        templateId: args.templateId,
      }),
    }),
    upsert_space_schema: async (principal, args) => {
      const { spaceId, ...input } = args;
      return {
        schema: await services.space.upsertSpaceSchema(principal, spaceId, input),
      };
    },
    list_context_packs: async (principal) => ({
      packs: await services.contextPack.listPacks(principal),
    }),
    read_context_pack: async (principal, args, ctx) => ({
      ...(await services.contextPack.renderPackBySlug(
        principal,
        args.slug,
        args.maxTokens,
        ctx,
      )),
    }),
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
      return { wakes };
    },
    list_comment_threads: async (principal, args) => ({
      threads: await services.highlight.listCommentThreads(
        principal,
        args.documentId,
        args.status,
      ),
    }),
    get_viewer_context: async (principal) => ({
      ...(await services.viewerContext.getContext(principal)),
    }),
    create_document_artifact: async (principal, args, ctx) => {
      const { documentId, ...input } = args;
      return {
        ...(await services.artifact.createArtifact(principal, documentId, input, ctx)),
      };
    },
    update_document_artifact: async (principal, args, ctx) => {
      const { artifactId, ...input } = args;
      return {
        ...(await services.artifact.updateArtifact(principal, artifactId, input, {
          requireIfMatch: true,
          ctx,
        })),
      };
    },
    validate_document_artifact: (_principal, args) =>
      Promise.resolve({
        ...services.artifact.validateArtifact(args),
      }),
  };
}

export function createHandlers(deps: UseCaseDispatcherDeps, documentRepo: DocumentRepo, logger: ServerLogger | undefined, serverInstanceId: string): RestUseCaseHandlerMap {
  const ctx: HandlerDeps = { services: deps.services, documentRepo, logger, serverInstanceId };
  return {
    ...createDocumentHandlers(ctx),
    ...createOutlineHandlers(ctx),
    ...createCollabHandlers(ctx),
    ...createSystemHandlers(ctx),
  } as RestUseCaseHandlerMap;
}
