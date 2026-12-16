import {
  buildCompactDiffPreview,
  InkadeError,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type InkadeEntityChangeAction,
  type OutlineNode,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel, ProseTreeStore } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import { assertNewInlineTagsAllowed } from "../document/write-validation.ts";
import {
  assertScope,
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
  sseHub.publish({
    type: "entity.changed",
    workspaceId: principal.workspaceId,
    spaceId: doc.spaceId,
    entityType: entity,
    entityId: options.entityId ?? doc.id,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    actorType: principal.actorType,
    payload: {
      entity,
      action: options.action,
      entityId: options.entityId ?? doc.id,
      relatedDocumentId: doc.id,
      target:
        entity === "outline_node" && options.entityId
          ? { entityType: "outline_node", entityId: options.entityId }
          : { entityType: "document", entityId: doc.id },
      ...(options.meta ? { meta: options.meta } : {}),
    },
  });
}

export async function assertReadableEmbeddedEntity(
  kernel: OutlineServiceKernel,
  principal: Principal,
  embeddedEntity: EntityRef | null | undefined,
): Promise<void> {
  if (!embeddedEntity) return;
  switch (embeddedEntity.entityType) {
    case "document":
      await loadAuthorizedActiveDocument(
        kernel,
        principal,
        embeddedEntity.entityId as DocumentId,
        "read",
      );
      return;
    case "task":
      await loadAuthorizedTask(
        kernel,
        principal,
        embeddedEntity.entityId as Parameters<typeof loadAuthorizedTask>[2],
        "read",
      );
      return;
    case "project":
      await loadAuthorizedProject(
        kernel,
        principal,
        embeddedEntity.entityId as Parameters<typeof loadAuthorizedProject>[2],
        "read",
      );
      return;
    case "outline_node": {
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
  assertScope(
    principal.scope,
    action,
    {
      entityType: "document",
      spaceId: doc.spaceId,
      tags: doc.tags,
      trustTier: doc.trustTier,
    },
    allSpaces,
  );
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
