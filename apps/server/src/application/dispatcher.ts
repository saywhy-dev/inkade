import {
  asDocumentArtifactId,
  asDocumentId,
  asSpaceId,
  extractPendingBlocks,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  isInkadeError,
  todayLocalDateString,
  type ContentTrustTier,
  type CreateOutlineNodeInput,
  type DocumentArtifactId,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type InkadeError,
  type InkadeMcpToolName,
  type InkadeToolArgsMap,
  type OutlineNodeId,
  type SpaceId,
  type UpdateDocumentArtifactInput,
  type UpdateOutlineNodeInput,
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

export type DispatcherInput<K extends InkadeMcpToolName> = K extends "append_outline_node"
  ? CreateOutlineNodeInput | InkadeToolArgsMap["append_outline_node"]
  : K extends "update_outline_node"
    ?
        | ({
            readonly nodeId: OutlineNodeId;
            readonly documentId?: DocumentId | undefined;
          } & UpdateOutlineNodeInput)
        | InkadeToolArgsMap["update_outline_node"]
    : K extends "update_document_artifact"
      ?
          | ({ readonly artifactId: DocumentArtifactId } & UpdateDocumentArtifactInput)
          | InkadeToolArgsMap["update_document_artifact"]
      : InkadeToolArgsMap[K];

export interface DispatchRequest<K extends InkadeMcpToolName = InkadeMcpToolName> {
  readonly op: K;
  readonly principal: Principal;
  readonly input: DispatcherInput<K>;
  readonly ctx: ExecutionContext;
  readonly signal?: AbortSignal | undefined;
}

export interface ConflictErrorContext {
  readonly current?: unknown;
  readonly fix?: string | undefined;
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

export function resolveOperationMutating(
  op: InkadeMcpToolName,
  args: Record<string, unknown>,
): boolean {
  if (op === "get_thread_binding") {
    return Boolean((args as InkadeToolArgsMap["get_thread_binding"]).consumeSteering);
  }
  if (op === "poll_wake_events") {
    return (args as InkadeToolArgsMap["poll_wake_events"]).markDelivered !== false;
  }
  return INKADE_TOOL_DEFINITIONS_BY_NAME[op].mutating;
}

async function resolveConflictCurrentSnapshot(
  services: InkadeServices,
  principal: Principal,
  error: InkadeError,
  argDocumentId: DocumentId | null,
  argArtifactId: DocumentArtifactId | null,
): Promise<unknown> {
  if (error.code !== "VERSION_CONFLICT" && error.code !== "CONFLICT") {
    return undefined;
  }
  if (argArtifactId) {
    const latestArtifact = await services.artifact
      .getArtifact(principal, argArtifactId)
      .catch(() => null);
    if (latestArtifact) {
      return {
        artifactId: latestArtifact.id,
        documentId: latestArtifact.documentId,
        title: latestArtifact.title,
        sha256: latestArtifact.sha256,
        version: latestArtifact.version,
        heightPx: latestArtifact.heightPx,
        updatedAt: latestArtifact.updatedAt,
        ...(error.details ? { details: error.details } : {}),
      };
    }
  }
  if (argDocumentId) {
    const latestDoc = await services.document
      .getDocument(principal, argDocumentId)
      .catch(() => null);
    if (latestDoc) {
      const isPendingConflict = error.details?.reason === "PENDING_BLOCK_NOT_FOUND";
      return {
        documentId: latestDoc.id,
        title: latestDoc.title,
        kind: latestDoc.kind,
        version: latestDoc.version,
        updatedAt: latestDoc.updatedAt,
        lastEditedByType: latestDoc.lastEditedByType,
        trashedAt: latestDoc.trashedAt,
        ...(isPendingConflict
          ? {
              contentMarkdown: latestDoc.contentMarkdown,
              pendingBlocks: extractPendingBlocks(latestDoc.contentMarkdown).map((block) => ({
                id: block.id,
                label: block.label,
                status: block.status,
              })),
            }
          : {}),
        ...(error.details ? { details: error.details } : {}),
      };
    }
  }
  return error.details;
}

export async function resolveConflictErrorContext(
  services: InkadeServices,
  principal: Principal,
  error: unknown,
  args: Record<string, unknown>,
): Promise<ConflictErrorContext> {
  if (!isInkadeError(error)) {
    return {};
  }
  const { documentId: argDocumentId, artifactId: argArtifactId } =
    extractDispatchTargetIds(args);
  const current = await resolveConflictCurrentSnapshot(
    services,
    principal,
    error,
    argDocumentId,
    argArtifactId,
  );
  const pendingFix =
    error.details?.reason === "PENDING_BLOCK_NOT_FOUND"
      ? "目标占位块已不存在（可能已被人类删除或转为手写段落）。请先调用 get_document 检查最新文档与剩余占位块，切勿盲目追加重复段落（Target pending block not found; it may have been removed or converted by a human. Call get_document to inspect current content before proceeding）。"
      : error.code === "VERSION_CONFLICT" && argArtifactId
        ? "Artifact sha256 冲突（可能已被并发修改）。请使用 current.sha256 作为 ifMatchSha256 重新调用 update_document_artifact（Artifact sha256 conflict. Re-read current.sha256 and retry update_document_artifact with ifMatchSha256 set to current.sha256）。"
        : undefined;
  return {
    ...(current !== undefined ? { current } : {}),
    ...(pendingFix ? { fix: pendingFix } : {}),
  };
}

type UseCaseHandlerMap = {
  readonly [K in InkadeMcpToolName]: (
    principal: Principal,
    args: DispatcherInput<K>,
    ctx: ExecutionContext,
    signal?: AbortSignal,
  ) => Promise<Record<string, unknown>>;
};

export interface UseCaseDispatcher {
  dispatch<K extends InkadeMcpToolName>(
    req: DispatchRequest<K>,
  ): Promise<Record<string, unknown>>;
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

  const handlers: UseCaseHandlerMap = {
    whoami_scope: async (principal) => ({
      ...(await services.token.whoamiScope(principal)),
    }),
    list_spaces: async (principal, args) => ({
      spaces: await services.space.listSpaces(principal, {
        includeArchived: args.includeArchived,
      }),
    }),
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
    list_documents: async (principal, args) => ({
      documents: await services.document.listDocuments(principal, args),
    }),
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
    append_outline_node: async (principal, args, ctx) => {
      const input = args as CreateOutlineNodeInput;
      return {
        node: await services.outline.createNode(
          principal,
          {
            ...input,
            authorType: input.authorType ?? (ctx.transport === "mcp" ? "agent" : "human"),
          },
          ctx,
        ),
      };
    },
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
    append_node_reply: async (principal, args, ctx) => ({
      node: await services.outline.createNode(
        principal,
        {
          documentId: args.documentId,
          parentNodeId: args.parentNodeId,
          contentMarkdown: args.contentMarkdown,
          noteMarkdown: args.noteMarkdown,
          checked: args.checked,
          collapsed: false,
          authorType: "agent",
          sourceBindingId: args.sourceBindingId,
        },
        ctx,
      ),
    }),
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
    create_upload_url: async (principal, args) => ({
      ...(await services.attachment.createUploadSpec(principal, args)),
    }),
    clip_url: async (principal, args, ctx) => ({
      ...(await services.clipper.ingestUrl(principal, args, ctx)),
    }),
    batch_mutate_outline: async (principal, args, ctx) => ({
      ...(await services.outline.batchMutate(principal, args, ctx)),
    }),
    list_tasks: async (principal, args) => ({
      tasks: await services.task.listTasks(principal, args),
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
    upsert_task: async (principal, args, ctx) => ({
      ...(await services.task.upsertTask(principal, args, ctx)),
    }),
    list_highlights: async (principal, args) => {
      if (args.documentId) {
        return {
          highlights: await services.highlight.listHighlights(principal, args.documentId),
        };
      }
      const res = await services.highlight.listWorkspaceHighlights(principal, args);
      return {
        highlights: res.highlights,
        total: res.total,
        hasMore: res.hasMore,
      };
    },
    create_highlight: async (principal, args) => {
      const { documentId, ...input } = args;
      return {
        highlight: await services.highlight.createHighlight(principal, documentId, input),
      };
    },
    list_templates: async (principal, args) => ({
      templates: await services.template.listTemplates(principal, args.kind),
    }),
    create_from_template: async (principal, args, ctx) => ({
      ...(await services.template.applyTemplate(
        principal,
        args.templateId,
        (() => {
          const { templateId: _tid, ...rest } = args;
          return rest;
        })(),
        ctx,
      )),
    }),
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
    reply_comment_thread: async (principal, args) => ({
      ...(await services.highlight.replyFromAgent(principal, args)),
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
    validate_document_artifact: (principal, args) => {
      void principal;
      return Promise.resolve({
        ...services.artifact.validateArtifact(args),
      });
    },
  };

  return {
    async dispatch<K extends InkadeMcpToolName>(
      req: DispatchRequest<K>,
    ): Promise<Record<string, unknown>> {
      const { op, principal, input, signal } = req;
      const rawArgs = input as Record<string, unknown>;
      const { spaceId: argSpaceId, documentId: argDocumentId, artifactId: argArtifactId } =
        extractDispatchTargetIds(rawArgs);
      const mutating = resolveOperationMutating(op, rawArgs);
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
        a: DispatcherInput<K>,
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

        if (
          effectiveCtx.transport === "mcp" &&
          effectiveCtx.bridgeContext?.sessionId &&
          op !== "poll_wake_events"
        ) {
          const piggybackWakes = await services.wake
            .pollWakeEvents(
              principal,
              {
                adeKind: effectiveCtx.bridgeContext.host,
                externalThreadId: effectiveCtx.bridgeContext.sessionId,
                workspacePath: effectiveCtx.bridgeContext.workspacePath,
                markDelivered: true,
              },
              effectiveCtx.bridgeContext,
            )
            .catch(() => []);
          if (piggybackWakes.length > 0) {
            return {
              ...result,
              _inkadeWakeMessages: piggybackWakes,
            };
          }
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
