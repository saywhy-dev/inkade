import {
  buildCompactDiffPreview,
  InkadeError,
  type ActorType,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type InkadeEntityChangeAction,
  type OutlineNode,
  type WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityLinkRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  RevisionRepo,
  SearchFtsRepo,
  SpaceRepo,
  TaskRepo,
  TransactionRunner,
  WorkspaceRepo,
} from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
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

export interface OutlineServiceRepos {
  readonly tx: TransactionRunner;
  readonly documentRepo: DocumentRepo;
  readonly outlineRepo: OutlineRepo;
  readonly revisionRepo: RevisionRepo;
  readonly entityLinkRepo: EntityLinkRepo;
  readonly taskRepo?: TaskRepo | undefined;
  readonly projectRepo?: ProjectRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
  readonly workspaceRepo: WorkspaceRepo;
  readonly spaceRepo: SpaceRepo;
  readonly searchFtsRepo: SearchFtsRepo;
}

export interface DailyOutlineResult {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly created: boolean;
}

export interface OutlineServiceDeps {
  readonly repos: OutlineServiceRepos;
  readonly sseHub: SseHub;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
  readonly onOutlineWriteWake?:
    | ((principal: Principal, doc: DocumentRecord, ctx?: ExecutionContext) => Promise<void> | void)
    | undefined;
  readonly auditService?: AuditService | undefined;
}

export async function getActiveOutlineDocOrThrow(
  repos: Pick<OutlineServiceRepos, "documentRepo">,
  workspaceId: WorkspaceId,
  documentId: DocumentId,
): Promise<DocumentRecord> {
  const doc = await repos.documentRepo.getDocumentById(workspaceId, documentId);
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
  repos: OutlineServiceRepos,
  principal: Principal,
  embeddedEntity: EntityRef | null | undefined,
): Promise<void> {
  if (!embeddedEntity) return;
  switch (embeddedEntity.entityType) {
    case "document":
      await loadAuthorizedActiveDocument(
        { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
        principal,
        embeddedEntity.entityId as DocumentId,
        "read",
      );
      return;
    case "task":
      if (!repos.taskRepo) {
        throw new InkadeError("NOT_FOUND", `Task "${embeddedEntity.entityId}" not found`);
      }
      await loadAuthorizedTask(
        { taskRepo: repos.taskRepo, spaceRepo: repos.spaceRepo },
        principal,
        embeddedEntity.entityId as Parameters<typeof loadAuthorizedTask>[2],
        "read",
      );
      return;
    case "project":
      if (!repos.projectRepo) {
        throw new InkadeError("NOT_FOUND", `Project "${embeddedEntity.entityId}" not found`);
      }
      await loadAuthorizedProject(
        {
          projectRepo: repos.projectRepo,
          spaceRepo: repos.spaceRepo,
          entityTagRepo: repos.entityTagRepo,
        },
        principal,
        embeddedEntity.entityId as Parameters<typeof loadAuthorizedProject>[2],
        "read",
      );
      return;
    case "outline_node": {
      const nodeId = embeddedEntity.entityId as OutlineNode["id"];
      const docId = await repos.outlineRepo.findDocumentIdByNodeId(
        principal.workspaceId,
        nodeId,
      );
      if (!docId) {
        throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
      }
      await loadAuthorizedActiveDocument(
        { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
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
  doc: Pick<DocumentRecord, "spaceId" | "kind" | "tags">,
  allSpaces: Parameters<typeof assertScope>[3],
): void {
  assertScope(
    principal.scope,
    action,
    { entityType: "document", spaceId: doc.spaceId, tags: doc.tags },
    allSpaces,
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
    deps.repos.revisionRepo.getRevision(doc.id, preVersion),
    deps.repos.revisionRepo.getLatestRevision(doc.id),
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
): void {
  for (const ev of pendingEvents) {
    publishOutlineChanged(deps.sseHub, principal, ev.doc, {
      action: ev.action,
      entity: ev.entity,
      entityId: ev.entityId,
      meta: ev.meta,
    });
    if (ev.notifyDocumentChanged !== false) {
      deps.onDocumentChanged?.(principal.workspaceId, ev.doc.id);
    }
  }
}

export function resolveOutlineActorType(principal: Principal): ActorType {
  return principal.actorType;
}
