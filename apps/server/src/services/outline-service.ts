import {
  buildCompactDiffPreview,
  computeNextRecurrenceDate,
  evaluateScopeAccess,
  formatUtcWeekdayName,
  InkadeError,
  isValidDailyDate,
  parseMarkdownListToOutlineOps,
  renderTemplateVariables,
  resolveAllowedSpaceIds,
  todayLocalDateString,
  type BatchOutlineNodesInput,
  type BatchOutlineNodesRequestInput,
  type BatchOutlineNodesResult,
  type CreateMirrorNodeInput,
  type CreateOutlineNodeInput,
  type DocumentId,
  type DocumentRecord,
  type MoveOutlineNodeInput,
  type OutlineNode,
  type OutlineNodeId,
  type RevisionId,
  type ScopeAction,
  type Space,
  type SpaceId,
  type UpdateOutlineNodeInput,
  type UpdateOutlineNodeResult,
  type WorkspaceId,
} from "@inkade/core";
import {
  DEFAULT_SPACE_IDS,
  type DocumentRepo,
  type OutlineRepo,
  type OutlineRevisionRestoreResult,
  type RevisionLinkRepo,
  type SearchFtsRepo,
  type SpaceRepo,
  type TransactionRunner,
  type WorkspaceOutlineNodeMatch,
  type WorkspaceRepo,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import type { AuditService } from "./audit-service.ts";
import {
  batchMutateOutlineInTx,
  batchMutateOutlineWithTransitionsInTx,
  restoreOutlineRevisionInTx,
  rolloverUncheckedNodesInTx,
  syncMirrorClusterForNode,
} from "./outline-tx-workflows.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  resolveOutlineNodeDocumentId,
} from "./scope-guard.ts";
import type { WakeService } from "./wake-service.ts";
import { publishDocumentEntityChanged, type EntityChange } from "../realtime/entity-events.ts";

interface PendingOutlineEvent {
  readonly doc: DocumentRecord;
  readonly payload: EntityChange;
}

export interface OutlineServiceRepos {
  readonly tx: TransactionRunner;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly spaceRepo: SpaceRepo;
  readonly searchFtsRepo: SearchFtsRepo;
}

export interface DailyOutlineResult {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly created: boolean;
}

export class OutlineService {
  constructor(
    private readonly repos: OutlineServiceRepos,
    private readonly sseHub: SseHub,
    private readonly onDocumentChanged?: (workspaceId: WorkspaceId, documentId: DocumentId) => void,
    private readonly auditService?: AuditService,
    private readonly wakeService?: WakeService,
  ) {}

  private async captureOutlineRevisionAudit(
    principal: Principal,
    doc: DocumentRecord,
    preVersion: number,
    summary: string,
    fallbackAction: string,
    ctx?: ExecutionContext,
  ): Promise<void> {
    if (!this.auditService) return;
    const [beforeRev, afterRev] = await Promise.all([
      this.repos.revisionLinkRepo.getRevision(doc.id, preVersion),
      this.repos.revisionLinkRepo.getLatestRevision(doc.id),
    ]);
    await this.auditService.captureOrRecord(
      principal,
      {
        spaceId: doc.spaceId,
        documentId: doc.id,
        beforeRevisionId: beforeRev?.id ?? null,
        afterRevisionId: afterRev?.id ?? null,
        diffPreview: buildCompactDiffPreview(
          beforeRev?.contentMarkdown ?? "",
          afterRev?.contentMarkdown ?? "",
        ),
        reversible: Boolean(beforeRev && afterRev && beforeRev.id !== afterRev.id),
        irreversibleReason:
          beforeRev && afterRev && beforeRev.id !== afterRev.id
            ? null
            : "Missing outline before/after revision snapshot",
        summary,
        fallbackAction,
        fallbackResource: `document:${doc.id}`,
      },
      ctx,
    );
  }

  private async getActiveDocumentOrThrow(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
  ): Promise<DocumentRecord> {
    const doc = await this.repos.documentRepo.getDocumentById(workspaceId, documentId);
    if (!doc || doc.trashedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
    }
    return doc;
  }

  async getDailyOutline(
    principal: Principal,
    dailyDate: string,
  ): Promise<DailyOutlineResult> {
    if (!isValidDailyDate(dailyDate)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Invalid dailyDate "${dailyDate}" (expected YYYY-MM-DD)`,
      );
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    const dailySpace =
      allSpaces.find((s) => s.id === DEFAULT_SPACE_IDS.daily && s.archivedAt === null) ??
      allSpaces.find((s) => s.slug === "daily" && s.archivedAt === null) ??
      allSpaces.find((s) => s.defaultKind === "outline" && s.archivedAt === null);

    if (!dailySpace) {
      throw new InkadeError("NOT_FOUND", "Daily outline space not found");
    }

    const existingDocId = await this.repos.documentRepo.findActiveDailyDocumentId(
      principal.workspaceId,
      dailyDate,
    );

    if (existingDocId) {
      const existingDoc = await this.repos.documentRepo.getDocumentById(
        principal.workspaceId,
        existingDocId,
      );
      if (existingDoc) {
        assertScope(
          principal.scope,
          "read",
          { spaceId: existingDoc.spaceId, kind: existingDoc.kind, tags: existingDoc.tags },
          allSpaces,
        );
        const nodes = await this.repos.outlineRepo.listOutlineNodes(existingDoc.id);
        return { document: existingDoc, nodes, created: false };
      }
    }

    assertScope(
      principal.scope,
      "read",
      { spaceId: dailySpace.id, kind: "outline", tags: [] },
      allSpaces,
    );

    throw new InkadeError("NOT_FOUND", `Daily outline for "${dailyDate}" not found`);
  }

  async getOrCreateDailyOutline(
    principal: Principal,
    dailyDate: string,
  ): Promise<DailyOutlineResult> {
    if (!isValidDailyDate(dailyDate)) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Invalid dailyDate "${dailyDate}" (expected YYYY-MM-DD)`,
      );
    }

    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    const dailySpace =
      allSpaces.find((s) => s.id === DEFAULT_SPACE_IDS.daily && s.archivedAt === null) ??
      allSpaces.find((s) => s.slug === "daily" && s.archivedAt === null) ??
      allSpaces.find((s) => s.defaultKind === "outline" && s.archivedAt === null);

    if (!dailySpace) {
      throw new InkadeError("NOT_FOUND", "Daily outline space not found");
    }

    const existingDocId = await this.repos.documentRepo.findActiveDailyDocumentId(
      principal.workspaceId,
      dailyDate,
    );

    if (existingDocId) {
      const existingDoc = await this.repos.documentRepo.getDocumentById(
        principal.workspaceId,
        existingDocId,
      );
      if (existingDoc) {
        assertScope(
          principal.scope,
          "read",
          { spaceId: existingDoc.spaceId, kind: existingDoc.kind, tags: existingDoc.tags },
          allSpaces,
        );
        const nodes = await this.repos.outlineRepo.listOutlineNodes(existingDoc.id);
        return { document: existingDoc, nodes, created: false };
      }
    }

    assertScope(
      principal.scope,
      "append",
      { spaceId: dailySpace.id, kind: "outline", tags: [] },
      allSpaces,
    );

    const { document, created } = await this.repos.documentRepo.getOrCreateDailyOutline(
      principal.workspaceId,
      dailySpace.id,
      dailyDate,
      `Daily · ${dailyDate}`,
    );

    if (created) {
      const defaultTemplate = await this.repos.workspaceRepo.getDefaultDailyTemplate(
        principal.workspaceId,
      );
      if (defaultTemplate && defaultTemplate.contentMarkdown.trim().length > 0) {
        const parsedDate = new Date(`${dailyDate}T00:00:00Z`);
        const rendered = renderTemplateVariables(defaultTemplate.contentMarkdown, {
          date: dailyDate,
          weekday: formatUtcWeekdayName(parsedDate),
          space: dailySpace.name,
          title: document.title,
        });
        const ops = parseMarkdownListToOutlineOps(
          document.id,
          rendered,
          principal.actorType === "agent" ? "agent" : "human",
          principal.actorId,
        );
        if (ops.length > 0) {
          await batchMutateOutlineInTx(this.repos, principal.workspaceId, document, ops, {
            actorType: principal.actorType === "agent" ? "agent" : "human",
            actorId: principal.actorId,
          });
        }
      }

      publishDocumentEntityChanged(this.sseHub, principal, document, {
        entity: "document",
        action: "created",
        entityId: document.id,
      });
    }

    const nodes = await this.repos.outlineRepo.listOutlineNodes(document.id);
    return { document, nodes, created };
  }

  async listNodes(principal: Principal, documentId: DocumentId): Promise<readonly OutlineNode[]> {
    const doc = await this.getActiveDocumentOrThrow(principal.workspaceId, documentId);
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    assertScope(
      principal.scope,
      "read",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );
    return this.repos.outlineRepo.listOutlineNodes(documentId);
  }

  private async resolveCanonicalMirrorSource(
    workspaceId: WorkspaceId,
    candidateNodeId: string,
    disallowNodeIds?: ReadonlySet<string>,
  ): Promise<WorkspaceOutlineNodeMatch> {
    const visited = new Set<string>();
    let current = await this.repos.outlineRepo.findOutlineNodeByIdInWorkspace(
      workspaceId,
      candidateNodeId,
    );
    if (!current || current.node.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Outline node "${candidateNodeId}" not found`);
    }
    while (true) {
      if (disallowNodeIds?.has(current.node.id) || visited.has(current.node.id)) {
        throw new InkadeError(
          "INVALID_PARENT_CYCLE",
          `Cyclic outline mirror reference detected around "${candidateNodeId}"`,
        );
      }
      visited.add(current.node.id);
      if (!current.node.mirrorOfNodeId) {
        return current;
      }
      const next = await this.repos.outlineRepo.findOutlineNodeByIdInWorkspace(
        workspaceId,
        current.node.mirrorOfNodeId,
      );
      if (!next || next.node.deletedAt !== null) {
        return current;
      }
      current = next;
    }
  }

  private async syncMirrorCluster(
    principal: Principal,
    changedNode: OutlineNode,
    sourceDocumentId?: DocumentId,
    pendingEvents?: PendingOutlineEvent[],
  ): Promise<boolean> {
    let syncedSourceDocument = false;
    await syncMirrorClusterForNode(this.repos, principal.workspaceId, changedNode, {
      actorType: principal.actorType,
      actorId: principal.actorId,
      spaceRepo: this.repos.spaceRepo,
      scope: principal.scope,
      enforceWriteScope: principal.kind === "token",
      onSynced: (siblingDoc, synced) => {
        if (sourceDocumentId && siblingDoc.id === sourceDocumentId) {
          syncedSourceDocument = true;
        }
        const payload: EntityChange = {
          entity: "outline",
          action: "updated",
          entityId: synced.id,
          relatedDocumentId: siblingDoc.id,
        };
        if (pendingEvents) {
          pendingEvents.push({ doc: siblingDoc, payload });
        } else {
          publishDocumentEntityChanged(this.sseHub, principal, siblingDoc, payload);
          this.onDocumentChanged?.(principal.workspaceId, siblingDoc.id);
        }
      },
    });
    return syncedSourceDocument;
  }

  async createNode(
    principal: Principal,
    input: CreateOutlineNodeInput,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    const doc = await this.getActiveDocumentOrThrow(principal.workspaceId, input.documentId);
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    assertScope(
      principal.scope,
      "append",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );

    let effectiveInput = input;
    if (input.mirrorOfNodeId) {
      const canonical = await this.resolveCanonicalMirrorSource(
        principal.workspaceId,
        input.mirrorOfNodeId,
      );
      const sourceDoc = await this.repos.documentRepo.getDocumentById(
        principal.workspaceId,
        canonical.documentId,
      );
      if (sourceDoc) {
        assertScope(
          principal.scope,
          "read",
          { spaceId: sourceDoc.spaceId, kind: sourceDoc.kind, tags: sourceDoc.tags },
          allSpaces,
        );
      }
      effectiveInput = {
        ...input,
        mirrorOfNodeId: canonical.node.id,
        contentMarkdown:
          input.contentMarkdown.trim().length > 0
            ? input.contentMarkdown
            : canonical.node.contentMarkdown,
        noteMarkdown:
          input.noteMarkdown !== undefined ? input.noteMarkdown : canonical.node.noteMarkdown,
        checked: input.checked !== undefined ? input.checked : canonical.node.checked,
      };
    }

    const batchCtx = this.auditService?.ensureActiveBatchContext(principal, ctx);
    const authorType = principal.kind === "token" ? "agent" : (effectiveInput.authorType ?? "human");
    const created = await this.repos.outlineRepo.createOutlineNode(
      principal.workspaceId,
      {
        ...effectiveInput,
        authorType,
        authorId: effectiveInput.authorId ?? principal.actorId,
      },
      {
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
      },
    );

    await this.captureOutlineRevisionAudit(
      principal,
      doc,
      doc.version,
      `Created outline node in "${doc.title}"`,
      "outline.node.create",
      ctx,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "outline",
      action: "created",
      entityId: created.id,
      relatedDocumentId: doc.id,
    });
    this.onDocumentChanged?.(principal.workspaceId, doc.id);

    if (created.mirrorOfNodeId && effectiveInput.contentMarkdown !== input.contentMarkdown) {
      // Newly attached mirror inherited canonical content; no upstream overwrite needed.
    } else if (created.mirrorOfNodeId) {
      await this.syncMirrorCluster(principal, created);
    }

    await this.wakeService?.claimUnownedForDocumentWrite(principal, doc.id, ctx?.bridgeContext);

    return created;
  }

  async createMirrorNode(
    principal: Principal,
    sourceNodeId: OutlineNodeId,
    input: CreateMirrorNodeInput,
    ctx?: ExecutionContext,
  ): Promise<{
    readonly node: OutlineNode;
    readonly canonicalSourceNodeId: OutlineNodeId;
    readonly sourceDocumentId: DocumentId;
  }> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    const canonical = await this.resolveCanonicalMirrorSource(
      principal.workspaceId,
      sourceNodeId,
    );
    const sourceDoc = await this.getActiveDocumentOrThrow(
      principal.workspaceId,
      canonical.documentId,
    );
    assertScope(
      principal.scope,
      "read",
      { spaceId: sourceDoc.spaceId, kind: sourceDoc.kind, tags: sourceDoc.tags },
      allSpaces,
    );

    const targetDoc = await this.getActiveDocumentOrThrow(
      principal.workspaceId,
      input.targetDocumentId,
    );
    if (targetDoc.kind !== "outline") {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Target document "${targetDoc.title}" must have kind "outline" to host a mirror node`,
      );
    }
    assertScope(
      principal.scope,
      "append",
      { spaceId: targetDoc.spaceId, kind: targetDoc.kind, tags: targetDoc.tags },
      allSpaces,
    );

    const created = await this.createNode(
      principal,
      {
        documentId: targetDoc.id,
        parentNodeId: input.parentNodeId ?? null,
        afterNodeId: input.afterNodeId ?? undefined,
        beforeNodeId: input.beforeNodeId ?? undefined,
        contentMarkdown: canonical.node.contentMarkdown,
        noteMarkdown: canonical.node.noteMarkdown,
        checked: canonical.node.checked,
        mirrorOfNodeId: canonical.node.id,
        priority: canonical.node.priority ?? null,
        scheduledDate: canonical.node.scheduledDate ?? null,
        scheduledSlot: canonical.node.scheduledSlot ?? null,
        scheduledStartMin: canonical.node.scheduledStartMin ?? null,
        dueDate: canonical.node.dueDate ?? null,
        durationMin: canonical.node.durationMin ?? null,
        recurrenceRule: canonical.node.recurrenceRule ?? null,
      },
      ctx,
    );

    return {
      node: created,
      canonicalSourceNodeId: canonical.node.id,
      sourceDocumentId: canonical.documentId,
    };
  }

  async searchWorkspaceNodes(
    principal: Principal,
    query: string,
    limit = 20,
  ): Promise<readonly WorkspaceOutlineNodeMatch[]> {
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    const scopedSpaceIds = resolveAllowedSpaceIds(principal.scope, allSpaces);
    const allowedSpaceIdList =
      scopedSpaceIds === "*" ? undefined : ([...scopedSpaceIds] as readonly SpaceId[]);
    const rawMatches = await this.repos.outlineRepo.searchOutlineNodes(
      principal.workspaceId,
      query,
      {
        ...(allowedSpaceIdList ? { spaceIds: allowedSpaceIdList } : {}),
        ...(principal.scope?.allowedKinds ? { allowedKinds: principal.scope.allowedKinds } : {}),
        ...(principal.scope?.tagAllowlist && principal.scope.tagAllowlist.length > 0
          ? { tagAllowlist: principal.scope.tagAllowlist }
          : {}),
        limit: Math.min(Math.max(limit * 2, 10), 100),
      },
    );

    const docCache = new Map<DocumentId, DocumentRecord | null>();
    const allowed: WorkspaceOutlineNodeMatch[] = [];
    for (const match of rawMatches) {
      let doc = docCache.get(match.documentId);
      if (doc === undefined) {
        doc = await this.repos.documentRepo.getDocumentById(principal.workspaceId, match.documentId);
        docCache.set(match.documentId, doc);
      }
      if (!doc || doc.trashedAt !== null) continue;
      const perm = evaluateScopeAccess(
        principal.scope,
        "read",
        { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
        allSpaces,
      );
      if (!perm.allowed) continue;
      allowed.push(match);
      if (allowed.length >= limit) break;
    }
    return allowed;
  }

  async updateNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    const result = await this.updateNodeWithResult(
      principal,
      nodeId,
      input,
      documentIdHint,
      ctx,
    );
    return result.node;
  }

  private flushPendingEvents(
    principal: Principal,
    pendingEvents: readonly PendingOutlineEvent[],
  ): void {
    for (const ev of pendingEvents) {
      publishDocumentEntityChanged(this.sseHub, principal, ev.doc, ev.payload);
      this.onDocumentChanged?.(principal.workspaceId, ev.doc.id);
    }
  }

  private async resolveActiveSpawnedNode(
    workspaceId: WorkspaceId,
    spawnedNextNodeId: OutlineNodeId,
  ): Promise<{ readonly doc: DocumentRecord; readonly node: OutlineNode } | null> {
    const spawnedDocId = await this.repos.outlineRepo.findDocumentIdByNodeId(
      workspaceId,
      spawnedNextNodeId,
    );
    if (!spawnedDocId) return null;
    const [spawnedDoc, spawnedNode] = await Promise.all([
      this.repos.documentRepo.getDocumentById(workspaceId, spawnedDocId),
      this.repos.outlineRepo.getOutlineNodeById(spawnedDocId, spawnedNextNodeId),
    ]);
    if (
      !spawnedDoc ||
      spawnedDoc.trashedAt !== null ||
      !spawnedNode ||
      spawnedNode.deletedAt !== null
    ) {
      return null;
    }
    return { doc: spawnedDoc, node: spawnedNode };
  }

  private async spawnNextRecurrenceNode(
    principal: Principal,
    doc: DocumentRecord,
    updated: OutlineNode,
    allSpaces: readonly Space[],
    pendingEvents: PendingOutlineEvent[],
  ): Promise<{ readonly updatedNode: OutlineNode; readonly spawnedNextNode: OutlineNode | null }> {
    const currentSource = await this.repos.outlineRepo.getOutlineNodeById(doc.id, updated.id);
    if (!currentSource || currentSource.deletedAt !== null || currentSource.checked !== true) {
      return { updatedNode: updated, spawnedNextNode: null };
    }

    if (currentSource.spawnedNextNodeId) {
      const existingSpawned = await this.resolveActiveSpawnedNode(
        principal.workspaceId,
        currentSource.spawnedNextNodeId,
      );
      if (existingSpawned) {
        return { updatedNode: currentSource, spawnedNextNode: null };
      }
    }

    const baseDate = currentSource.scheduledDate ?? doc.dailyDate ?? todayLocalDateString();
    const nextDate = computeNextRecurrenceDate(baseDate, currentSource.recurrenceRule!);
    let targetDoc = doc;
    if (doc.dailyDate !== null) {
      try {
        const nextDaily = await this.getOrCreateDailyOutline(principal, nextDate);
        const canWriteTarget = evaluateScopeAccess(
          principal.scope,
          "append",
          {
            spaceId: nextDaily.document.spaceId,
            kind: nextDaily.document.kind,
            tags: nextDaily.document.tags,
          },
          allSpaces,
        );
        if (canWriteTarget.allowed) {
          targetDoc = nextDaily.document;
        }
      } catch (err) {
        if (err instanceof InkadeError && (err.code === "FORBIDDEN" || err.code === "NOT_FOUND")) {
          targetDoc = doc;
        } else {
          throw err;
        }
      }
    }

    const spawnedNextNode = await this.repos.outlineRepo.createOutlineNode(principal.workspaceId, {
      documentId: targetDoc.id,
      parentNodeId: targetDoc.id === doc.id ? currentSource.parentNodeId : null,
      afterNodeId: targetDoc.id === doc.id ? currentSource.id : undefined,
      contentMarkdown: currentSource.contentMarkdown,
      noteMarkdown: currentSource.noteMarkdown,
      checked: false,
      collapsed: false,
      authorType: principal.kind === "token" ? "agent" : "human",
      authorId: principal.actorId,
      priority: currentSource.priority ?? null,
      scheduledDate: nextDate,
      scheduledSlot: currentSource.scheduledSlot ?? null,
      scheduledStartMin: currentSource.scheduledStartMin ?? null,
      dueDate: null,
      durationMin: currentSource.durationMin ?? null,
      recurrenceRule: currentSource.recurrenceRule,
    });

    const linkedNode = await this.repos.outlineRepo.updateOutlineNode(
      principal.workspaceId,
      doc.id,
      currentSource.id,
      { spawnedNextNodeId: spawnedNextNode.id },
      { actorType: principal.actorType, actorId: principal.actorId },
    );

    pendingEvents.push({
      doc: targetDoc,
      payload: {
        entity: "outline",
        action: "created",
        entityId: spawnedNextNode.id,
        relatedDocumentId: targetDoc.id,
      },
    });

    return { updatedNode: linkedNode, spawnedNextNode };
  }

  private async undoSpawnedRecurrenceNode(
    principal: Principal,
    doc: DocumentRecord,
    previous: OutlineNode,
    updated: OutlineNode,
    allSpaces: readonly Space[],
    pendingEvents: PendingOutlineEvent[],
  ): Promise<{ readonly updatedNode: OutlineNode; readonly deletedSpawnedNodeId: OutlineNodeId | null }> {
    const spawnedId = previous.spawnedNextNodeId;
    if (!spawnedId) {
      return { updatedNode: updated, deletedSpawnedNodeId: null };
    }

    const existing = await this.resolveActiveSpawnedNode(principal.workspaceId, spawnedId);
    if (!existing) {
      const clearedNode = await this.repos.outlineRepo.updateOutlineNode(
        principal.workspaceId,
        doc.id,
        updated.id,
        { spawnedNextNodeId: null },
        { actorType: principal.actorType, actorId: principal.actorId },
      );
      return { updatedNode: clearedNode, deletedSpawnedNodeId: null };
    }

    const canSoftDelete =
      existing.node.checked === false &&
      existing.node.updatedAt === existing.node.createdAt &&
      evaluateScopeAccess(
        principal.scope,
        "soft_delete",
        {
          spaceId: existing.doc.spaceId,
          kind: existing.doc.kind,
          tags: existing.doc.tags,
        },
        allSpaces,
      ).allowed;

    if (!canSoftDelete) {
      // Keep user-edited or completed spawned occurrence and retain spawnedNextNodeId so re-check stays duplicate-free.
      return { updatedNode: updated, deletedSpawnedNodeId: null };
    }

    let deletedSpawnedNodeId: OutlineNodeId | null = null;
    try {
      await this.repos.outlineRepo.softDeleteOutlineNode(
        principal.workspaceId,
        existing.doc.id,
        existing.node.id,
        { actorType: principal.actorType, actorId: principal.actorId },
      );
      deletedSpawnedNodeId = existing.node.id;
      pendingEvents.push({
        doc: existing.doc,
        payload: {
          entity: "outline",
          action: "deleted",
          entityId: existing.node.id,
          relatedDocumentId: existing.doc.id,
        },
      });
    } catch (err) {
      if (!(err instanceof InkadeError && err.code === "NOT_FOUND")) {
        throw err;
      }
    }

    const clearedNode = await this.repos.outlineRepo.updateOutlineNode(
      principal.workspaceId,
      doc.id,
      updated.id,
      { spawnedNextNodeId: null },
      { actorType: principal.actorType, actorId: principal.actorId },
    );

    return { updatedNode: clearedNode, deletedSpawnedNodeId };
  }

  private async reconcileRecurrenceOnUpdate(
    principal: Principal,
    doc: DocumentRecord,
    previous: OutlineNode | null | undefined,
    updatedNode: OutlineNode,
    allSpaces: readonly Space[],
    pendingEvents: PendingOutlineEvent[],
  ): Promise<{
    readonly node: OutlineNode;
    readonly spawnedNextNode: OutlineNode | null;
    readonly deletedSpawnedNodeId: OutlineNodeId | null;
  }> {
    let updated = updatedNode;
    let spawnedNextNode: OutlineNode | null = null;
    let deletedSpawnedNodeId: OutlineNodeId | null = null;

    if (
      previous &&
      previous.checked === false &&
      updated.checked === true &&
      updated.recurrenceRule
    ) {
      const spawned = await this.spawnNextRecurrenceNode(
        principal,
        doc,
        updated,
        allSpaces,
        pendingEvents,
      );
      updated = spawned.updatedNode;
      spawnedNextNode = spawned.spawnedNextNode;
    } else if (
      previous &&
      previous.checked === true &&
      updated.checked !== true &&
      previous.spawnedNextNodeId
    ) {
      const undone = await this.undoSpawnedRecurrenceNode(
        principal,
        doc,
        previous,
        updated,
        allSpaces,
        pendingEvents,
      );
      updated = undone.updatedNode;
      deletedSpawnedNodeId = undone.deletedSpawnedNodeId;
    }

    return {
      node: updated,
      spawnedNextNode,
      deletedSpawnedNodeId,
    };
  }

  async updateNodeWithResult(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<UpdateOutlineNodeResult> {
    const pendingEvents: PendingOutlineEvent[] = [];
    const { doc, result } = await this.repos.tx.runInTx(async () => {
      const documentId =
        documentIdHint ??
        (await resolveOutlineNodeDocumentId(this.repos.outlineRepo, principal.workspaceId, nodeId));
      const [activeDoc, previous, allSpaces] = await Promise.all([
        this.getActiveDocumentOrThrow(principal.workspaceId, documentId),
        this.repos.outlineRepo.getOutlineNodeById(documentId, nodeId),
        getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId),
      ]);
      assertScope(
        principal.scope,
        "write",
        { spaceId: activeDoc.spaceId, kind: activeDoc.kind, tags: activeDoc.tags },
        allSpaces,
      );

      let effectiveUpdateInput = input;
      if (input.mirrorOfNodeId !== undefined && input.mirrorOfNodeId !== null) {
        const canonical = await this.resolveCanonicalMirrorSource(
          principal.workspaceId,
          input.mirrorOfNodeId,
          new Set([nodeId]),
        );
        effectiveUpdateInput = { ...input, mirrorOfNodeId: canonical.node.id };
      }

      const batchCtx = this.auditService?.ensureActiveBatchContext(principal, ctx);
      const updated = await this.repos.outlineRepo.updateOutlineNode(
        principal.workspaceId,
        documentId,
        nodeId,
        effectiveUpdateInput,
        {
          actorType: principal.actorType,
          actorId: principal.actorId,
          batchId: batchCtx?.batchId,
          executionMode: batchCtx?.executionMode,
        },
      );

      await this.captureOutlineRevisionAudit(
        principal,
        activeDoc,
        activeDoc.version,
        `Updated outline node "${nodeId}"`,
        "outline.node.update",
        ctx,
      );

      pendingEvents.push({
        doc: activeDoc,
        payload: {
          entity: "outline",
          action: "updated",
          entityId: updated.id,
          relatedDocumentId: activeDoc.id,
        },
      });

      const {
        node: updatedWithRecurrence,
        spawnedNextNode,
        deletedSpawnedNodeId,
      } = await this.reconcileRecurrenceOnUpdate(
        principal,
        activeDoc,
        previous,
        updated,
        allSpaces,
        pendingEvents,
      );

      await this.syncMirrorCluster(principal, updatedWithRecurrence, undefined, pendingEvents);

      return {
        doc: activeDoc,
        result: {
          node: updatedWithRecurrence,
          ...(spawnedNextNode ? { spawnedNextNode } : {}),
          ...(deletedSpawnedNodeId ? { deletedSpawnedNodeId } : {}),
        },
      };
    });

    this.flushPendingEvents(principal, pendingEvents);
    await this.wakeService?.claimUnownedForDocumentWrite(principal, doc.id, ctx?.bridgeContext);

    return result;
  }

  async moveNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: MoveOutlineNodeInput,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<OutlineNode> {
    const documentId =
      documentIdHint ??
      (await resolveOutlineNodeDocumentId(this.repos.outlineRepo, principal.workspaceId, nodeId));
    const doc = await this.getActiveDocumentOrThrow(principal.workspaceId, documentId);
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertScope(
      principal.scope,
      "write",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );

    const batchCtx = this.auditService?.ensureActiveBatchContext(principal, ctx);
    const moved = await this.repos.outlineRepo.moveOutlineNode(
      principal.workspaceId,
      documentId,
      nodeId,
      input,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
      },
    );

    await this.captureOutlineRevisionAudit(
      principal,
      doc,
      doc.version,
      `Moved outline node "${nodeId}"`,
      "outline.node.move",
      ctx,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "outline",
      action: "moved",
      entityId: moved.id,
      relatedDocumentId: doc.id,
    });
    await this.wakeService?.claimUnownedForDocumentWrite(principal, doc.id, ctx?.bridgeContext);

    return moved;
  }

  async softDeleteNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    documentIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<readonly OutlineNode[]> {
    const documentId =
      documentIdHint ??
      (await resolveOutlineNodeDocumentId(this.repos.outlineRepo, principal.workspaceId, nodeId));
    const doc = await this.getActiveDocumentOrThrow(principal.workspaceId, documentId);
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    assertScope(
      principal.scope,
      "soft_delete",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );

    const batchCtx = this.auditService?.ensureActiveBatchContext(principal, ctx);
    const deleted = await this.repos.outlineRepo.softDeleteOutlineNode(
      principal.workspaceId,
      documentId,
      nodeId,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        batchId: batchCtx?.batchId,
        executionMode: batchCtx?.executionMode,
      },
    );

    await this.captureOutlineRevisionAudit(
      principal,
      doc,
      doc.version,
      `Deleted outline subtree (${deleted.length} nodes)`,
      "outline.node.delete",
      ctx,
    );

    publishDocumentEntityChanged(this.sseHub, principal, doc, {
      entity: "outline",
      action: "deleted",
      entityId: deleted[0]?.id ?? nodeId,
      relatedDocumentId: doc.id,
    });
    this.onDocumentChanged?.(principal.workspaceId, doc.id);

    return deleted;
  }

  async rolloverUncheckedNodes(
    principal: Principal,
    fromDocumentId: DocumentId,
    toDocumentId: DocumentId,
  ): Promise<readonly OutlineNode[]> {
    const [fromDoc, toDoc, allSpaces] = await Promise.all([
      this.getActiveDocumentOrThrow(principal.workspaceId, fromDocumentId),
      this.getActiveDocumentOrThrow(principal.workspaceId, toDocumentId),
      getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId),
    ]);

    assertScope(
      principal.scope,
      "read",
      { spaceId: fromDoc.spaceId, kind: fromDoc.kind, tags: fromDoc.tags },
      allSpaces,
    );
    assertScope(
      principal.scope,
      "write",
      { spaceId: toDoc.spaceId, kind: toDoc.kind, tags: toDoc.tags },
      allSpaces,
    );

    const rolled = await rolloverUncheckedNodesInTx(
      this.repos,
      principal.workspaceId,
      fromDoc,
      toDoc,
      { actorType: principal.actorType, actorId: principal.actorId },
    );

    if (rolled.length > 0) {
      await this.captureOutlineRevisionAudit(
        principal,
        toDoc,
        toDoc.version,
        `Rolled over ${rolled.length} nodes into "${toDoc.title}"`,
        "outline.rollover",
      );
    }

    publishDocumentEntityChanged(this.sseHub, principal, toDoc, {
      entity: "outline",
      action: "rolled_over",
      entityId: toDoc.id,
      relatedDocumentId: fromDocumentId,
    });

    return rolled;
  }

  async batchMutate(
    principal: Principal,
    input: BatchOutlineNodesInput | BatchOutlineNodesRequestInput,
    ctx?: ExecutionContext,
  ): Promise<BatchOutlineNodesResult> {
    let documentId = input.documentId;
    if (!documentId) {
      const explicitDocIds = [
        ...new Set(
          input.operations
            .map((op) => op.documentId)
            .filter((id): id is DocumentId => typeof id === "string" && id.length > 0),
        ),
      ];
      if (explicitDocIds.length === 1) {
        documentId = explicitDocIds[0];
      } else if (explicitDocIds.length > 1) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          "All operations in a batch must target a single documentId",
        );
      } else {
        for (const op of input.operations) {
          if (op.op !== "create") {
            documentId = await resolveOutlineNodeDocumentId(
              this.repos.outlineRepo,
              principal.workspaceId,
              op.nodeId,
            );
            break;
          }
        }
      }
    }

    if (!documentId) {
      throw new InkadeError("VALIDATION_ERROR", "documentId is required for outline batch mutation");
    }

    const pendingEvents: PendingOutlineEvent[] = [];
    const batchResult = await this.repos.tx.runInTx(async () => {
      const [doc, allSpaces] = await Promise.all([
        this.getActiveDocumentOrThrow(principal.workspaceId, documentId),
        getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId),
      ]);

      const requiredActions = new Set<ScopeAction>();
      for (const op of input.operations) {
        if (op.op === "delete") requiredActions.add("soft_delete");
        else if (op.op === "update" || op.op === "move") requiredActions.add("write");
        else requiredActions.add("append");
      }

      for (const action of requiredActions) {
        assertScope(
          principal.scope,
          action,
          { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
          allSpaces,
        );
      }

      const batchCtx = this.auditService?.ensureActiveBatchContext(principal, ctx);
      const { result: initialResult, updatedTransitions } =
        await batchMutateOutlineWithTransitionsInTx(
          this.repos,
          principal.workspaceId,
          doc,
          input.operations,
          {
            actorType: principal.kind === "token" ? "agent" : "human",
            actorId: principal.actorId,
            batchId: batchCtx?.batchId,
            executionMode: batchCtx?.executionMode,
          },
        );

      await this.captureOutlineRevisionAudit(
        principal,
        doc,
        doc.version,
        `Batch mutated outline (${input.operations.length} ops)`,
        "outline.batch_mutate",
        ctx,
      );

      const extraCreated: OutlineNode[] = [];
      const extraDeletedIds: OutlineNodeId[] = [];
      const updatedOverrides = new Map<OutlineNodeId, OutlineNode>();
      const initialNodeIds = new Set(initialResult.nodes.map((n) => n.id));
      let needsLocalNodesRefresh = false;

      for (const transition of updatedTransitions) {
        const reconciled = await this.reconcileRecurrenceOnUpdate(
          principal,
          doc,
          transition.previous,
          transition.updated,
          allSpaces,
          pendingEvents,
        );
        if (reconciled.node !== transition.updated) {
          updatedOverrides.set(reconciled.node.id, reconciled.node);
          needsLocalNodesRefresh = true;
        }
        if (reconciled.spawnedNextNode && reconciled.spawnedNextNode.documentId === doc.id) {
          extraCreated.push(reconciled.spawnedNextNode);
          needsLocalNodesRefresh = true;
        }
        if (
          reconciled.deletedSpawnedNodeId &&
          initialNodeIds.has(reconciled.deletedSpawnedNodeId)
        ) {
          extraDeletedIds.push(reconciled.deletedSpawnedNodeId);
          needsLocalNodesRefresh = true;
        }
      }

      const reconciledUpdated = initialResult.updated.map(
        (node) => updatedOverrides.get(node.id) ?? node,
      );
      for (const node of [...initialResult.created, ...reconciledUpdated]) {
        if (await this.syncMirrorCluster(principal, node, doc.id, pendingEvents)) {
          needsLocalNodesRefresh = true;
        }
      }

      pendingEvents.push({
        doc,
        payload: {
          entity: "outline",
          action: "batch_mutated",
          entityId: initialResult.documentId,
          relatedDocumentId: doc.id,
        },
      });

      if (!needsLocalNodesRefresh) {
        return initialResult;
      }

      const refreshedNodes = await this.repos.outlineRepo.listOutlineNodes(doc.id);
      const refreshedById = new Map(refreshedNodes.map((n) => [n.id, n]));
      return {
        ...initialResult,
        created: [...initialResult.created, ...extraCreated],
        updated: reconciledUpdated.map((node) => refreshedById.get(node.id) ?? node),
        deletedIds: [...initialResult.deletedIds, ...extraDeletedIds],
        nodes: refreshedNodes,
      };
    });

    this.flushPendingEvents(principal, pendingEvents);
    await this.wakeService?.claimUnownedForDocumentWrite(
      principal,
      batchResult.documentId,
      ctx?.bridgeContext,
    );

    return batchResult;
  }

  async restoreRevisionSnapshot(
    principal: Principal,
    documentId: DocumentId,
    targetRevisionId: RevisionId,
    changeSummary?: string,
    options?: { readonly suppressSse?: boolean | undefined },
  ): Promise<OutlineRevisionRestoreResult> {
    const [doc, allSpaces] = await Promise.all([
      this.getActiveDocumentOrThrow(principal.workspaceId, documentId),
      getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId),
    ]);
    assertScope(
      principal.scope,
      "write",
      { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
      allSpaces,
    );

    const syncedMirrors: Array<{ readonly siblingDoc: DocumentRecord; readonly syncedNode: OutlineNode }> =
      [];
    const restored = await restoreOutlineRevisionInTx(
      this.repos,
      principal.workspaceId,
      doc,
      targetRevisionId,
      {
        actorType: principal.actorType,
        actorId: principal.actorId,
        changeSummary,
        spaceRepo: this.repos.spaceRepo,
        scope: principal.scope,
        enforceWriteScope: principal.kind === "token",
        onMirrorSynced: (siblingDoc, syncedNode) => {
          syncedMirrors.push({ siblingDoc, syncedNode });
        },
      },
    );

    if (!options?.suppressSse) {
      publishDocumentEntityChanged(this.sseHub, principal, restored.document, {
        entity: "document",
        action: "updated",
        entityId: restored.document.id,
      });
      publishDocumentEntityChanged(this.sseHub, principal, restored.document, {
        entity: "outline",
        action: "batch_mutated",
        entityId: restored.document.id,
        relatedDocumentId: restored.document.id,
      });
      this.onDocumentChanged?.(principal.workspaceId, restored.document.id);
      for (const { siblingDoc, syncedNode } of syncedMirrors) {
        publishDocumentEntityChanged(this.sseHub, principal, siblingDoc, {
          entity: "outline",
          action: "updated",
          entityId: syncedNode.id,
          relatedDocumentId: siblingDoc.id,
        });
        this.onDocumentChanged?.(principal.workspaceId, siblingDoc.id);
      }
    }

    return restored;
  }
}
