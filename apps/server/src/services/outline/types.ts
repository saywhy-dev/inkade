import { buildCompactDiffPreview, InkadeError, type DocumentId, type DocumentRecord, type OutlineNode, type WorkspaceId } from "@inkade/core";
import type {
  DocumentRepo,
  OutlineRepo,
  RevisionLinkRepo,
  SearchFtsRepo,
  SpaceRepo,
  TransactionRunner,
  WorkspaceRepo,
} from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { publishDocumentEntityChanged, type EntityChange } from "../../realtime/entity-events.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import type { WakeService } from "../wake-service.ts";

export interface PendingOutlineEvent {
  readonly doc: DocumentRecord;
  readonly payload: EntityChange;
  readonly notifyDocumentChanged?: boolean | undefined;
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

export interface OutlineServiceDeps {
  readonly repos: OutlineServiceRepos;
  readonly sseHub: SseHub;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
  readonly auditService?: AuditService | undefined;
  readonly wakeService?: WakeService | undefined;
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
    deps.repos.revisionLinkRepo.getRevision(doc.id, preVersion),
    deps.repos.revisionLinkRepo.getLatestRevision(doc.id),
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
          : "Missing outline before/after revision snapshot",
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
    publishDocumentEntityChanged(deps.sseHub, principal, ev.doc, ev.payload);
    if (ev.notifyDocumentChanged !== false) {
      deps.onDocumentChanged?.(principal.workspaceId, ev.doc.id);
    }
  }
}
