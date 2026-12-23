import {
  ADE_THREAD_STATUSES,
  asDocumentId,
  asProjectId,
  asTaskId,
  AUDIT_PRINCIPAL_KINDS,
  COMMENT_STATUS_FILTERS,
  COMMENT_STATUSES,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
  createEntityChangedPayload,
  createEntityCommentHttpInputSchema,
  dispatchEntityCommentInputSchema,
  INKADE_ERROR_CODES,
  InkadeError,
  listEntityCommentsQuerySchema,
  updateEntityCommentInputSchema,
  type ActorType,
  type AdeThreadBinding,
  type BridgeSessionId,
  type CommentAuthorType,
  type CommentStatus,
  type CommentStatusFilter,
  type ContentTrustTier,
  type CreateEntityCommentHttpInput,
  type DispatchEntityCommentInput,
  type EntityCommentId,
  type EntityCommentRecord,
  type EntityCommentThread,
  type EntityRef,
  type ListEntityCommentsQuery,
  type OpenEntityType,
  type PaginatedEntityCommentsResponse,
  type ScopeAction,
  type Space,
  type SpaceId,
  type ThreadBindingId,
  type UpdateEntityCommentInput,
  type WakeEnvelope,
  type WorkspaceId,
  COMMENT_ANCHOR_KINDS,
  OBJECT_BLOB_SOURCES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  prepareInlineBlobRefs,
  reconcileInlineBlobRefsInTx,
} from "./inline-blob-refs.ts";
import { authorizeTargetEntity } from "./entity-target-auth.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isTrustTierAllowedForEntity,
  isWorkspaceOwnerPrincipal,
  resolvePrincipalActorKey,
} from "./scope-guard.ts";

export interface CommentMentionWakeEvent {
  readonly eventType: "comment_mention";
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly target: EntityRef;
  readonly comment: EntityCommentRecord;
  readonly binding: AdeThreadBinding | null;
  readonly bridgeSessionId?: BridgeSessionId | null | undefined;
  readonly targetTitle: string;
  readonly senderType: "owner" | "collaborator" | "agent";
  readonly senderName: string;
  readonly senderActorId?: string | null | undefined;
  readonly prompt?: string | undefined;
}

export interface ReplyEntityCommentServiceInput {
  readonly bodyMarkdown: string;
  readonly authorType?: CommentAuthorType | undefined;
  readonly authorName?: string | undefined;
  readonly mentionBindingId?: ThreadBindingId | null | undefined;
  readonly bindingId?: ThreadBindingId | null | undefined;
  readonly bridgeSessionId?: BridgeSessionId | null | undefined;
}

export type DispatchCommentResult =
  | {
      readonly dispatched: true;
      readonly comment: EntityCommentRecord;
      readonly binding: AdeThreadBinding | null;
      readonly wakeEvent: WakeEnvelope;
    }
  | {
      readonly dispatched: false;
      readonly comment: EntityCommentRecord;
      readonly binding: AdeThreadBinding | null;
      readonly wakeEvent: null;
    };

export interface EntityCommentServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
  /**
   * Comment-mention wake dispatcher. Receives the outermost pipeline context so the bridge can
   * defer rate-limit bookkeeping, long-poll notifications and SSE until the transaction commits.
   */
  readonly onCommentMentionWake?:
    | ((
        event: CommentMentionWakeEvent,
        ctx?: ExecutionContext,
      ) => Promise<WakeEnvelope | null | void>)
    | undefined;
}

function deriveCommentTrustTier(principal: Principal): ContentTrustTier {
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) return CONTENT_TRUST_TIERS.byKey.AgentAuthored;
  return isWorkspaceOwnerPrincipal(principal) ? "owner_authored" : "collaborator_input";
}

function resolveCommentAuthor(
  principal: Principal,
  explicitType?: CommentAuthorType,
  explicitName?: string,
): {
  readonly authorType: CommentAuthorType;
  readonly authorId: string | null;
  readonly authorName: string;
} {
  if (principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token) {
    return {
      authorType: explicitType ?? "agent",
      authorId: principal.tokenId,
      authorName: explicitName?.trim() || principal.tokenName,
    };
  }
  const owner = isWorkspaceOwnerPrincipal(principal);
  return {
    authorType: explicitType ?? (owner ? "human" : "collaborator"),
    authorId: principal.userId,
    authorName: explicitName?.trim() || principal.userId,
  };
}

export class EntityCommentService {
  constructor(private readonly deps: EntityCommentServiceDeps) {}

  private async authorizeTarget(
    principal: Principal,
    targetType: OpenEntityType,
    targetId: string,
    targetAction: ScopeAction,
    commentAction: ScopeAction,
    commentTrustTier?: ContentTrustTier,
  ) {
    const { loaded, allSpaces } = await authorizeTargetEntity(
      this.deps.kernel,
      principal,
      { entityType: targetType, entityId: targetId },
      targetAction,
      { unsupportedContext: "comments" },
    );
    const trustTier = commentTrustTier ?? loaded.trustTier;
    assertScope(
      principal.scope,
      commentAction,
      {
        entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
        spaceId: loaded.spaceId,
        tags: loaded.tags,
        ...(trustTier !== undefined ? { trustTier } : {}),
      },
      allSpaces,
      { hideUnseen: true },
    );
    return { loaded, allSpaces };
  }

  private async resolveActiveBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    allSpaces: readonly Space[],
  ): Promise<AdeThreadBinding> {
    const binding = await this.deps.kernel.object.getThreadBindingById(
      principal.workspaceId,
      bindingId,
    );
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
    }
    if (binding.spaceId) {
      assertScope(
        principal.scope,
        "read",
        { entityType: binding.target.entityType, spaceId: binding.spaceId },
        allSpaces,
        { hideUnseen: true },
      );
    }
    if (
      binding.releasedAt !== null ||
      binding.status === ADE_THREAD_STATUSES.byKey.Canceled ||
      binding.status === ADE_THREAD_STATUSES.byKey.Failed ||
      binding.status === ADE_THREAD_STATUSES.byKey.Expired
    ) {
      throw new InkadeError(
        "CONFLICT",
        `Thread binding "${bindingId}" is not active for mention dispatch`,
      );
    }
    return binding;
  }

  /**
   * Non-throwing active-binding lookup used by comment creation and offline sync replay. Missing,
   * released, canceled, failed, expired, or scope-hidden bindings degrade to `null` so comment text
   * is never dead-lettered with 409/404; explicit dispatch keeps `resolveActiveBinding` fail-closed.
   */
  async tryResolveActiveBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    allSpaces: readonly Space[],
  ): Promise<AdeThreadBinding | null> {
    try {
      return await this.resolveActiveBinding(principal, bindingId, allSpaces);
    } catch (err) {
      if (
        err instanceof InkadeError &&
        (err.code === INKADE_ERROR_CODES.byKey.NotFound ||
          err.code === INKADE_ERROR_CODES.byKey.Conflict ||
          err.code === INKADE_ERROR_CODES.byKey.Forbidden)
      ) {
        return null;
      }
      throw err;
    }
  }

  private async emitMentionWake(
    principal: Principal,
    comment: EntityCommentRecord,
    targetTitle: string,
    binding: AdeThreadBinding | null,
    promptOverride?: string,
    bridgeSessionId?: BridgeSessionId | null,
    ctx?: ExecutionContext,
  ): Promise<WakeEnvelope | null> {
    if ((!binding && !bridgeSessionId) || !this.deps.onCommentMentionWake) return null;
    const senderType: "owner" | "collaborator" | "agent" =
      principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token
        ? "agent"
        : isWorkspaceOwnerPrincipal(principal)
          ? "owner"
          : "collaborator";
    const wake = await this.deps.onCommentMentionWake(
      {
        eventType: "comment_mention",
        workspaceId: principal.workspaceId,
        spaceId: comment.spaceId,
        target: { entityType: comment.targetType, entityId: comment.targetId },
        comment,
        binding,
        ...(bridgeSessionId ? { bridgeSessionId } : {}),
        targetTitle,
        senderType,
        senderName: comment.authorName,
        senderActorId: principal.actorId,
        ...(promptOverride ? { prompt: promptOverride } : {}),
      },
      ctx,
    );
    return wake ?? null;
  }

  private publishCommentEvent(
    principal: Principal,
    action: "commented" | "updated" | "resolved" | "deleted",
    comment: EntityCommentRecord,
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    const publish = () =>
      this.deps.sseHub.publish({
        type: "entity.changed",
        workspaceId: principal.workspaceId,
        spaceId: comment.spaceId,
        entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
        entityId: comment.id,
        actorType: principal.actorType,
        payload: createEntityChangedPayload({
          entity: "entity_comment",
          action,
          entityId: comment.id,
          commentId: comment.id,
          target: { entityType: comment.targetType, entityId: comment.targetId },
          relatedDocumentId:
            comment.targetType === CORE_ENTITY_TYPES.byKey.Document
              ? asDocumentId(comment.targetId)
              : null,
          taskId:
            comment.targetType === CORE_ENTITY_TYPES.byKey.Task
              ? asTaskId(comment.targetId)
              : null,
          projectId:
            comment.targetType === CORE_ENTITY_TYPES.byKey.Project
              ? asProjectId(comment.targetId)
              : null,
        }),
      });
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      return;
    }
    publish();
  }

  async listComments(
    principal: Principal,
    rawQuery?: ListEntityCommentsQuery,
  ): Promise<PaginatedEntityCommentsResponse> {
    const query = listEntityCommentsQuerySchema.parse(rawQuery ?? {});
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    if (query.spaceId) {
      if (!allSpaces.some((s) => s.id === query.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, spaceId: query.spaceId },
        allSpaces,
        { hideUnseen: true },
      );
    }
    if (query.targetType && query.targetId) {
      await this.authorizeTarget(principal, query.targetType, query.targetId, "read", "read");
    }
    const pushdown = buildEntityScopePushdown(principal, allSpaces, "entity_comment");
    if (pushdown.isEmpty) {
      return { comments: [], total: 0, hasMore: false };
    }
    return this.deps.kernel.object.listComments(principal.workspaceId, {
      ...query,
      spaceIds: pushdown.filter.spaceIds,
      tagAllowlist: pushdown.filter.tagAllowlist,
      allowedTrustTiers: pushdown.filter.allowedTrustTiers,
      includeSystem: pushdown.filter.includeSystem,
    });
  }

  async listCommentThreads(
    principal: Principal,
    targetType: OpenEntityType,
    targetId: string,
    status: CommentStatusFilter = COMMENT_STATUS_FILTERS.byKey.All,
  ): Promise<readonly EntityCommentThread[]> {
    await this.authorizeTarget(principal, targetType, targetId, "read", "read");
    const threads = await this.deps.kernel.object.listCommentThreads(
      principal.workspaceId,
      { entityType: targetType, entityId: targetId },
    );
    const trustAllows = (comment: EntityCommentRecord): boolean =>
      isTrustTierAllowedForEntity(principal.scope, "entity_comment", comment.trustTier);
    const visibleThreads = threads
      .filter((thread) => trustAllows(thread.root))
      .map((thread) => ({
        root: thread.root,
        replies: thread.replies.filter(trustAllows),
      }));
    return status === COMMENT_STATUS_FILTERS.byKey.All
      ? visibleThreads
      : visibleThreads.filter((t) => t.root.status === status);
  }

  async getComment(
    principal: Principal,
    commentId: EntityCommentId,
  ): Promise<EntityCommentRecord> {
    const comment = await this.deps.kernel.object.getCommentById(
      principal.workspaceId,
      commentId,
    );
    if (!comment || comment.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Entity comment "${commentId}" not found`);
    }
    await this.authorizeTarget(
      principal,
      comment.targetType,
      comment.targetId,
      "read",
      "read",
      comment.trustTier,
    );
    return comment;
  }

  async createComment(
    principal: Principal,
    rawInput: CreateEntityCommentHttpInput & {
      readonly mentionBindingId?: ThreadBindingId | null | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<EntityCommentRecord> {
    assertNonEmptyWritePrincipal(principal, "create comment");
    const parsed = createEntityCommentHttpInputSchema.parse(rawInput);
    const mentionBindingId =
      rawInput.mentionBindingId !== undefined ? rawInput.mentionBindingId : parsed.bindingId;
    const bridgeSessionId = rawInput.bridgeSessionId ?? parsed.bridgeSessionId;

    const { loaded: target, allSpaces } = await this.authorizeTarget(
      principal,
      parsed.targetType,
      parsed.targetId,
      "read",
      "append",
      deriveCommentTrustTier(principal),
    );
    if (parsed.parentId) {
      const parent = await this.deps.kernel.object.getCommentById(
        principal.workspaceId,
        parsed.parentId,
      );
      if (
        !parent ||
        parent.deletedAt !== null ||
        parent.targetType !== parsed.targetType ||
        parent.targetId !== parsed.targetId
      ) {
        throw new InkadeError("NOT_FOUND", `Parent comment "${parsed.parentId}" not found`);
      }
    }

    const activeBinding = mentionBindingId
      ? await this.tryResolveActiveBinding(principal, mentionBindingId, allSpaces)
      : null;
    const author = resolveCommentAuthor(principal, parsed.authorType, parsed.authorName);
    const prepared = await prepareInlineBlobRefs(
      this.deps.kernel,
      principal,
      [parsed.bodyMarkdown],
      allSpaces,
    );

    let created = await this.deps.kernel.withTx(async () => {
      const comment = await this.deps.kernel.object.createComment(principal.workspaceId, {
        ...(parsed.id !== undefined ? { id: parsed.id } : {}),
        spaceId: target.spaceId,
        targetType: parsed.targetType,
        targetId: parsed.targetId,
        parentId: parsed.parentId ?? null,
        anchorKind: parsed.anchorKind,
        color: parsed.color,
        anchor: parsed.anchor ?? null,
        bodyMarkdown: parsed.bodyMarkdown,
        trustTier: deriveCommentTrustTier(principal),
        authorType: author.authorType,
        authorId: author.authorId,
        authorName: author.authorName,
        bindingId: activeBinding?.id ?? null,
      });
      await reconcileInlineBlobRefsInTx(this.deps.kernel, {
        workspaceId: principal.workspaceId,
        objectType: parsed.targetType,
        objectId: parsed.targetId,
        prepared,
        sourceRefId: comment.id,
        spaceId: target.spaceId,
        callerActorKey: resolvePrincipalActorKey(principal),
      });
      return comment;
    });

    const wake = await this.emitMentionWake(
      principal,
      created,
      target.title,
      activeBinding,
      undefined,
      bridgeSessionId,
      ctx,
    );
    if (wake) {
      await this.deps.kernel.withTx(() =>
        this.deps.kernel.object.markCommentsSentToAgent(
          principal.workspaceId,
          [created.id],
          wake.id,
          new Date().toISOString(),
        ),
      );
      created =
        (await this.deps.kernel.object.getCommentById(principal.workspaceId, created.id)) ??
        created;
    }

    await this.deps.auditService?.captureOrRecord(
      principal,
      {
        fallbackAction: "entity_comment.create",
        fallbackResource: "entity_comment",
        action: "entity_comment.create",
        resource: "entity_comment",
        spaceId: created.spaceId,
        summary: `Comment on ${created.targetType}:${created.targetId}`,
        reversible: true,
      },
      ctx,
    );
    this.publishCommentEvent(principal, "commented", created, ctx);
    return created;
  }

  async replyComment(
    principal: Principal,
    parentCommentId: EntityCommentId,
    input: ReplyEntityCommentServiceInput,
    ctx?: ExecutionContext,
  ): Promise<EntityCommentRecord> {
    if (!input.bodyMarkdown || input.bodyMarkdown.trim().length === 0) {
      throw new InkadeError("VALIDATION_ERROR", "Reply bodyMarkdown must not be empty");
    }
    const parent = await this.getComment(principal, parentCommentId);
    return this.createComment(
      principal,
      {
        targetType: parent.targetType,
        targetId: parent.targetId,
        parentId: parent.id,
        anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity,
        color: parent.color,
        bodyMarkdown: input.bodyMarkdown,
        authorType: input.authorType,
        authorName: input.authorName,
        bindingId: input.mentionBindingId ?? input.bindingId ?? null,
        mentionBindingId: input.mentionBindingId ?? input.bindingId ?? null,
        ...(input.bridgeSessionId !== undefined ? { bridgeSessionId: input.bridgeSessionId } : {}),
      },
      ctx,
    );
  }

  /**
   * Shared comment mutation path: `prepareInlineBlobRefs` runs lock-free outside the transaction,
   * then the comment row update and inline blob reconciliation commit atomically together so any
   * mutation of `bodyMarkdown` (PATCH or agent dispatch) preserves `object_blobs` ownership.
   */
  private async updateCommentWithInlineBlobRefs(
    principal: Principal,
    existing: EntityCommentRecord,
    patch: UpdateEntityCommentInput,
    allSpaces: readonly Space[],
    options?: { readonly resolvedByType?: ActorType | null | undefined },
  ): Promise<EntityCommentRecord> {
    const prepared = await prepareInlineBlobRefs(
      this.deps.kernel,
      principal,
      [patch.bodyMarkdown ?? existing.bodyMarkdown],
      allSpaces,
      [],
      [existing.bodyMarkdown],
    );
    return this.deps.kernel.withTx(async () => {
      const comment = await this.deps.kernel.object.updateComment(
        principal.workspaceId,
        existing.id,
        patch,
        options,
      );
      await reconcileInlineBlobRefsInTx(this.deps.kernel, {
        workspaceId: principal.workspaceId,
        objectType: existing.targetType,
        objectId: existing.targetId,
        prepared,
        sourceRefId: existing.id,
        spaceId: existing.spaceId,
        callerActorKey: resolvePrincipalActorKey(principal),
      });
      return comment;
    });
  }

  async updateComment(
    principal: Principal,
    commentId: EntityCommentId,
    rawInput: UpdateEntityCommentInput,
    ctx?: ExecutionContext,
  ): Promise<EntityCommentRecord> {
    assertNonEmptyWritePrincipal(principal, "update comment");
    const parsed = updateEntityCommentInputSchema.parse(rawInput);
    const existing = await this.getComment(principal, commentId);
    const { allSpaces } = await this.authorizeTarget(
      principal,
      existing.targetType,
      existing.targetId,
      "read",
      "write",
      existing.trustTier,
    );
    if (parsed.bindingId) {
      await this.resolveActiveBinding(principal, parsed.bindingId, allSpaces);
    }
    const updated = await this.updateCommentWithInlineBlobRefs(
      principal,
      existing,
      parsed,
      allSpaces,
      {
        resolvedByType:
          parsed.status === COMMENT_STATUSES.byKey.Resolved
            ? principal.actorType
            : parsed.status === COMMENT_STATUSES.byKey.Open
              ? null
              : undefined,
      },
    );
    this.publishCommentEvent(principal, "updated", updated, ctx);
    return updated;
  }

  resolveComment(
    principal: Principal,
    commentId: EntityCommentId,
    ctx?: ExecutionContext,
  ): Promise<EntityCommentRecord> {
    return this.setCommentStatus(principal, commentId, "resolved", ctx);
  }

  reopenComment(
    principal: Principal,
    commentId: EntityCommentId,
    ctx?: ExecutionContext,
  ): Promise<EntityCommentRecord> {
    return this.setCommentStatus(principal, commentId, "open", ctx);
  }

  private async setCommentStatus(
    principal: Principal,
    commentId: EntityCommentId,
    status: CommentStatus,
    ctx?: ExecutionContext,
  ): Promise<EntityCommentRecord> {
    assertNonEmptyWritePrincipal(principal, "change comment status");
    const existing = await this.getComment(principal, commentId);
    await this.authorizeTarget(
      principal,
      existing.targetType,
      existing.targetId,
      "read",
      "write",
      existing.trustTier,
    );
    const updated = await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.updateCommentStatus(principal.workspaceId, commentId, {
        status,
        resolvedAt: status === COMMENT_STATUSES.byKey.Resolved ? new Date().toISOString() : null,
        resolvedByType: status === COMMENT_STATUSES.byKey.Resolved ? (principal.actorType as ActorType) : null,
      }),
    );
    this.publishCommentEvent(
      principal,
      status === COMMENT_STATUSES.byKey.Resolved ? "resolved" : "updated",
      updated,
      ctx,
    );
    return updated;
  }

  async deleteComment(
    principal: Principal,
    commentId: EntityCommentId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly deleted: true; readonly id: EntityCommentId }> {
    assertNonEmptyWritePrincipal(principal, "delete comment");
    const existing = await this.getComment(principal, commentId);
    await this.authorizeTarget(
      principal,
      existing.targetType,
      existing.targetId,
      "read",
      "soft_delete",
      existing.trustTier,
    );
    await this.deps.kernel.withTx(async () => {
      await this.deps.kernel.object.deleteComment(principal.workspaceId, commentId);
      await this.deps.kernel.blob.unbindObjectBlobs(
        principal.workspaceId,
        existing.targetType,
        existing.targetId,
        { source: OBJECT_BLOB_SOURCES.byKey.InlineRef, sourceRefId: commentId },
      );
    });
    this.publishCommentEvent(principal, "deleted", existing, ctx);
    return { deleted: true, id: commentId };
  }

  async dispatchCommentToAgent(
    principal: Principal,
    commentId: EntityCommentId,
    rawInput?: DispatchEntityCommentInput,
    ctx?: ExecutionContext,
  ): Promise<DispatchCommentResult> {
    assertNonEmptyWritePrincipal(principal, "dispatch comment to agent");
    const parsed = dispatchEntityCommentInputSchema.parse(rawInput ?? {});
    const existing = await this.getComment(principal, commentId);
    const { loaded: target, allSpaces } = await this.authorizeTarget(
      principal,
      existing.targetType,
      existing.targetId,
      "read",
      "write",
      existing.trustTier,
    );

    let binding: AdeThreadBinding | null = null;
    const requestedBindingId = parsed.bindingId ?? existing.bindingId;
    if (requestedBindingId) {
      binding = await this.resolveActiveBinding(principal, requestedBindingId, allSpaces);
    } else if (!parsed.bridgeSessionId) {
      const bindings = await this.deps.kernel.object.listThreadBindings(
        principal.workspaceId,
        { targetType: existing.targetType, targetId: existing.targetId },
      );
      binding =
        bindings.find(
          (b) =>
            b.releasedAt === null &&
            b.status !== ADE_THREAD_STATUSES.byKey.Canceled &&
            b.status !== ADE_THREAD_STATUSES.byKey.Failed &&
            b.status !== ADE_THREAD_STATUSES.byKey.Expired &&
            (!b.spaceId ||
              hasScopeAccess(
                principal.scope,
                "read",
                { entityType: b.target.entityType, spaceId: b.spaceId },
                allSpaces,
              )),
        ) ?? null;
    }

    let comment = existing;
    if (parsed.bodyMarkdown && parsed.bodyMarkdown !== existing.bodyMarkdown) {
      comment = await this.updateCommentWithInlineBlobRefs(
        principal,
        existing,
        { bodyMarkdown: parsed.bodyMarkdown },
        allSpaces,
      );
    }

    const wakeEvent = await this.emitMentionWake(
      principal,
      comment,
      target.title,
      binding,
      parsed.promptOverride,
      parsed.bridgeSessionId,
      ctx,
    );
    if (wakeEvent) {
      if (!binding && wakeEvent.bindingId) {
        binding = await this.deps.kernel.object.getThreadBindingById(
          principal.workspaceId,
          wakeEvent.bindingId,
        );
      }
      await this.deps.kernel.withTx(() =>
        this.deps.kernel.object.markCommentsSentToAgent(
          principal.workspaceId,
          [comment.id],
          wakeEvent.id,
          new Date().toISOString(),
        ),
      );
      comment =
        (await this.deps.kernel.object.getCommentById(principal.workspaceId, comment.id)) ??
        comment;
    }

    this.publishCommentEvent(principal, "updated", comment, ctx);
    const enrichedBinding =
      binding &&
      binding.target.entityType === target.target.entityType &&
      binding.target.entityId === target.target.entityId
        ? { ...binding, targetTitle: target.title }
        : binding;
    if (wakeEvent) {
      return { dispatched: true, comment, binding: enrichedBinding, wakeEvent };
    }
    return { dispatched: false, comment, binding: enrichedBinding, wakeEvent: null };
  }

  /**
   * Emits a comment-mention wake for a comment created via Sync Push when it names an active
   * thread binding. Already-released/terminal bindings degrade silently so offline comments still land.
   */
  async dispatchMentionWakeForSyncedComment(
    principal: Principal,
    comment: EntityCommentRecord,
    targetTitle: string,
    bindingId: ThreadBindingId | null,
    allSpaces: readonly Space[],
    ctx?: ExecutionContext,
    bridgeSessionId?: BridgeSessionId | null,
  ): Promise<EntityCommentRecord> {
    const activeBinding = bindingId
      ? await this.tryResolveActiveBinding(principal, bindingId, allSpaces)
      : null;
    if (!activeBinding && !bridgeSessionId) return comment;
    const wake = await this.emitMentionWake(
      principal,
      comment,
      targetTitle,
      activeBinding,
      undefined,
      bridgeSessionId,
      ctx,
    );
    if (!wake) return comment;
    await this.deps.kernel.withTx(() =>
      this.deps.kernel.object.markCommentsSentToAgent(
        principal.workspaceId,
        [comment.id],
        wake.id,
        new Date().toISOString(),
      ),
    );
    return (
      (await this.deps.kernel.object.getCommentById(principal.workspaceId, comment.id)) ??
      comment
    );
  }
}
