import {
  containsCjk,
  createId,
  formatHighlightsReviewMarkdown,
  ID_PREFIXES,
  InkadeError,
  resolveAllowedSpaceIds,
  type AdeThreadBinding,
  type BatchSendHighlightsResult,
  type CreateDocumentHighlightInput,
  type DocumentHighlight,
  type DocumentId,
  type HighlightComment,
  type HighlightCommentAuthorType,
  type HighlightCommentThread,
  type HighlightId,
  type HighlightStatus,
  type HighlightWakeDeliveryTarget,
  type ParsedBatchSendHighlightsInput,
  type ParsedCreateHighlightCommentInput,
  type ParsedListWorkspaceHighlightsQuery,
  type ParsedSendHighlightToAgentInput,
  type SendHighlightToAgentResult,
  type Space,
  type ThreadBindingId,
  type UpdateDocumentHighlightInput,
  type WakeSenderKind,
  type WorkspaceHighlightsPageResponse,
} from "@inkade/core";
import type { DocumentRepo, RevisionLinkRepo, SpaceRepo, ThreadBindingRepo } from "@inkade/db";
import { createExecutionContext, type ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AiRewriteService } from "./ai-rewrite-service.ts";
import type { DocumentService } from "./document-service.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  loadAuthorizedDocument,
  rethrowAsResourceNotFound,
  type AuthorizedDocument,
  type LoadAuthorizedDocumentDeps,
} from "./scope-guard.ts";
import type { WakeService } from "./wake-service.ts";
import { publishDocumentEntityChanged } from "../realtime/entity-events.ts";

export class HighlightService {
  constructor(
    private readonly revisionLinkRepo: RevisionLinkRepo,
    private readonly documentRepo: DocumentRepo,
    private readonly spaceRepo: SpaceRepo,
    private readonly sseHub: SseHub,
    private readonly wakeService?: WakeService,
    private readonly threadBindingRepo?: ThreadBindingRepo,
    private readonly extraDeps?: {
      readonly documentService?: DocumentService | undefined;
      readonly aiRewriteService?: AiRewriteService | undefined;
    },
  ) {}

  private get authDeps(): LoadAuthorizedDocumentDeps {
    return { documentRepo: this.documentRepo, spaceRepo: this.spaceRepo };
  }

  private static highlightNotFound(highlightId: HighlightId): InkadeError {
    return new InkadeError("NOT_FOUND", `Highlight "${highlightId}" not found`);
  }

  private async loadAuthorizedHighlightDoc(
    principal: Principal,
    highlightId: HighlightId,
    action: "read" | "append" | "write" | "soft_delete",
  ): Promise<{
    readonly highlight: DocumentHighlight;
    readonly doc: AuthorizedDocument;
    readonly allSpaces: readonly Space[];
  }> {
    const existing = await this.revisionLinkRepo.getDocumentHighlightById(
      principal.workspaceId,
      highlightId,
    );
    if (!existing) {
      throw HighlightService.highlightNotFound(highlightId);
    }

    // The parent document load sits behind the child-resource contract: a hidden/unreadable parent
    // must look exactly like an absent highlight and must never echo the hidden `doc_*` id.
    try {
      const { doc, allSpaces } = await loadAuthorizedDocument(
        this.authDeps,
        principal,
        existing.documentId,
        action,
        { allowTrashed: action === "soft_delete" },
      );
      return { highlight: existing, doc, allSpaces };
    } catch (err) {
      rethrowAsResourceNotFound(err, `Highlight "${highlightId}" not found`);
    }
  }

  async listHighlights(
    principal: Principal,
    documentId: DocumentId,
    options?: { readonly status?: HighlightStatus | "all" | undefined },
  ): Promise<readonly DocumentHighlight[]> {
    await loadAuthorizedActiveDocument(this.authDeps, principal, documentId, "read");
    const highlights = await this.revisionLinkRepo.listDocumentHighlights(
      principal.workspaceId,
      documentId,
    );
    const status = options?.status ?? "all";
    return status === "all" ? highlights : highlights.filter((hl) => hl.status === status);
  }

  async listWorkspaceHighlights(
    principal: Principal,
    query: ParsedListWorkspaceHighlightsQuery = {},
  ): Promise<WorkspaceHighlightsPageResponse> {
    const allSpaces = await getAllWorkspaceSpaces(this.spaceRepo, principal.workspaceId);

    if (query.spaceId) {
      assertScope(
        principal.scope,
        "read",
        { spaceId: query.spaceId, resourceType: "space" },
        allSpaces,
      );
    }

    const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
    const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
    if (
      (spaceIds && spaceIds.length === 0) ||
      (principal.scope.allowedKinds && principal.scope.allowedKinds.length === 0)
    ) {
      return { highlights: [], total: 0, hasMore: false };
    }

    return this.revisionLinkRepo.listWorkspaceHighlights(principal.workspaceId, {
      ...(query.spaceId ? { spaceId: query.spaceId } : {}),
      ...(spaceIds ? { spaceIds } : {}),
      ...(query.kind ? { kind: query.kind } : {}),
      ...(principal.scope.allowedKinds ? { allowedKinds: principal.scope.allowedKinds } : {}),
      ...(query.tag ? { tag: query.tag } : {}),
      ...(principal.scope.tagAllowlist ? { tagAllowlist: principal.scope.tagAllowlist } : {}),
      ...(query.color ? { color: query.color } : {}),
      ...(query.status ? { status: query.status } : {}),
      ...(query.query ? { query: query.query } : {}),
      limit: query.limit ?? 50,
      offset: query.offset ?? 0,
    });
  }

  async createHighlight(
    principal: Principal,
    documentId: DocumentId,
    input: CreateDocumentHighlightInput,
  ): Promise<DocumentHighlight> {
    const { doc } = await loadAuthorizedActiveDocument(
      this.authDeps,
      principal,
      documentId,
      "append",
    );

    const normalizedInput: CreateDocumentHighlightInput =
      input.anchorKind === "document" ? { ...input, quote: "" } : input;

    const highlight = await this.revisionLinkRepo.createDocumentHighlight(
      principal.workspaceId,
      documentId,
      normalizedInput,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "highlight",
      action: "created",
      entityId: highlight.id,
      relatedDocumentId: doc.id,
      highlightId: highlight.id,
    });

    return highlight;
  }

  async updateHighlight(
    principal: Principal,
    highlightId: HighlightId,
    input: UpdateDocumentHighlightInput,
  ): Promise<DocumentHighlight> {
    const existing = await this.revisionLinkRepo.getDocumentHighlightById(
      principal.workspaceId,
      highlightId,
    );
    if (!existing) {
      throw HighlightService.highlightNotFound(highlightId);
    }

    let doc: AuthorizedDocument<"write">;
    try {
      doc = (
        await loadAuthorizedActiveDocument(
          this.authDeps,
          principal,
          existing.documentId,
          "write",
        )
      ).doc;
    } catch (err) {
      rethrowAsResourceNotFound(err, `Highlight "${highlightId}" not found`);
    }

    const updated = await this.revisionLinkRepo.updateDocumentHighlight(
      principal.workspaceId,
      highlightId,
      input,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "highlight",
      action: "updated",
      entityId: updated.id,
      relatedDocumentId: doc.id,
      highlightId: updated.id,
    });

    return updated;
  }

  async deleteHighlight(principal: Principal, highlightId: HighlightId): Promise<void> {
    const existing = await this.revisionLinkRepo.getDocumentHighlightById(
      principal.workspaceId,
      highlightId,
    );
    if (!existing) {
      throw HighlightService.highlightNotFound(highlightId);
    }

    let doc: AuthorizedDocument<"soft_delete">;
    try {
      doc = (
        await loadAuthorizedDocument(
          this.authDeps,
          principal,
          existing.documentId,
          "soft_delete",
          { allowTrashed: true },
        )
      ).doc;
    } catch (err) {
      rethrowAsResourceNotFound(err, `Highlight "${highlightId}" not found`);
    }

    await this.revisionLinkRepo.deleteDocumentHighlight(principal.workspaceId, highlightId);

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "highlight",
      action: "deleted",
      entityId: highlightId,
      relatedDocumentId: doc.id,
      highlightId,
    });
  }

  async listCommentThreads(
    principal: Principal,
    documentId: DocumentId,
    status: HighlightStatus | "all" = "all",
  ): Promise<readonly HighlightCommentThread[]> {
    const filteredHighlights = await this.listHighlights(principal, documentId, { status });
    if (filteredHighlights.length === 0) {
      return [];
    }

    const allComments = await this.revisionLinkRepo.listDocumentHighlightComments(
      principal.workspaceId,
      documentId,
    );
    const commentsByHighlight = new Map<HighlightId, HighlightComment[]>();
    for (const comment of allComments) {
      const list = commentsByHighlight.get(comment.highlightId);
      if (list) {
        list.push(comment);
      } else {
        commentsByHighlight.set(comment.highlightId, [comment]);
      }
    }

    return filteredHighlights.map((highlight) => ({
      highlight,
      comments: commentsByHighlight.get(highlight.id) ?? [],
    }));
  }

  async listComments(
    principal: Principal,
    highlightId: HighlightId,
  ): Promise<HighlightCommentThread> {
    const { highlight } = await this.loadAuthorizedHighlightDoc(principal, highlightId, "read");
    const comments = await this.revisionLinkRepo.listHighlightComments(
      principal.workspaceId,
      highlightId,
    );
    return { highlight, comments };
  }

  async addComment(
    principal: Principal,
    highlightId: HighlightId,
    input: ParsedCreateHighlightCommentInput,
  ): Promise<{ readonly highlight: DocumentHighlight; readonly comment: HighlightComment }> {
    const { doc } = await this.loadAuthorizedHighlightDoc(principal, highlightId, "append");

    let authorType: HighlightCommentAuthorType;
    let authorId: string | null;
    let authorName: string;

    if (input.authorType === "collaborator") {
      authorType = "collaborator";
      authorId = principal.actorId;
      authorName = input.authorName?.trim() || "Collaborator";
    } else if (principal.kind === "token") {
      authorType = "agent";
      authorId = principal.tokenId;
      authorName = principal.tokenName || "Agent";
    } else if (input.authorType === "agent") {
      authorType = "agent";
      authorId = principal.userId;
      authorName = input.authorName?.trim() || "Agent";
    } else {
      authorType = "human";
      authorId = principal.userId;
      authorName = input.authorName?.trim() || "Owner";
    }

    const comment = await this.revisionLinkRepo.createHighlightComment(principal.workspaceId, {
      highlightId,
      documentId: doc.id,
      authorType,
      authorId,
      authorName,
      bodyMarkdown: input.bodyMarkdown,
    });

    let refreshed =
      (await this.revisionLinkRepo.getDocumentHighlightById(principal.workspaceId, highlightId)) ??
      (await this.loadAuthorizedHighlightDoc(principal, highlightId, "read")).highlight;

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "highlight",
      action: "commented",
      entityId: comment.id,
      relatedDocumentId: doc.id,
      highlightId: comment.highlightId,
    });

    if (input.resolve === true) {
      refreshed = await this.setHighlightResolution(principal, highlightId, true);
    }

    return { highlight: refreshed, comment };
  }

  private async setHighlightResolution(
    principal: Principal,
    highlightId: HighlightId,
    resolved: boolean,
  ): Promise<DocumentHighlight> {
    const { doc } = await this.loadAuthorizedHighlightDoc(principal, highlightId, "append");
    const updated = await this.revisionLinkRepo.updateHighlightStatus(
      principal.workspaceId,
      highlightId,
      resolved
        ? {
            status: "resolved",
            resolvedAt: new Date().toISOString(),
            resolvedByType: principal.actorType,
          }
        : {
            status: "open",
            resolvedAt: null,
            resolvedByType: null,
          },
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "highlight",
      action: "resolved",
      entityId: updated.id,
      relatedDocumentId: doc.id,
      highlightId: updated.id,
      meta: { resolved },
    });

    return updated;
  }

  resolveHighlight(principal: Principal, highlightId: HighlightId): Promise<DocumentHighlight> {
    return this.setHighlightResolution(principal, highlightId, true);
  }

  reopenHighlight(principal: Principal, highlightId: HighlightId): Promise<DocumentHighlight> {
    return this.setHighlightResolution(principal, highlightId, false);
  }

  async replyFromAgent(
    principal: Principal,
    input: {
      readonly highlightId: HighlightId;
      readonly bodyMarkdown: string;
      readonly resolve?: boolean | undefined;
    },
  ): Promise<{ readonly highlight: DocumentHighlight; readonly comment: HighlightComment }> {
    return this.addComment(principal, input.highlightId, {
      bodyMarkdown: input.bodyMarkdown,
      authorType: "agent",
      authorName: principal.kind === "token" ? principal.tokenName || "Agent" : "Agent",
      ...(input.resolve !== undefined ? { resolve: input.resolve } : {}),
    });
  }

  private async resolveHighlightSendTarget(params: {
    readonly workspaceId: Principal["workspaceId"];
    readonly documentId: DocumentId;
    readonly principal: Principal;
    readonly requestedBindingId?: ThreadBindingId | null | undefined;
    readonly requestedBridgeSessionId?: string | null | undefined;
    readonly fallbackBindingId?: ThreadBindingId | null | undefined;
    readonly senderType?: "collaborator" | "owner" | undefined;
    readonly senderName?: string | undefined;
    readonly hasCollaboratorComment?: boolean | undefined;
    readonly defaultCollaboratorName?: string | undefined;
  }): Promise<{
    readonly targetBindingId: ThreadBindingId | null;
    readonly deliveryTarget: HighlightWakeDeliveryTarget;
    readonly senderKind: WakeSenderKind;
    readonly senderName: string;
  }> {
    let targetBindingId: ThreadBindingId | null = params.requestedBindingId ?? null;
    let deliveryTarget: HighlightWakeDeliveryTarget = "unowned";

    if (targetBindingId) {
      deliveryTarget = "bound_session";
    } else if (params.requestedBridgeSessionId) {
      deliveryTarget = "bridge_session";
    } else if (this.threadBindingRepo) {
      if (params.fallbackBindingId) {
        const existingBinding = await this.threadBindingRepo.getThreadBindingById(
          params.workspaceId,
          params.fallbackBindingId,
        );
        if (
          existingBinding &&
          existingBinding.documentId === params.documentId &&
          existingBinding.status !== "archived"
        ) {
          targetBindingId = existingBinding.id;
          deliveryTarget = "bound_session";
        }
      }
      if (!targetBindingId) {
        const docBindings = await this.threadBindingRepo.listThreadBindings(params.workspaceId, {
          documentId: params.documentId,
        });
        const pickByStatus = (status: AdeThreadBinding["status"]) =>
          docBindings.find((b) => b.status === status);
        const preferred =
          pickByStatus("running") ?? pickByStatus("waiting_input") ?? pickByStatus("queued");
        if (preferred) {
          targetBindingId = preferred.id;
          deliveryTarget = "bound_session";
        }
      }
    }

    const senderKind: WakeSenderKind =
      params.senderType === "collaborator" || params.hasCollaboratorComment
        ? "collaborator"
        : params.principal.kind === "user"
          ? "owner"
          : "system";

    const senderName =
      params.senderName?.trim() ||
      (senderKind === "collaborator"
        ? params.defaultCollaboratorName || "Collaborator"
        : params.principal.kind === "user"
          ? "Owner"
          : params.principal.tokenName || "Agent");

    return { targetBindingId, deliveryTarget, senderKind, senderName };
  }

  async sendHighlightToAgent(
    principal: Principal,
    highlightId: HighlightId,
    input: ParsedSendHighlightToAgentInput = {},
  ): Promise<SendHighlightToAgentResult> {
    if (!this.wakeService) {
      throw new InkadeError("INTERNAL_ERROR", "WakeService is unavailable");
    }

    const { highlight: existing, doc } = await this.loadAuthorizedHighlightDoc(
      principal,
      highlightId,
      "append",
    );

    if (input.bodyMarkdown) {
      const commentAuthorType: HighlightCommentAuthorType =
        principal.kind === "token"
          ? "agent"
          : input.senderType === "collaborator"
            ? "collaborator"
            : "human";
      await this.addComment(principal, highlightId, {
        bodyMarkdown: input.bodyMarkdown,
        authorType: commentAuthorType,
        ...(input.senderName ? { authorName: input.senderName } : {}),
      });
    }

    const comments = await this.revisionLinkRepo.listHighlightComments(
      principal.workspaceId,
      highlightId,
    );

    const unsentComments = comments.filter((c) => c.sentToAgentAt === null);
    const commentsForPrompt = unsentComments.length > 0 ? unsentComments : comments;
    const hasCollaboratorComment = commentsForPrompt.some(
      (c) => c.authorType === "collaborator",
    );
    const defaultCollaboratorName = commentsForPrompt.find(
      (c) => c.authorType === "collaborator",
    )?.authorName;

    const { targetBindingId, deliveryTarget, senderKind, senderName } =
      await this.resolveHighlightSendTarget({
        workspaceId: principal.workspaceId,
        documentId: doc.id,
        principal,
        requestedBindingId: input.bindingId,
        requestedBridgeSessionId: input.bridgeSessionId,
        fallbackBindingId: existing.bindingId,
        senderType: input.senderType,
        senderName: input.senderName,
        hasCollaboratorComment,
        defaultCollaboratorName,
      });

    const threadLines = commentsForPrompt.map(
      (c) => `- [${c.authorType}:${c.authorName}] ${c.bodyMarkdown}`,
    );
    const defaultMessageParts = [
      existing.anchorKind === "document"
        ? `Document discussion (${existing.id})`
        : `Highlight (${existing.id}) quote: "${existing.quote}"`,
      ...(existing.noteMarkdown.trim() ? [`Highlight note: ${existing.noteMarkdown.trim()}`] : []),
      ...(threadLines.length > 0 ? ["Thread comments:", ...threadLines] : []),
    ];
    const messageText = input.promptOverride ?? defaultMessageParts.join("\n\n");
    const summarySource =
      commentsForPrompt.at(-1)?.bodyMarkdown ||
      existing.noteMarkdown ||
      existing.quote;
    const summary = `Comment: ${summarySource.replace(/\s+/g, " ").trim()}`.slice(0, 120);

    const wakeEvent = await this.wakeService.enqueueWake(principal, {
      documentId: doc.id,
      bindingId: targetBindingId,
      bridgeSessionId: targetBindingId ? null : (input.bridgeSessionId ?? null),
      highlightId: existing.id,
      reason: deliveryTarget === "unowned" ? "unowned_request" : "comment_sent",
      senderKind,
      senderName,
      summary,
      messageText,
    });

    if (unsentComments.length > 0) {
      await this.revisionLinkRepo.markHighlightCommentsSentToAgent(
        principal.workspaceId,
        unsentComments.map((c) => c.id),
        wakeEvent.id,
        wakeEvent.createdAt,
      );
    }

    if (wakeEvent.bindingId && existing.bindingId !== wakeEvent.bindingId) {
      const bound = await this.revisionLinkRepo.updateDocumentHighlight(
        principal.workspaceId,
        existing.id,
        { bindingId: wakeEvent.bindingId },
      );
      publishDocumentEntityChanged(this.sseHub, principal, doc, {
        entity: "highlight",
        action: "updated",
        entityId: bound.id,
        relatedDocumentId: doc.id,
        highlightId: bound.id,
      });
    }

    const [refreshedHighlight, updatedComments] = await Promise.all([
      this.revisionLinkRepo.getDocumentHighlightById(principal.workspaceId, highlightId),
      this.revisionLinkRepo.listHighlightComments(principal.workspaceId, highlightId),
    ]);

    return {
      highlight: refreshedHighlight ?? existing,
      comments: updatedComments,
      wakeEvent,
      deliveryTarget,
    };
  }

  async batchSendHighlights(
    principal: Principal,
    documentId: DocumentId,
    input: ParsedBatchSendHighlightsInput,
    execCtx?: ExecutionContext,
  ): Promise<BatchSendHighlightsResult> {
    const requiredAction = input.mode === "ai_rewrite" ? "write" : "append";
    const { doc } = await loadAuthorizedActiveDocument(
      this.authDeps,
      principal,
      documentId,
      requiredAction,
    );

    if (input.mode === "ai_rewrite" && doc.kind === "outline") {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "AI batch highlight revision applies to article/clip Markdown documents; outline documents mutate via node operations",
      );
    }

    const uniqueIds = [...new Set(input.highlightIds)];
    const allDocComments = await this.revisionLinkRepo.listDocumentHighlightComments(
      principal.workspaceId,
      doc.id,
    );
    const commentsByHighlight = new Map<HighlightId, HighlightComment[]>();
    for (const c of allDocComments) {
      const list = commentsByHighlight.get(c.highlightId);
      if (list) list.push(c);
      else commentsByHighlight.set(c.highlightId, [c]);
    }

    const matchedItems: Array<{
      readonly highlight: DocumentHighlight;
      readonly comments: readonly HighlightComment[];
    }> = [];
    for (const hlId of uniqueIds) {
      const existing = await this.revisionLinkRepo.getDocumentHighlightById(
        principal.workspaceId,
        hlId,
      );
      if (!existing || existing.documentId !== doc.id) {
        throw new InkadeError(
          "NOT_FOUND",
          `Highlight "${hlId}" not found on document "${doc.id}"`,
        );
      }
      matchedItems.push({
        highlight: existing,
        comments: commentsByHighlight.get(existing.id) ?? [],
      });
    }

    const markdownSummary = formatHighlightsReviewMarkdown({
      docTitle: doc.title,
      contentMarkdown: doc.contentMarkdown,
      items: matchedItems,
      instruction: input.instruction,
      locale: containsCjk(doc.title + doc.contentMarkdown) ? "zh-CN" : "en-US",
    });
    const matchedHighlightIds = matchedItems.map((item) => item.highlight.id);

    if (input.mode === "ai_rewrite") {
      const aiRewrite = this.extraDeps?.aiRewriteService;
      const documentService = this.extraDeps?.documentService;
      if (!aiRewrite || !documentService) {
        throw new InkadeError("INTERNAL_ERROR", "AI batch revision dependencies are unavailable");
      }

      const anchorScopedPrompt = [
        "Apply ONLY the requested revisions listed in the numbered highlight review checklist below.",
        "Preserve all unmarked paragraphs, headings, lists, links, and Markdown syntax verbatim.",
        "Return ONLY the complete revised Markdown document with no preamble or commentary.",
        ...(input.instruction?.trim() ? [`Additional instruction: ${input.instruction.trim()}`] : []),
        "",
        markdownSummary,
      ].join("\n");

      const prepared = await aiRewrite.prepareRewrite(principal, {
        documentId: doc.id,
        action: "custom",
        docTitle: doc.title,
        selectedText: doc.contentMarkdown,
        prompt: anchorScopedPrompt,
      });

      let rewrittenMarkdown = "";
      for await (const event of aiRewrite.streamPreparedRewrite(prepared)) {
        if (event.type === "done") {
          rewrittenMarkdown = event.fullText;
        } else if (event.type === "error") {
          throw new InkadeError("INTERNAL_ERROR", event.message);
        }
      }

      const trimmedRewritten = rewrittenMarkdown.trim();
      if (!trimmedRewritten) {
        throw new InkadeError("INTERNAL_ERROR", "AI revision returned empty content");
      }

      const batchId = createId(ID_PREFIXES.auditBatch);
      const updatedDocument = await documentService.updateDocument(
        principal,
        doc.id,
        {
          contentMarkdown: rewrittenMarkdown,
          expectedVersion: doc.version,
          changeSummary: `Batch highlight revision (${matchedHighlightIds.length})`,
        },
        createExecutionContext({
          transport: execCtx?.transport ?? "rest",
          batchId,
          executionMode: execCtx?.executionMode,
          bridgeContext: execCtx?.bridgeContext,
        }),
      );

      return {
        mode: "ai_rewrite",
        documentId: doc.id,
        matchedHighlightIds,
        markdownSummary,
        batchId,
        updatedDocument,
      };
    }

    if (!this.wakeService) {
      throw new InkadeError("INTERNAL_ERROR", "WakeService is unavailable");
    }

    const fallbackBindingId =
      matchedItems.find((item) => item.highlight.bindingId)?.highlight.bindingId ?? null;
    const { targetBindingId, deliveryTarget, senderKind, senderName } =
      await this.resolveHighlightSendTarget({
        workspaceId: principal.workspaceId,
        documentId: doc.id,
        principal,
        requestedBindingId: input.bindingId,
        requestedBridgeSessionId: input.bridgeSessionId,
        fallbackBindingId,
        senderType: input.senderType,
        senderName: input.senderName,
      });

    const wakeEvent = await this.wakeService.enqueueWake(principal, {
      documentId: doc.id,
      bindingId: targetBindingId,
      bridgeSessionId: targetBindingId ? null : (input.bridgeSessionId ?? null),
      highlightId: matchedHighlightIds[0] ?? null,
      reason: deliveryTarget === "unowned" ? "unowned_request" : "comment_sent",
      senderKind,
      senderName,
      summary: `Batch review (${matchedHighlightIds.length} highlights): ${doc.title}`.slice(0, 120),
      messageText: markdownSummary,
    });

    const unsentCommentIds = matchedItems.flatMap((item) =>
      item.comments.filter((c) => c.sentToAgentAt === null).map((c) => c.id),
    );
    if (unsentCommentIds.length > 0) {
      await this.revisionLinkRepo.markHighlightCommentsSentToAgent(
        principal.workspaceId,
        unsentCommentIds,
        wakeEvent.id,
        wakeEvent.createdAt,
      );
    }

    return {
      mode: "agent_dispatch",
      documentId: doc.id,
      matchedHighlightIds,
      markdownSummary,
      wakeEvent,
      deliveryTarget,
    };
  }
}
