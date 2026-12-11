import {
  asDocumentId,
  asProjectId,
  asTaskId,
  createEntityCommentInputSchema,
  dispatchEntityCommentInputSchema,
  InkadeError,
  listEntityCommentsQuerySchema,
  updateEntityCommentInputSchema,
  type ActorType,
  type AdeThreadBinding,
  type CommentAuthorType,
  type CommentStatus,
  type ContentTrustTier,
  type CreateEntityCommentInput,
  type DispatchEntityCommentInput,
  type EntityCommentId,
  type EntityCommentRecord,
  type EntityCommentThread,
  type EntityRef,
  type EntityType,
  type ListEntityCommentsQuery,
  type PaginatedEntityCommentsResponse,
  type ScopeAction,
  type Space,
  type SpaceId,
  type ThreadBindingId,
  type UpdateEntityCommentInput,
  type WakeEnvelope,
  type WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityCommentRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  SpaceRepo,
  TaskRepo,
  ThreadBindingRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import { authorizePolymorphicEntity } from "./entity-target-auth.ts";
import {
  assertNonEmptyWritePrincipal,
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
  isWorkspaceOwnerPrincipal,
} from "./scope-guard.ts";

export interface CommentMentionWakeEvent {
  readonly eventType: "comment_mention";
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly target: EntityRef;
  readonly comment: EntityCommentRecord;
  readonly binding: AdeThreadBinding;
  readonly targetTitle: string;
  readonly senderType: "owner" | "collaborator" | "agent";
  readonly senderName: string;
  readonly prompt?: string | undefined;
}

export interface ReplyEntityCommentServiceInput {
  readonly bodyMarkdown: string;
  readonly authorType?: CommentAuthorType | undefined;
  readonly authorName?: string | undefined;
  readonly mentionBindingId?: ThreadBindingId | null | undefined;
  readonly bindingId?: ThreadBindingId | null | undefined;
}

export interface DispatchCommentResult {
  readonly comment: EntityCommentRecord;
  readonly binding: AdeThreadBinding | null;
  readonly wakeEvent: WakeEnvelope | null;
}

export interface EntityCommentServiceDeps {
  readonly tx: TransactionRunner;
  readonly entityCommentRepo: EntityCommentRepo;
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly taskRepo: TaskRepo;
  readonly projectRepo: ProjectRepo;
  readonly outlineRepo: OutlineRepo;
  readonly entityTagRepo: EntityTagRepo;
  readonly threadBindingRepo: ThreadBindingRepo;
  readonly sseHub: SseHub;
  readonly auditService?: AuditService | undefined;
  readonly onCommentMentionWake?:
    | ((event: CommentMentionWakeEvent) => Promise<WakeEnvelope | null | void>)
    | undefined;
}

function deriveCommentTrustTier(principal: Principal): ContentTrustTier {
  if (principal.kind === "token") return "agent_authored";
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
  if (principal.kind === "token") {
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
    targetType: EntityType,
    targetId: string,
    targetAction: ScopeAction,
    commentAction: ScopeAction,
  ) {
    const ctx = await authorizePolymorphicEntity(
      this.deps,
      principal,
      targetType,
      targetId,
      targetAction,
      "comments",
    );
    assertScope(
      principal.scope,
      commentAction,
      { entityType: "entity_comment", spaceId: ctx.spaceId, tags: ctx.tags },
      ctx.allSpaces,
      { hideUnseen: true },
    );
    return ctx;
  }

  private async resolveActiveBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    allSpaces: readonly Space[],
  ): Promise<AdeThreadBinding> {
    const binding = await this.deps.threadBindingRepo.getThreadBindingById(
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
      binding.status === "canceled" ||
      binding.status === "failed" ||
      binding.status === "expired"
    ) {
      throw new InkadeError(
        "CONFLICT",
        `Thread binding "${bindingId}" is not active for mention dispatch`,
      );
    }
    return binding;
  }

  private async emitMentionWake(
    principal: Principal,
    comment: EntityCommentRecord,
    targetTitle: string,
    binding: AdeThreadBinding | null,
    promptOverride?: string,
  ): Promise<WakeEnvelope | null> {
    if (!binding || !this.deps.onCommentMentionWake) return null;
    const senderType: "owner" | "collaborator" | "agent" =
      principal.kind === "token"
        ? "agent"
        : isWorkspaceOwnerPrincipal(principal)
          ? "owner"
          : "collaborator";
    const wake = await this.deps.onCommentMentionWake({
      eventType: "comment_mention",
      workspaceId: principal.workspaceId,
      spaceId: comment.spaceId,
      target: { entityType: comment.targetType, entityId: comment.targetId },
      comment,
      binding,
      targetTitle,
      senderType,
      senderName: comment.authorName,
      ...(promptOverride ? { prompt: promptOverride } : {}),
    });
    return wake ?? null;
  }

  private publishCommentEvent(
    principal: Principal,
    action: "commented" | "updated" | "resolved" | "deleted",
    comment: EntityCommentRecord,
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    this.deps.sseHub.publish({
      type: "entity.changed",
      workspaceId: principal.workspaceId,
      spaceId: comment.spaceId,
      entityType: "entity_comment",
      entityId: comment.id,
      actorType: principal.actorType,
      payload: {
        entity: "entity_comment",
        action,
        entityId: comment.id,
        commentId: comment.id,
        target: { entityType: comment.targetType, entityId: comment.targetId },
        ...(comment.targetType === "document"
          ? { relatedDocumentId: asDocumentId(comment.targetId) }
          : {}),
        ...(comment.targetType === "task"
          ? { taskId: asTaskId(comment.targetId) }
          : {}),
        ...(comment.targetType === "project"
          ? { projectId: asProjectId(comment.targetId) }
          : {}),
      },
    });
  }

  async listComments(
    principal: Principal,
    rawQuery?: ListEntityCommentsQuery,
  ): Promise<PaginatedEntityCommentsResponse> {
    const query = listEntityCommentsQuerySchema.parse(rawQuery ?? {});
    const allSpaces = await getAllWorkspaceSpaces(
      this.deps.spaceRepo,
      principal.workspaceId,
    );
    if (query.spaceId) {
      if (!allSpaces.some((s) => s.id === query.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: "entity_comment", spaceId: query.spaceId },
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
    return this.deps.entityCommentRepo.listComments(principal.workspaceId, {
      ...query,
      spaceIds: pushdown.filter.spaceIds,
      tagAllowlist: pushdown.filter.tagAllowlist,
      allowedTrustTiers: pushdown.filter.allowedTrustTiers,
      includeSystem: pushdown.filter.includeSystem,
    });
  }

  async listCommentThreads(
    principal: Principal,
    targetType: EntityType,
    targetId: string,
    status: CommentStatus | "all" = "all",
  ): Promise<readonly EntityCommentThread[]> {
    await this.authorizeTarget(principal, targetType, targetId, "read", "read");
    const threads = await this.deps.entityCommentRepo.listCommentThreads(
      principal.workspaceId,
      { entityType: targetType, entityId: targetId },
    );
    return status === "all" ? threads : threads.filter((t) => t.root.status === status);
  }

  async getComment(
    principal: Principal,
    commentId: EntityCommentId,
  ): Promise<EntityCommentRecord> {
    const comment = await this.deps.entityCommentRepo.getCommentById(
      principal.workspaceId,
      commentId,
    );
    if (!comment || comment.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Entity comment "${commentId}" not found`);
    }
    await this.authorizeTarget(principal, comment.targetType, comment.targetId, "read", "read");
    return comment;
  }

  async createComment(
    principal: Principal,
    rawInput: CreateEntityCommentInput & {
      readonly mentionBindingId?: ThreadBindingId | null | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<EntityCommentRecord> {
    assertNonEmptyWritePrincipal(principal, "create comment");
    const parsed = createEntityCommentInputSchema.parse(rawInput);
    const mentionBindingId =
      rawInput.mentionBindingId !== undefined ? rawInput.mentionBindingId : parsed.bindingId;

    const target = await this.authorizeTarget(
      principal,
      parsed.targetType,
      parsed.targetId,
      "read",
      "append",
    );
    if (parsed.parentId) {
      const parent = await this.deps.entityCommentRepo.getCommentById(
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
      ? await this.resolveActiveBinding(principal, mentionBindingId, target.allSpaces)
      : null;
    const author = resolveCommentAuthor(principal, parsed.authorType, parsed.authorName);

    let created = await this.deps.tx.runInTx(() =>
      this.deps.entityCommentRepo.createComment(principal.workspaceId, {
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
      }),
    );

    const wake = await this.emitMentionWake(principal, created, target.title, activeBinding);
    if (wake) {
      await this.deps.tx.runInTx(() =>
        this.deps.entityCommentRepo.markCommentsSentToAgent(
          principal.workspaceId,
          [created.id],
          wake.id,
          new Date().toISOString(),
        ),
      );
      created =
        (await this.deps.entityCommentRepo.getCommentById(principal.workspaceId, created.id)) ??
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
        anchorKind: "entity",
        color: parent.color,
        bodyMarkdown: input.bodyMarkdown,
        authorType: input.authorType,
        authorName: input.authorName,
        bindingId: input.mentionBindingId ?? input.bindingId ?? null,
        mentionBindingId: input.mentionBindingId ?? input.bindingId ?? null,
      },
      ctx,
    );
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
    const target = await this.authorizeTarget(
      principal,
      existing.targetType,
      existing.targetId,
      "read",
      "write",
    );
    if (parsed.bindingId) {
      await this.resolveActiveBinding(principal, parsed.bindingId, target.allSpaces);
    }
    const updated = await this.deps.tx.runInTx(() =>
      this.deps.entityCommentRepo.updateComment(principal.workspaceId, commentId, parsed, {
        resolvedByType:
          parsed.status === "resolved"
            ? (principal.actorType as ActorType)
            : parsed.status === "open"
              ? null
              : undefined,
      }),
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
    await this.authorizeTarget(principal, existing.targetType, existing.targetId, "read", "write");
    const updated = await this.deps.tx.runInTx(() =>
      this.deps.entityCommentRepo.updateCommentStatus(principal.workspaceId, commentId, {
        status,
        resolvedAt: status === "resolved" ? new Date().toISOString() : null,
        resolvedByType: status === "resolved" ? (principal.actorType as ActorType) : null,
      }),
    );
    this.publishCommentEvent(
      principal,
      status === "resolved" ? "resolved" : "updated",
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
    );
    await this.deps.tx.runInTx(() =>
      this.deps.entityCommentRepo.deleteComment(principal.workspaceId, commentId),
    );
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
    const target = await this.authorizeTarget(
      principal,
      existing.targetType,
      existing.targetId,
      "read",
      "write",
    );

    let binding: AdeThreadBinding | null = null;
    const requestedBindingId = parsed.bindingId ?? existing.bindingId;
    if (requestedBindingId) {
      binding = await this.resolveActiveBinding(principal, requestedBindingId, target.allSpaces);
    } else {
      const bindings = await this.deps.threadBindingRepo.listThreadBindings(
        principal.workspaceId,
        { targetType: existing.targetType, targetId: existing.targetId },
      );
      binding =
        bindings.find(
          (b) =>
            b.releasedAt === null &&
            b.status !== "canceled" &&
            b.status !== "failed" &&
            b.status !== "expired" &&
            (!b.spaceId ||
              hasScopeAccess(
                principal.scope,
                "read",
                { entityType: b.target.entityType, spaceId: b.spaceId },
                target.allSpaces,
              )),
        ) ?? null;
    }

    let comment = existing;
    if (parsed.bodyMarkdown && parsed.bodyMarkdown !== existing.bodyMarkdown) {
      comment = await this.deps.tx.runInTx(() =>
        this.deps.entityCommentRepo.updateComment(principal.workspaceId, existing.id, {
          bodyMarkdown: parsed.bodyMarkdown,
        }),
      );
    }

    const wakeEvent = await this.emitMentionWake(
      principal,
      comment,
      target.title,
      binding,
      parsed.promptOverride,
    );
    if (wakeEvent) {
      await this.deps.tx.runInTx(() =>
        this.deps.entityCommentRepo.markCommentsSentToAgent(
          principal.workspaceId,
          [comment.id],
          wakeEvent.id,
          new Date().toISOString(),
        ),
      );
      comment =
        (await this.deps.entityCommentRepo.getCommentById(principal.workspaceId, comment.id)) ??
        comment;
    }

    this.publishCommentEvent(principal, "updated", comment, ctx);
    return { comment, binding, wakeEvent };
  }
}
