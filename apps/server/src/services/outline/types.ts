import {
  buildCompactDiffPreview,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  extractInlineTags,
  InkadeError,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type InkadeEntityChangeAction,
  type OutlineNode,
  type WorkspaceId,
} from "@inkade/core";
import { assertDocumentFinalStateLimits } from "@inkade/core/validators";
import type { InkadeDbKernel, ProseTreeStore } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged } from "../../realtime/entity-events.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import { assertNewInlineTagsAllowed } from "../document/write-validation.ts";
import {
  assertScope,
  hasScopeAccess,
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "../scope-guard.ts";

export interface PendingOutlineEvent {
  readonly doc: DocumentRecord;
  readonly action: InkadeEntityChangeAction;
  readonly entity?: "document" | "outline_node" | undefined;
  readonly entityId?: string | null | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
  readonly notifyDocumentChanged?: boolean | undefined;
}

/**
 * Workspace-wide outline search hit, derived from the concrete prose-tree store signature so no
 * `WorkspaceOutlineNodeMatch` port mirror survives.
 */
export type WorkspaceOutlineNodeMatch = Awaited<
  ReturnType<ProseTreeStore["searchOutlineNodes"]>
>[number];

export type PaginatedWorkspaceOutlineNodeMatches = Awaited<
  ReturnType<ProseTreeStore["searchOutlineNodesPage"]>
>;

/**
 * The kernel slice the outline service needs: prose tree + revisions, entity links/tags, the work
 * store for embedded task/project targets, the workspace-auth space tree, and FTS side indexes.
 */
export type OutlineServiceKernel = Pick<
  InkadeDbKernel,
  | "tx"
  | "blob"
  | "proseTree"
  | "object"
  | "work"
  | "workspaceAuth"
  | "searchRag"
  | "getCachedWorkspaceSpaces"
>;

export interface DailyOutlineResult {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly created: boolean;
}

export interface OutlineServiceDeps {
  readonly kernel: OutlineServiceKernel;
  readonly sseHub: SseHub;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
  readonly onOutlineWriteWake?:
    | ((principal: Principal, doc: DocumentRecord, ctx?: ExecutionContext) => Promise<void> | void)
    | undefined;
  readonly auditService?: AuditService | undefined;
}

/** Rejects non-outline documents after scope verification so callers never gain an existence oracle. */
export function assertIsOutlineDocument(
  doc: Pick<DocumentRecord, "id" | "kind">,
): void {
  if (doc.kind !== DOCUMENT_KINDS.byKey.Outline) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Document "${doc.id}" is not an outline (kind: ${doc.kind})`,
    );
  }
}

export async function getActiveOutlineDocOrThrow(
  kernel: Pick<OutlineServiceKernel, "proseTree">,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
): Promise<DocumentRecord> {
  const doc = await kernel.proseTree.getDocumentById(workspaceId, documentId);
  if (!doc || doc.trashedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }
  return doc;
}

export function publishOutlineChanged(
  sseHub: SseHub,
  principal: Principal,
  doc: DocumentRecord,
  options: {
    readonly action: InkadeEntityChangeAction;
    readonly entity?: "document" | "outline_node" | undefined;
    readonly entityId?: string | null | undefined;
    readonly meta?: Readonly<Record<string, unknown>> | undefined;
  },
): void {
  const entity = options.entity ?? "outline_node";
  const resolvedEntityId = options.entityId ?? doc.id;
  publishDocumentEntityChanged(
    sseHub,
    principal,
    doc,
    {
      entity,
      action: options.action,
      entityId: resolvedEntityId,
      relatedDocumentId: doc.id,
      target:
        entity === CORE_ENTITY_TYPES.byKey.OutlineNode && options.entityId
          ? { entityType: "outline_node", entityId: options.entityId }
          : { entityType: "document", entityId: doc.id },
      ...(options.meta ? { meta: options.meta } : {}),
    },
    { entityType: entity, entityId: resolvedEntityId },
  );
}

export async function assertReadableEmbeddedEntity(
  kernel: OutlineServiceKernel,
  principal: Principal,
  embeddedEntity: EntityRef | null | undefined,
): Promise<void> {
  if (!embeddedEntity) return;
  switch (embeddedEntity.entityType) {
    case CORE_ENTITY_TYPES.byKey.Document:
      await loadAuthorizedActiveDocument(
        kernel,
        principal,
        embeddedEntity.entityId as DocumentId,
        "read",
      );
      return;
    case CORE_ENTITY_TYPES.byKey.Task:
      await loadAuthorizedTask(
        kernel,
        principal,
        embeddedEntity.entityId as Parameters<typeof loadAuthorizedTask>[2],
        "read",
      );
      return;
    case CORE_ENTITY_TYPES.byKey.Project:
      await loadAuthorizedProject(
        kernel,
        principal,
        embeddedEntity.entityId as Parameters<typeof loadAuthorizedProject>[2],
        "read",
      );
      return;
    case CORE_ENTITY_TYPES.byKey.OutlineNode: {
      const nodeId = embeddedEntity.entityId as OutlineNode["id"];
      const docId = await kernel.proseTree.findDocumentIdByNodeId(
        principal.workspaceId,
        nodeId,
      );
      if (!docId) {
        throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
      }
      await loadAuthorizedActiveDocument(
        kernel,
        principal,
        docId,
        "read",
      );
      return;
    }
    default:
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Unsupported embeddedEntity type "${embeddedEntity.entityType}"`,
      );
  }
}

export function assertOutlineDocScope(
  principal: Principal,
  action: "read" | "append" | "write" | "soft_delete" | "hard_delete",
  doc: Pick<DocumentRecord, "spaceId" | "kind" | "tags" | "trustTier">,
  allSpaces: Parameters<typeof assertScope>[3],
): void {
  const target = {
    entityType: "document" as const,
    spaceId: doc.spaceId,
    tags: doc.tags,
    trustTier: doc.trustTier,
  };
  if (!hasScopeAccess(principal.scope, "read", target, allSpaces)) {
    throw new InkadeError("NOT_FOUND", "Document not found");
  }
  assertScope(principal.scope, action, target, allSpaces, { hideUnseen: true });
}

/**
 * Outline node content is persisted onto the parent document's `entity_tags`, so every content write
 * validates its combined content/note Markdown exactly like an article body write would.
 */
export function assertOutlineInlineTagsAllowed(
  principal: Principal,
  action: "append" | "write",
  doc: Pick<DocumentRecord, "spaceId" | "tags" | "trustTier">,
  allSpaces: Parameters<typeof assertScope>[3],
  markdownSegments: readonly (string | undefined)[],
): void {
  assertNewInlineTagsAllowed(principal, doc.spaceId, doc.tags, markdownSegments, allSpaces, {
    trustTier: doc.trustTier,
    requiredAction: action,
  });
}

export interface OutlineNodeLimitFragment {
  readonly contentMarkdown: string;
  readonly noteMarkdown?: string | undefined;
}

export interface OutlineBatchLimitOp {
  readonly op: "create" | "update" | "move" | "delete";
  readonly id?: string | undefined;
  readonly nodeId?: string | undefined;
  readonly parentNodeId?: string | null | undefined;
  readonly contentMarkdown?: string | undefined;
  readonly noteMarkdown?: string | undefined;
  readonly checked?: boolean | null | undefined;
  readonly embeddedEntity?: EntityRef | null | undefined;
  readonly mirrorOfNodeId?: string | null | undefined;
  readonly rolledOverToDocId?: DocumentId | null | undefined;
}

function collectDeletedSubtreeIds(
  activeById: ReadonlyMap<string, Pick<OutlineNode, "id" | "parentNodeId">>,
  rootId: string,
): Set<string> {
  const deleted = new Set<string>([rootId]);
  const childrenByParent = new Map<string, string[]>();
  for (const node of activeById.values()) {
    if (!node.parentNodeId) continue;
    const list = childrenByParent.get(node.parentNodeId);
    if (list) list.push(node.id);
    else childrenByParent.set(node.parentNodeId, [node.id]);
  }
  const queue = [rootId];
  while (queue.length > 0) {
    const cur = queue.pop();
    if (!cur) continue;
    for (const childId of childrenByParent.get(cur) ?? []) {
      if (deleted.has(childId)) continue;
      deleted.add(childId);
      queue.push(childId);
    }
  }
  return deleted;
}

function hasSubstantiveOutlineUpdate(op: OutlineBatchLimitOp): boolean {
  return (
    op.contentMarkdown !== undefined ||
    op.noteMarkdown !== undefined ||
    op.checked !== undefined ||
    op.embeddedEntity !== undefined ||
    op.mirrorOfNodeId !== undefined ||
    op.rolledOverToDocId !== undefined
  );
}

function wouldCreateOutlineCycle(
  activeById: ReadonlyMap<string, Pick<OutlineNode, "id" | "parentNodeId">>,
  nodeId: string,
  targetParentId: string,
): boolean {
  const visited = new Set<string>([nodeId]);
  let cursor: string = targetParentId;
  while (true) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    const parent = activeById.get(cursor);
    if (!parent || parent.parentNodeId === null) return false;
    cursor = parent.parentNodeId;
  }
}

function resolveMoveParentIdForLimit(
  activeById: ReadonlyMap<string, Pick<OutlineNode, "id" | "parentNodeId">>,
  activeId: OutlineNode["id"],
  requestedParentNodeId: string | null | undefined,
): OutlineNode["parentNodeId"] {
  if (!requestedParentNodeId) return null;
  const targetParent = activeById.get(requestedParentNodeId);
  if (!targetParent) return null;
  if (wouldCreateOutlineCycle(activeById, activeId, targetParent.id)) return null;
  return targetParent.id;
}

function resolveNearestAliveAncestorIdForLimit(
  activeById: ReadonlyMap<string, Pick<OutlineNode, "id" | "parentNodeId">>,
  resurrectableById: ReadonlyMap<string, Pick<OutlineNode, "id" | "parentNodeId">>,
  startParentId: OutlineNode["parentNodeId"],
): OutlineNode["parentNodeId"] {
  const visited = new Set<string>();
  let cursor: OutlineNode["parentNodeId"] = startParentId;
  while (cursor !== null) {
    if (visited.has(cursor)) return null;
    visited.add(cursor);
    const live = activeById.get(cursor);
    if (live) return live.id;
    const ancestor = resurrectableById.get(cursor);
    cursor = ancestor ? ancestor.parentNodeId : null;
  }
  return null;
}

/**
 * Projects the post-batch active outline node fragments for merged body/tag limit validation,
 * shared by REST, MCP (including `documentId`-less batches), and Sync V3 `outline.batch`.
 */
export function buildNextOutlineNodesForBatch(
  existingNodes: readonly OutlineNode[],
  operations: readonly OutlineBatchLimitOp[],
  options?: {
    readonly skipExistingCreateIds?: boolean | undefined;
    readonly resurrectSubstantiveUpdates?: boolean | undefined;
  },
): OutlineNodeLimitFragment[] {
  const knownIds = new Set<string>();
  const resurrectableById = new Map<
    string,
    { id: OutlineNode["id"]; parentNodeId: OutlineNode["parentNodeId"]; contentMarkdown: string; noteMarkdown?: string | undefined }
  >();
  const activeById = new Map<
    string,
    { id: OutlineNode["id"]; parentNodeId: OutlineNode["parentNodeId"]; contentMarkdown: string; noteMarkdown?: string | undefined }
  >();
  for (const node of existingNodes) {
    knownIds.add(node.id);
    const snapshot = {
      id: node.id,
      parentNodeId: node.parentNodeId,
      contentMarkdown: node.contentMarkdown,
      noteMarkdown: node.noteMarkdown,
    };
    resurrectableById.set(node.id, snapshot);
    if (node.deletedAt !== null) continue;
    activeById.set(node.id, snapshot);
  }
  const createdNodes: OutlineNodeLimitFragment[] = [];
  for (const op of operations) {
    if (op.op === "delete" && op.nodeId) {
      if (!activeById.has(op.nodeId)) continue;
      for (const id of collectDeletedSubtreeIds(activeById, op.nodeId)) {
        const removed = activeById.get(id);
        if (removed) resurrectableById.set(id, removed);
        activeById.delete(id);
      }
      continue;
    }
    if (op.op === "move" && op.nodeId) {
      const active = activeById.get(op.nodeId);
      if (active) {
        const moved = {
          ...active,
          parentNodeId: resolveMoveParentIdForLimit(activeById, active.id, op.parentNodeId),
        };
        activeById.set(op.nodeId, moved);
        resurrectableById.set(op.nodeId, moved);
      }
      continue;
    }
    if (op.op === "create") {
      if (options?.skipExistingCreateIds && op.id && knownIds.has(op.id)) {
        continue;
      }
      if (op.id) {
        const liveParent = op.parentNodeId ? activeById.get(op.parentNodeId) : undefined;
        const created = {
          id: op.id as OutlineNode["id"],
          parentNodeId: liveParent ? liveParent.id : null,
          contentMarkdown: op.contentMarkdown ?? "",
          noteMarkdown: op.noteMarkdown,
        };
        knownIds.add(op.id);
        activeById.set(op.id, created);
        resurrectableById.set(op.id, created);
      } else {
        createdNodes.push({
          contentMarkdown: op.contentMarkdown ?? "",
          noteMarkdown: op.noteMarkdown,
        });
      }
      continue;
    }
    if (op.op === "update" && op.nodeId) {
      const active = activeById.get(op.nodeId);
      if (active) {
        const updated = {
          ...active,
          contentMarkdown: op.contentMarkdown ?? active.contentMarkdown,
          noteMarkdown: op.noteMarkdown ?? active.noteMarkdown,
        };
        activeById.set(op.nodeId, updated);
        resurrectableById.set(op.nodeId, updated);
      } else if (options?.resurrectSubstantiveUpdates && hasSubstantiveOutlineUpdate(op)) {
        const deleted = resurrectableById.get(op.nodeId);
        if (deleted) {
          const resurrected = {
            id: deleted.id,
            parentNodeId: resolveNearestAliveAncestorIdForLimit(
              activeById,
              resurrectableById,
              deleted.parentNodeId,
            ),
            contentMarkdown: op.contentMarkdown ?? deleted.contentMarkdown,
            noteMarkdown: op.noteMarkdown ?? deleted.noteMarkdown,
          };
          activeById.set(op.nodeId, resurrected);
          resurrectableById.set(op.nodeId, resurrected);
        }
      }
    }
  }
  return [
    ...[...activeById.values()].map((node) => ({
      contentMarkdown: node.contentMarkdown,
      noteMarkdown: node.noteMarkdown,
    })),
    ...createdNodes,
  ];
}

export function assertMergedOutlineDocumentLimits(
  doc: Pick<DocumentRecord, "kind" | "tags">,
  nextNodes: readonly OutlineNodeLimitFragment[],
): void {
  if (doc.kind !== DOCUMENT_KINDS.byKey.Outline) return;
  const fullMarkdown = nextNodes
    .map((node) => `${node.contentMarkdown}\n${node.noteMarkdown ?? ""}`.trim())
    .filter((segment) => segment.length > 0)
    .join("\n");
  const effectiveTags = [...new Set([...doc.tags, ...extractInlineTags(fullMarkdown)])];
  assertDocumentFinalStateLimits(
    { contentMarkdown: fullMarkdown, tags: effectiveTags },
    "Outline document contentMarkdown",
  );
}

export async function assertMirrorSiblingOutlineLimits(
  kernel: Pick<OutlineServiceKernel, "proseTree">,
  siblingDoc: Pick<DocumentRecord, "id" | "kind" | "tags">,
  siblingNodeId: OutlineNode["id"],
  sourceNode: OutlineNodeLimitFragment,
): Promise<void> {
  if (siblingDoc.kind !== DOCUMENT_KINDS.byKey.Outline) return;
  const siblingNodes = await kernel.proseTree.listOutlineNodes(siblingDoc.id);
  assertMergedOutlineDocumentLimits(
    siblingDoc,
    siblingNodes
      .filter((node) => node.deletedAt === null)
      .map((node) =>
        node.id === siblingNodeId
          ? {
              contentMarkdown: sourceNode.contentMarkdown,
              noteMarkdown: sourceNode.noteMarkdown,
            }
          : {
              contentMarkdown: node.contentMarkdown,
              noteMarkdown: node.noteMarkdown,
            },
      ),
  );
}

export async function captureOutlineRevisionAuditOp(
  deps: OutlineServiceDeps,
  principal: Principal,
  doc: DocumentRecord,
  preVersion: number,
  summary: string,
  fallbackAction: string,
  ctx?: ExecutionContext,
): Promise<void> {
  if (!deps.auditService) return;
  const [beforeRev, afterRev] = await Promise.all([
    deps.kernel.proseTree.getRevision(doc.id, preVersion),
    deps.kernel.proseTree.getLatestRevision(doc.id),
  ]);
  await deps.auditService.captureOrRecord(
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
          : "Baseline snapshot unavailable for outline revision",
      summary,
      fallbackAction,
      fallbackResource: `document:${doc.id}`,
    },
    ctx,
  );
}

export function flushPendingOutlineEvents(
  deps: OutlineServiceDeps,
  principal: Principal,
  pendingEvents: readonly PendingOutlineEvent[],
  ctx?: ExecutionContext,
): void {
  for (const ev of pendingEvents) {
    publishOutlineEventAfterCommit(deps, principal, ev, ctx);
  }
}

/**
 * Emits one outline entity-change frame plus its document reindex trigger.
 *
 * Inside a `CommandPipeline` (`ctx.postCommit` present) both effects are queued and fire only after
 * the outermost transaction commits, so a rolled-back outline write emits zero SSE frames and zero
 * reindex triggers. Direct service calls outside the pipeline keep the original synchronous path.
 */
export function publishOutlineEventAfterCommit(
  deps: OutlineServiceDeps,
  principal: Principal,
  ev: PendingOutlineEvent,
  ctx?: ExecutionContext,
): void {
  const publish = (): void => {
    publishOutlineChanged(deps.sseHub, principal, ev.doc, {
      action: ev.action,
      entity: ev.entity,
      entityId: ev.entityId,
      meta: ev.meta,
    });
  };
  const notifyDocumentChanged = ev.notifyDocumentChanged !== false;
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    if (!ctx?.suppressSse) postCommit.enqueueSse(publish);
    if (notifyDocumentChanged) {
      postCommit.enqueueDocumentIndex(principal.workspaceId, ev.doc.id);
    }
    return;
  }
  publish();
  if (notifyDocumentChanged) {
    deps.onDocumentChanged?.(principal.workspaceId, ev.doc.id);
  }
}
