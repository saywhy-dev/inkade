import {
  createId,
  DEFAULT_HOST_KIND,
  evaluateScopeAccess,
  ID_PREFIXES,
  InkadeError,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentPendingApproval,
  type AgentSteeringNote,
  type ApproveThreadBindingInput,
  type ClaimThreadBindingInput,
  type CreateThreadBindingInput,
  type DocumentId,
  type DocumentRecord,
  type HumanDecisionUrgency,
  type OutlineNodeId,
  type SteerThreadBindingInput,
  type ThreadBindingId,
  type UpdateThreadBindingInput,
} from "@inkade/core";
import type {
  DocumentRepo,
  ListThreadBindingsOptions,
  SpaceRepo,
  ThreadBindingRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import { SlidingWindowRateLimiter } from "../lib/rate-limiter.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  getAllWorkspaceSpaces,
  loadAuthorizedActiveDocument,
  loadAuthorizedDocument,
  resolvePrincipalActorKey,
  rethrowAsResourceNotFound,
} from "./scope-guard.ts";
import type { WakeService } from "./wake-service.ts";
import { publishDocumentEntityChanged } from "../realtime/entity-events.ts";

const DEFAULT_STEER_RATE_LIMIT_MAX_PER_MIN = 20;
const DEFAULT_STEER_RATE_LIMIT_WINDOW_MS = 60_000;

export interface ThreadBindingServiceRepos {
  readonly tx: TransactionRunner;
  readonly threadBindingRepo: ThreadBindingRepo;
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
}

export class ThreadBindingService {
  private readonly steerRateLimiter = new SlidingWindowRateLimiter({
    maxRequests: DEFAULT_STEER_RATE_LIMIT_MAX_PER_MIN,
    windowMs: DEFAULT_STEER_RATE_LIMIT_WINDOW_MS,
    message: "Thread steering rate limit exceeded. Please wait before sending again.",
  });

  /**
   * Runs a binding-scoped authorization step behind the child-resource contract: an unreadable or
   * hidden parent document must be indistinguishable from an absent thread binding, and the error
   * must never echo the hidden `doc_*` id.
   */
  private async withBindingNotFound<T>(
    bindingId: ThreadBindingId,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (err) {
      rethrowAsResourceNotFound(err, `Thread binding "${bindingId}" not found`);
    }
  }

  constructor(
    private readonly repos: ThreadBindingServiceRepos,
    private readonly sseHub: SseHub,
    private readonly auditService?: AuditService,
    private readonly wakeService?: WakeService,
  ) {}

  setSteerRateLimitForTest(options: {
    readonly maxRequests?: number | undefined;
    readonly windowMs?: number | undefined;
    readonly now?: (() => number) | undefined;
  }): void {
    this.steerRateLimiter.configure(options);
  }

  private get docScopeDeps() {
    return {
      documentRepo: this.repos.documentRepo,
      spaceRepo: this.repos.spaceRepo,
    };
  }

  private runInTx<T>(fn: () => Promise<T>): Promise<T> {
    return this.repos.tx.runInTx(fn);
  }

  async listBindings(
    principal: Principal,
    options?: ListThreadBindingsOptions,
  ): Promise<readonly AdeThreadBinding[]> {
    let allSpaces: Awaited<ReturnType<typeof getAllWorkspaceSpaces>>;

    if (options?.documentId) {
      const loaded = await loadAuthorizedActiveDocument(
        this.docScopeDeps,
        principal,
        options.documentId,
        "read",
      );
      allSpaces = loaded.allSpaces;
    } else {
      allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    }

    const bindings = await this.repos.threadBindingRepo.listThreadBindings(principal.workspaceId, options);
    if (bindings.length === 0) return [];

    // Fetch only the unique bound documents in bounded chunks instead of scanning the entire workspace.
    const uniqueDocIds = [...new Set(bindings.map((b) => b.documentId))];
    const docCache = new Map<DocumentId, DocumentRecord>();
    for (let i = 0; i < uniqueDocIds.length; i += 50) {
      const chunk = uniqueDocIds.slice(i, i + 50);
      const loaded = await Promise.all(
        chunk.map((docId) => this.repos.documentRepo.getDocumentById(principal.workspaceId, docId)),
      );
      for (const doc of loaded) {
        if (doc) {
          docCache.set(doc.id, doc);
        }
      }
    }

    const visibleBindings: AdeThreadBinding[] = [];
    for (const binding of bindings) {
      const doc = docCache.get(binding.documentId);
      if (!doc || doc.trashedAt !== null) continue;
      const allowed = evaluateScopeAccess(
        principal.scope,
        "read",
        { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
        allSpaces,
      ).allowed;
      if (!allowed) continue;
      visibleBindings.push({
        ...binding,
        documentTitle: doc.title,
      });
    }
    return visibleBindings;
  }

  async getBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    options?: { readonly consumeSteering?: boolean | undefined },
  ): Promise<AdeThreadBinding> {
    const binding = await this.repos.threadBindingRepo.getThreadBindingById(principal.workspaceId, bindingId);
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
    }

    const consumeSteering = options?.consumeSteering === true;
    const { doc } = await this.withBindingNotFound(bindingId, () =>
      loadAuthorizedActiveDocument(
        this.docScopeDeps,
        principal,
        binding.documentId,
        consumeSteering ? "append" : "read",
      ),
    );

    if (consumeSteering && binding.steeringQueue && binding.steeringQueue.some((n) => !n.deliveredAt)) {
      const now = new Date().toISOString();
      const nextQueue = binding.steeringQueue.map((note) =>
        note.deliveredAt === null ? { ...note, deliveredAt: now } : note,
      );
      const updated = await this.repos.threadBindingRepo.updateThreadBinding(principal.workspaceId, bindingId, {
        steeringQueue: nextQueue,
        lastSyncedAt: now,
      });
      publishDocumentEntityChanged(this.sseHub, principal, doc, {
        entity: "thread_binding",
        action: "updated",
        entityId: updated.id,
        relatedDocumentId: doc.id,
      });
      return updated;
    }

    return binding;
  }

  async upsertBinding(
    principal: Principal,
    input: CreateThreadBindingInput,
  ): Promise<AdeThreadBinding> {
    const [{ doc, allSpaces }, existing] = await Promise.all([
      loadAuthorizedActiveDocument(
        this.docScopeDeps,
        principal,
        input.documentId,
        "append",
      ),
      this.repos.threadBindingRepo.getThreadBindingByExternal(
        principal.workspaceId,
        input.adeKind ?? DEFAULT_HOST_KIND,
        input.externalThreadId,
      ),
    ]);

    if (existing && existing.documentId !== input.documentId) {
      // A binding may only be re-parented by a caller who can write the document it is currently
      // bound to. Swallowing the hidden-document NOT_FOUND would let a scoped token steal another
      // space's binding (title/summary/pending approval) and hijack its wake routing.
      await loadAuthorizedDocument(
        this.docScopeDeps,
        principal,
        existing.documentId,
        "append",
        { allowTrashed: true, allSpaces },
      );
    }

    const binding = await this.repos.threadBindingRepo.upsertThreadBinding(principal.workspaceId, input);
    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "thread_binding",
      action: existing ? "updated" : "created",
      entityId: binding.id,
      relatedDocumentId: doc.id,
    });
    return binding;
  }

  async updateBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: UpdateThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const binding = await this.repos.threadBindingRepo.getThreadBindingById(principal.workspaceId, bindingId);
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
    }

    const { doc } = await this.withBindingNotFound(bindingId, () =>
      loadAuthorizedActiveDocument(
        this.docScopeDeps,
        principal,
        binding.documentId,
        "append",
      ),
    );

    const normalizedInput: UpdateThreadBindingInput =
      input.status === undefined && input.pendingApproval && !input.pendingApproval.decision
        ? { ...input, status: "waiting_input" }
        : input;

    const updated = await this.repos.threadBindingRepo.updateThreadBinding(
      principal.workspaceId,
      bindingId,
      normalizedInput,
    );
    await this.auditService?.captureOrRecord(
      principal,
      {
        spaceId: doc.spaceId,
        documentId: doc.id,
        reversible: false,
        irreversibleReason: "Thread binding metadata update",
        fallbackAction: "thread.binding.update",
        fallbackResource: `thread-binding:${bindingId}`,
      },
      ctx,
    );
    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "thread_binding",
      action: "updated",
      entityId: updated.id,
      relatedDocumentId: doc.id,
    });
    return updated;
  }

  async approveBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: ApproveThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    const binding = await this.repos.threadBindingRepo.getThreadBindingById(principal.workspaceId, bindingId);
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
    }

    const { doc } = await this.withBindingNotFound(bindingId, () =>
      loadAuthorizedActiveDocument(
        this.docScopeDeps,
        principal,
        binding.documentId,
        "write",
      ),
    );

    const now = new Date().toISOString();
    const pending = binding.pendingApproval;
    if (pending) {
      // A delayed decision must answer the prompt the caller saw, not one that replaced it.
      if (!input.approvalId || input.approvalId !== pending.id) {
        throw new InkadeError(
          "CONFLICT",
          `Approval "${pending.id}" is no longer pending; reload the thread binding and answer the current prompt`,
        );
      }
      if (pending.decision != null) {
        throw new InkadeError("CONFLICT", `Approval "${pending.id}" was already answered`);
      }
      if (pending.expiresAt && Date.parse(pending.expiresAt) <= Date.parse(now)) {
        throw new InkadeError(
          "CONFLICT",
          `Approval "${pending.id}" expired at ${pending.expiresAt}`,
        );
      }
    }
    const nextPendingApproval: AgentPendingApproval = {
      ...(pending ?? { id: createId(ID_PREFIXES.approval), action: binding.title, risk: "medium" as const }),
      decision: input.decision,
      decisionNote: input.note ?? null,
      decidedAt: now,
    };
    const nextStatus: AdeThreadStatus = input.decision === "denied" ? "failed" : "running";
    const isBlockingQuestion = pending?.requestKind === "blocking_question";
    const wakeReason = isBlockingQuestion ? "blocking_reply" : "approval_decision";
    const wakeMessage = input.note?.trim()
      ? isBlockingQuestion
        ? input.note.trim()
        : `${input.decision}: ${input.note.trim()}`
      : `Decision: ${input.decision}${input.alwaysAllow ? " (alwaysAllow)" : ""}`;

    await this.wakeService?.assertRateLimitAvailable(principal.workspaceId, {
      bindingId,
      documentId: doc.id,
    });

    const updated = await this.repos.threadBindingRepo.updateThreadBinding(principal.workspaceId, bindingId, {
      status: nextStatus,
      unreadResult: false,
      pendingApproval: nextPendingApproval,
      lastSyncedAt: now,
    });

    await this.auditService?.recordCapturedEvent(
      principal,
      {
        action: "thread.binding.approve",
        resource: `thread-binding:${bindingId}`,
        spaceId: doc.spaceId,
        documentId: doc.id,
        reversible: false,
        irreversibleReason: "Approval decision dispatched to agent binding",
        summary: `Approval ${input.decision} on "${binding.title}"${input.alwaysAllow ? " (alwaysAllow)" : ""}`,
      },
      ctx,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "thread_binding",
      action: "approved",
      entityId: updated.id,
      relatedDocumentId: doc.id,
      meta: {
                decision: input.decision,
                alwaysAllow: input.alwaysAllow ?? false,
              },
    });

    await this.wakeService?.enqueueWake(principal, {
      documentId: doc.id,
      bindingId: updated.id,
      reason: wakeReason,
      senderKind: principal.kind === "user" ? "owner" : "system",
      senderName: principal.kind === "user" ? "Owner" : principal.tokenName,
      nodeId: updated.nodeId,
      summary: `${isBlockingQuestion ? "Reply" : "Approval"} (${input.decision}): ${binding.title}`.slice(0, 120),
      messageText: wakeMessage,
    });

    return updated;
  }

  async steerBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: SteerThreadBindingInput,
    ctx?: ExecutionContext,
  ): Promise<AdeThreadBinding> {
    if (principal.scope.permission === "read") {
      throw new InkadeError("FORBIDDEN", 'token permission "read" cannot steer thread bindings');
    }

    const binding = await this.repos.threadBindingRepo.getThreadBindingById(principal.workspaceId, bindingId);
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
    }

    const requiredAction =
      principal.kind === "user" || principal.scope.allowGovernanceMutation === true
        ? "append"
        : "write";
    const { doc } = await this.withBindingNotFound(bindingId, () =>
      loadAuthorizedActiveDocument(
        this.docScopeDeps,
        principal,
        binding.documentId,
        requiredAction,
      ),
    );

    const actorRateKey = `${principal.workspaceId}::${resolvePrincipalActorKey(principal)}`;
    this.steerRateLimiter.consume(actorRateKey);

    await this.wakeService?.assertRateLimitAvailable(principal.workspaceId, {
      bindingId,
      documentId: doc.id,
    });

    const now = new Date().toISOString();
    const note: AgentSteeringNote = {
      id: createId(ID_PREFIXES.steeringNote),
      text: input.text,
      mode: input.mode,
      createdAt: now,
      deliveredAt: null,
    };
    const nextQueue = [...(binding.steeringQueue ?? []), note];

    const updated = await this.repos.threadBindingRepo.updateThreadBinding(principal.workspaceId, bindingId, {
      steeringQueue: nextQueue,
      lastSyncedAt: now,
    });

    await this.auditService?.recordCapturedEvent(
      principal,
      {
        action: "thread.binding.steer",
        resource: `thread-binding:${bindingId}`,
        spaceId: doc.spaceId,
        documentId: doc.id,
        reversible: false,
        irreversibleReason: "Steering note queued for external thread",
        summary: `Queued ${input.mode} steering note on "${binding.title}"`,
      },
      ctx,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "thread_binding",
      action: "steered",
      entityId: updated.id,
      relatedDocumentId: doc.id,
    });

    await this.wakeService?.enqueueWake(principal, {
      documentId: doc.id,
      bindingId: updated.id,
      reason: "steering",
      senderKind: principal.kind === "user" ? "owner" : "system",
      senderName: principal.kind === "user" ? "Owner" : principal.tokenName,
      nodeId: updated.nodeId,
      summary: input.text.trim().slice(0, 120),
      messageText: input.text,
    });

    return updated;
  }

  async claimBinding(
    principal: Principal,
    bindingId: ThreadBindingId,
    input: ClaimThreadBindingInput,
  ): Promise<AdeThreadBinding> {
    const { doc, claimed, transferredWakes } = await this.runInTx(async () => {
      const binding = await this.repos.threadBindingRepo.getThreadBindingById(
        principal.workspaceId,
        bindingId,
      );
      if (!binding) {
        throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
      }

      const { doc } = await this.withBindingNotFound(bindingId, () =>
        loadAuthorizedActiveDocument(
          this.docScopeDeps,
          principal,
          binding.documentId,
          "append",
        ),
      );

      const claimed = await this.repos.threadBindingRepo.claimThreadBinding(
        principal.workspaceId,
        bindingId,
        input,
      );
      const transferredWakes = this.wakeService
        ? await this.wakeService.claimUnownedForBinding(principal, claimed, {
            deferPublish: true,
          })
        : [];
      return { doc, claimed, transferredWakes };
    });

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "thread_binding",
      action: "claimed",
      entityId: claimed.id,
      relatedDocumentId: doc.id,
    });
    if (transferredWakes.length > 0 && this.wakeService) {
      this.wakeService.publishTransferredWakes(doc, principal, transferredWakes);
    }
    return claimed;
  }

  /**
   * Routes a true blocking ambiguity from an agent directly into Inbox Exceptions without
   * letting routine writes spam approval queues (rate-limited per active document/binding).
   */
  async requestHumanDecision(
    principal: Principal,
    input: {
      readonly documentId?: DocumentId | undefined;
      readonly bindingId?: ThreadBindingId | undefined;
      readonly nodeId?: OutlineNodeId | undefined;
      readonly question: string;
      readonly context?: string | undefined;
      readonly options?: readonly string[] | undefined;
      readonly urgency?: HumanDecisionUrgency | undefined;
    },
    ctx?: ExecutionContext,
  ): Promise<{ readonly binding: AdeThreadBinding; readonly questionId: string }> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );

    let existingBinding: AdeThreadBinding | null = null;
    if (input.bindingId) {
      existingBinding = await this.repos.threadBindingRepo.getThreadBindingById(
        principal.workspaceId,
        input.bindingId,
      );
      if (!existingBinding) {
        throw new InkadeError("NOT_FOUND", `Thread binding "${input.bindingId}" not found`);
      }
      // Enforce scope on the existing binding's owning document BEFORE any mutation or readback.
      const bindingDocumentId = existingBinding.documentId;
      await this.withBindingNotFound(input.bindingId, () =>
        loadAuthorizedActiveDocument(
          this.docScopeDeps,
          principal,
          bindingDocumentId,
          "append",
          { allSpaces },
        ),
      );
      if (input.documentId && bindingDocumentId !== input.documentId) {
        throw new InkadeError(
          "FORBIDDEN",
          `Thread binding "${input.bindingId}" does not belong to document "${input.documentId}"`,
        );
      }
    }

    const targetDocId = input.documentId ?? existingBinding?.documentId;
    if (!targetDocId) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "Either documentId or bindingId is required when requesting a human decision",
      );
    }

    const { doc } = await loadAuthorizedActiveDocument(
      this.docScopeDeps,
      principal,
      targetDocId,
      "append",
      { allSpaces },
    );

    // Anti-flood guard: cap excessive unresolved blocking questions per workspace
    const currentBindings = await this.repos.threadBindingRepo.listThreadBindings(
      principal.workspaceId,
    );
    const unresolvedCount = currentBindings.filter(
      (b) => b.status === "waiting_input" && b.pendingApproval && !b.pendingApproval.decision,
    ).length;
    if (!existingBinding) {
      const reusable = currentBindings.find(
        (b) =>
          b.documentId === doc.id &&
          b.status === "waiting_input" &&
          b.pendingApproval?.requestKind === "blocking_question" &&
          !b.pendingApproval.decision,
      );
      if (reusable) {
        existingBinding = reusable;
      } else if (unresolvedCount >= 20) {
        throw new InkadeError(
          "CONFLICT",
          "Too many unresolved human decision requests in Inbox Exceptions; resolve existing questions before opening new ones.",
        );
      }
    }

    const now = new Date().toISOString();
    const urgency: HumanDecisionUrgency = input.urgency ?? "normal";
    const questionId = createId(ID_PREFIXES.approval);
    const pendingApproval: AgentPendingApproval = {
      id: questionId,
      action: input.question,
      risk: urgency === "high" ? "high" : "medium",
      requestKind: "blocking_question",
      question: input.question,
      ...(input.context ? { context: input.context } : {}),
      ...(input.options && input.options.length > 0 ? { options: [...input.options] } : {}),
      urgency,
    };

    let binding: AdeThreadBinding;
    if (existingBinding) {
      binding = await this.repos.threadBindingRepo.updateThreadBinding(
        principal.workspaceId,
        existingBinding.id,
        {
          status: "waiting_input",
          unreadResult: true,
          lastSummary: input.question,
          pendingApproval,
          lastSyncedAt: now,
        },
      );
    } else {
      const threadSuffix = createId(ID_PREFIXES.agentStep);
      binding = await this.repos.threadBindingRepo.upsertThreadBinding(principal.workspaceId, {
        documentId: doc.id,
        nodeId: input.nodeId ?? null,
        adeKind: DEFAULT_HOST_KIND,
        externalThreadId: `decision_${threadSuffix}`,
        title: input.question.slice(0, 120),
        status: "waiting_input",
        lastSummary: input.question,
        unreadResult: true,
        pendingApproval,
      });
    }

    await this.auditService?.captureOrRecord(
      principal,
      {
        spaceId: doc.spaceId,
        documentId: doc.id,
        reversible: false,
        irreversibleReason: "Human decision request queued in Exceptions bucket",
        summary: `Requested human decision on "${doc.title}": ${input.question}`,
        fallbackAction: "request_human_decision",
        fallbackResource: `thread-binding:${binding.id}`,
      },
      ctx,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "thread_binding",
      action: "updated",
      entityId: binding.id,
      relatedDocumentId: doc.id,
    });

    return { binding, questionId };
  }

  async deleteBinding(principal: Principal, bindingId: ThreadBindingId): Promise<void> {
    const binding = await this.repos.threadBindingRepo.getThreadBindingById(principal.workspaceId, bindingId);
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${bindingId}" not found`);
    }

    const { doc } = await this.withBindingNotFound(bindingId, () =>
      loadAuthorizedDocument(
        this.docScopeDeps,
        principal,
        binding.documentId,
        "soft_delete",
        { allowTrashed: true },
      ),
    );

    await this.repos.threadBindingRepo.deleteThreadBinding(principal.workspaceId, bindingId);
    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "thread_binding",
      action: "deleted",
      entityId: bindingId,
      relatedDocumentId: doc.id,
    });
  }
}
