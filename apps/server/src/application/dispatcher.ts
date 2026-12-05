import {
  asDocumentArtifactId,
  asDocumentId,
  asSpaceId,
  isInkadeError,
  todayLocalDateString,
  type ApplyDocumentTemplateInput,
  type BatchOutlineNodesInput,
  type ClaimThreadBindingInput,
  type ContentTrustTier,
  type CreateDocumentHighlightInput,
  type CreateDocumentInput,
  type CreateOutlineNodeInput,
  type CreateSpaceInput,
  type CreateThreadBindingInput,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type IngestClipUrlInput,
  type OutlineNodeId,
  type ParsedCreateDocumentArtifactInput,
  type ParsedListAuditLogsQuery,
  type ParsedValidateDocumentArtifactInput,
  type PatchDocumentSectionInput,
  type PollWakeEventsInput,
  type RescheduleTaskInput,
  type ScaffoldDocumentInput,
  type SemanticSearchInput,
  type SpaceId,
  type TemplateId,
  type ThreadBindingId,
  type UpdateDocumentArtifactInput,
  type UpdateDocumentInput,
  type UpdateOutlineNodeInput,
  type UpdateSpaceInput,
  type UpdateThreadBindingInput,
  type UpsertSpacePropertySchemaInput,
} from "@inkade/core";
import type { DocumentRepo } from "@inkade/db";
import {
  buildUntrustedDataNotice,
  deriveDocumentTrustTier,
  summarizeCollectionTrust,
} from "../lib/trust.ts";
import type { InkadeServices } from "../services/index.ts";
import type { Principal } from "../types.ts";
import type { AuditSink, ExecutionContext } from "./execution-context.ts";

export interface UseCaseDispatcherDeps {
  readonly services: InkadeServices;
  readonly documentRepo: DocumentRepo;
}

/**
 * Internal application use-case map used by REST `/api/v1/*` routes.
 * Intentionally decoupled from the agent-facing MCP tool catalog (`packages/core/src/mcp`)
 * so REST endpoints and MCP workflows evolve independently without CRUD leakage.
 */
export interface RestUseCaseArgsMap {
  readonly whoami_scope: Record<string, never>;
  readonly list_spaces: { readonly includeArchived?: boolean | undefined };
  readonly create_space: CreateSpaceInput;
  readonly update_space: { readonly spaceId: SpaceId } & UpdateSpaceInput;
  readonly get_space_schema: {
    readonly spaceId: SpaceId;
    readonly templateId?: TemplateId | undefined;
  };
  readonly upsert_space_schema: { readonly spaceId: SpaceId } & UpsertSpacePropertySchemaInput;
  readonly list_templates: { readonly kind?: DocumentKind | undefined };
  readonly create_from_template: { readonly templateId: TemplateId } & ApplyDocumentTemplateInput;
  readonly search_documents: {
    readonly q: string;
    readonly spaceId?: SpaceId | undefined;
    readonly kind?: DocumentKind | undefined;
    readonly tag?: string | undefined;
    readonly limit?: number | undefined;
  };
  readonly semantic_search: SemanticSearchInput;
  readonly get_document: { readonly documentId: DocumentId };
  readonly create_document: CreateDocumentInput;
  readonly scaffold_document: ScaffoldDocumentInput;
  readonly patch_document_section: {
    readonly documentId: DocumentId;
  } & PatchDocumentSectionInput;
  readonly update_document: { readonly documentId: DocumentId } & UpdateDocumentInput;
  readonly trash_document: { readonly documentId: DocumentId };
  readonly list_revisions: { readonly documentId: DocumentId };
  readonly get_revision_diff: {
    readonly documentId: DocumentId;
    readonly fromVersion: number;
    readonly toVersion: number;
  };
  readonly get_daily_outline: { readonly date?: string | undefined };
  readonly append_outline_node: CreateOutlineNodeInput;
  readonly update_outline_node: {
    readonly nodeId: OutlineNodeId;
    readonly documentId?: DocumentId | undefined;
  } & UpdateOutlineNodeInput;
  readonly batch_mutate_outline: BatchOutlineNodesInput;
  readonly bind_thread: CreateThreadBindingInput;
  readonly update_thread_binding: {
    readonly bindingId: ThreadBindingId;
  } & UpdateThreadBindingInput;
  readonly list_bound_threads: {
    readonly documentId?: DocumentId | undefined;
    readonly nodeId?: OutlineNodeId | undefined;
    readonly status?: CreateThreadBindingInput["status"] | undefined;
  };
  readonly claim_thread_binding: {
    readonly bindingId: ThreadBindingId;
  } & ClaimThreadBindingInput;
  readonly get_thread_binding: {
    readonly bindingId: ThreadBindingId;
    readonly consumeSteering?: boolean | undefined;
  };
  readonly request_human_decision: {
    readonly documentId?: DocumentId | undefined;
    readonly bindingId?: ThreadBindingId | undefined;
    readonly nodeId?: OutlineNodeId | undefined;
    readonly question: string;
    readonly context?: string | undefined;
    readonly options?: readonly string[] | undefined;
    readonly urgency?: "normal" | "high" | undefined;
  };
  readonly poll_wake_events: PollWakeEventsInput;
  readonly clip_url: IngestClipUrlInput;
  readonly reschedule_task: RescheduleTaskInput;
  readonly list_highlights: { readonly documentId: DocumentId };
  readonly create_highlight: { readonly documentId: DocumentId } & CreateDocumentHighlightInput;
  readonly list_comment_threads: {
    readonly documentId: DocumentId;
    readonly status?: "open" | "resolved" | "all" | undefined;
  };
  readonly get_audit_logs: ParsedListAuditLogsQuery;
  readonly list_context_packs: Record<string, never>;
  readonly read_context_pack: {
    readonly slug: string;
    readonly maxTokens?: number | undefined;
  };
  readonly get_viewer_context: Record<string, never>;
  readonly create_document_artifact: {
    readonly documentId: DocumentId;
  } & ParsedCreateDocumentArtifactInput;
  readonly update_document_artifact: {
    readonly artifactId: DocumentArtifactId;
  } & UpdateDocumentArtifactInput;
  readonly validate_document_artifact: ParsedValidateDocumentArtifactInput;
}

export type RestUseCaseOp = keyof RestUseCaseArgsMap;

const MUTATING_REST_OPS = new Set<RestUseCaseOp>([
  "create_space",
  "update_space",
  "upsert_space_schema",
  "create_from_template",
  "create_document",
  "scaffold_document",
  "patch_document_section",
  "update_document",
  "trash_document",
  "append_outline_node",
  "update_outline_node",
  "batch_mutate_outline",
  "bind_thread",
  "update_thread_binding",
  "claim_thread_binding",
  "request_human_decision",
  "clip_url",
  "reschedule_task",
  "create_highlight",
  "create_document_artifact",
  "update_document_artifact",
]);

export interface DispatchRequest<K extends RestUseCaseOp = RestUseCaseOp> {
  readonly op: K;
  readonly principal: Principal;
  readonly input: RestUseCaseArgsMap[K];
  readonly ctx: ExecutionContext;
  readonly signal?: AbortSignal | undefined;
}

export interface SearchTrustAnnotationResult<
  THit extends { readonly documentId: DocumentId; readonly kind: DocumentKind },
> {
  readonly hits: ReadonlyArray<
    THit & {
      readonly trustTier: ContentTrustTier;
      readonly untrustedDataNotice?: string | undefined;
    }
  >;
  readonly trustTier: ContentTrustTier;
  readonly untrustedDataNotice?: string | undefined;
}

export interface DispatchTargetIds {
  readonly spaceId: SpaceId | null;
  readonly documentId: DocumentId | null;
  readonly artifactId: DocumentArtifactId | null;
}

export function extractDispatchTargetIds(args: Record<string, unknown>): DispatchTargetIds {
  return {
    spaceId:
      typeof args.spaceId === "string" && args.spaceId.length > 0
        ? asSpaceId(args.spaceId)
        : typeof args.parentId === "string" && args.parentId.length > 0
          ? asSpaceId(args.parentId)
          : null,
    documentId:
      typeof args.documentId === "string" && args.documentId.length > 0
        ? asDocumentId(args.documentId)
        : null,
    artifactId:
      typeof args.artifactId === "string" && args.artifactId.length > 0
        ? asDocumentArtifactId(args.artifactId)
        : null,
  };
}

function resolveRestOpMutating(op: RestUseCaseOp, args: Record<string, unknown>): boolean {
  if (op === "get_thread_binding") {
    return Boolean((args as RestUseCaseArgsMap["get_thread_binding"]).consumeSteering);
  }
  if (op === "poll_wake_events") {
    return (args as RestUseCaseArgsMap["poll_wake_events"]).markDelivered !== false;
  }
  return MUTATING_REST_OPS.has(op);
}

type RestUseCaseHandlerMap = {
  readonly [K in RestUseCaseOp]: (
    principal: Principal,
    args: RestUseCaseArgsMap[K],
    ctx: ExecutionContext,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
};

export interface UseCaseDispatcher {
  dispatch<K extends RestUseCaseOp>(req: DispatchRequest<K>): Promise<Record<string, unknown>>;
}

export function createUseCaseDispatcher(deps: UseCaseDispatcherDeps): UseCaseDispatcher {
  const { services, documentRepo } = deps;

  async function annotateSearchHitsWithTrust<
    THit extends { readonly documentId: DocumentId; readonly kind: DocumentKind },
  >(principal: Principal, hits: readonly THit[]): Promise<SearchTrustAnnotationResult<THit>> {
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

  const handlers: RestUseCaseHandlerMap = {
    whoami_scope: async (principal) => ({
      ...(await services.token.whoamiScope(principal)),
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
      return { ...(await annotateSearchHitsWithTrust(principal, hits)) };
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
    get_daily_outline: async (principal, args) => ({
      ...(await services.outline.getOrCreateDailyOutline(
        principal,
        args.date ?? todayLocalDateString(),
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
      const annotated = await annotateSearchHitsWithTrust(principal, result.hits);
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

  return {
    async dispatch<K extends RestUseCaseOp>(
      req: DispatchRequest<K>,
    ): Promise<Record<string, unknown>> {
      const { op, principal, input, signal } = req;
      const rawArgs = input as Record<string, unknown>;
      const { spaceId: argSpaceId, documentId: argDocumentId, artifactId: argArtifactId } =
        extractDispatchTargetIds(rawArgs);
      const mutating = resolveRestOpMutating(op, rawArgs);
      const sink: AuditSink = req.ctx.auditSink ?? {};
      const effectiveCtx: ExecutionContext = req.ctx.auditSink
        ? req.ctx
        : { ...req.ctx, auditSink: sink };
      const batchMeta = services.audit.ensureActiveBatchContext(principal, effectiveCtx);
      const defaultResource = argDocumentId
        ? `document:${argDocumentId}`
        : argArtifactId
          ? `artifact:${argArtifactId}`
          : argSpaceId
            ? `space:${argSpaceId}`
            : `op:${op}`;

      const handler = handlers[op] as (
        p: Principal,
        a: RestUseCaseArgsMap[K],
        c: ExecutionContext,
        s?: AbortSignal,
      ) => Promise<Record<string, unknown>>;

      try {
        const result = await handler(principal, input, effectiveCtx, signal);
        if (mutating && !sink.recorded) {
          sink.recorded = true;
          await services.audit
            .recordPrincipalEvent(
              principal,
              {
                transport: effectiveCtx.transport,
                action: op,
                resource: sink.resource ?? defaultResource,
                spaceId: sink.spaceId ?? argSpaceId,
                documentId: sink.documentId ?? argDocumentId,
                decision: "allowed",
                summary: sink.summary ?? `${op} succeeded`,
                beforeRevisionId: sink.beforeRevisionId ?? null,
                afterRevisionId: sink.afterRevisionId ?? null,
                diffPreview: sink.diffPreview ?? null,
                reversible: sink.reversible ?? false,
                irreversibleReason: sink.irreversibleReason ?? null,
                batchId: sink.batchId ?? batchMeta.batchId,
                executionMode: sink.executionMode ?? batchMeta.executionMode,
              },
              effectiveCtx,
            )
            .catch(() => {});
        }
        return result;
      } catch (error) {
        const denied =
          isInkadeError(error) &&
          (error.code === "FORBIDDEN" || error.code === "HARD_DELETE_BLOCKED");
        if ((denied || mutating) && !sink.recorded) {
          sink.recorded = true;
          await services.audit
            .recordPrincipalEvent(
              principal,
              {
                transport: effectiveCtx.transport,
                action: op,
                resource: sink.resource ?? defaultResource,
                spaceId: sink.spaceId ?? argSpaceId,
                documentId: sink.documentId ?? argDocumentId,
                decision: denied ? "denied" : "allowed",
                reason: error instanceof Error ? error.message : String(error),
                summary: `${op} failed`,
                reversible: false,
                irreversibleReason: denied ? "Access denied" : "Operation failed",
                batchId: sink.batchId ?? batchMeta.batchId,
                executionMode: sink.executionMode ?? batchMeta.executionMode,
              },
              effectiveCtx,
            )
            .catch(() => {});
        }
        throw error;
      }
    },
  };
}
