import {
  isReversibleEntityAuditEntry,
  REVERSIBLE_MUTATION_ACTIONS,
  type AuditBatchId,
  type AuditLogId,
  type AuditLogRecord,
  type AuditUndoPayload,
  type BatchRollbackConflict,
  type BatchRollbackResult,
  type DiffPreview,
  type DocumentId,
  type DocumentRecord,
  type EntityRef,
  type OutlineNode,
  type RevisionId,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import type {
  AuditRepo,
  DocumentRepo,
  EntityCommentRepo,
  EntityLinkRepo,
  EntityPropertyRepo,
  EntityTagRepo,
  ProjectRepo,
  RevisionRepo,
  SpaceRepo,
  TaskRepo,
  TransactionRunner,
  WorkflowStateRepo,
} from "@inkade/db";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { AuditService } from "../audit-service.ts";
import type { DocumentService, PurgedDocumentResources } from "../document-service.ts";
import type { OutlineService } from "../outline-service.ts";
import type { AuthorizedDocument } from "../scope-guard.ts";

export interface AuditRollbackServiceDeps {
  readonly tx: TransactionRunner;
  readonly auditRepo: AuditRepo;
  readonly documentRepo: DocumentRepo;
  readonly revisionRepo: RevisionRepo;
  readonly spaceRepo: SpaceRepo;
  readonly entityPropertyRepo: EntityPropertyRepo;
  readonly entityLinkRepo?: EntityLinkRepo | undefined;
  readonly entityCommentRepo?: EntityCommentRepo | undefined;
  readonly taskRepo?: TaskRepo | undefined;
  readonly projectRepo?: ProjectRepo | undefined;
  readonly workflowStateRepo?: WorkflowStateRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
  readonly auditService: AuditService;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly sseHub?: SseHub | undefined;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
}

export interface SingleRollbackOptions {
  readonly force?: boolean | undefined;
}

/** Explicit list of entity-creation actions eligible for creation-undo rollback without a prior version. */
export const CREATED_ENTITY_ACTIONS: ReadonlySet<string> = new Set([
  "import.document.create",
  "briefing.document.create",
  "maintenance.document.create",
  "document.create",
  "create_document",
  "scaffold_document",
  "import.space.create",
  "space.create",
  "ensure_space_path",
  "task.create",
  "create_task",
  "project.create",
  "create_project",
  "workflow_state.create",
  "entity_link.create",
  "entity_comment.create",
]);

export const REVERSIBLE_SPACE_CREATE_ACTIONS: ReadonlySet<string> = new Set([
  "import.space.create",
  "space.create",
  "ensure_space_path",
]);

export function resolveAuditEntryTarget(entry: AuditLogRecord): EntityRef | null {
  if (entry.entityType && entry.entityId) {
    return { entityType: entry.entityType, entityId: entry.entityId };
  }
  if (entry.documentId) {
    return { entityType: "document", entityId: entry.documentId };
  }
  if (entry.undoPayload?.kind === "entity_property_schema_restore") {
    return { entityType: "entity_property_schema", entityId: entry.undoPayload.schemaId };
  }
  if (entry.spaceId && REVERSIBLE_SPACE_CREATE_ACTIONS.has(entry.action)) {
    return { entityType: "space", entityId: entry.spaceId };
  }
  return null;
}

export function normalizeAuditEntryForCascade(entry: AuditLogRecord): AuditLogRecord {
  const target = resolveAuditEntryTarget(entry);
  if (!target) return entry;
  if (entry.entityType === target.entityType && entry.entityId === target.entityId) {
    return entry;
  }
  return {
    ...entry,
    entityType: target.entityType,
    entityId: target.entityId,
  };
}

export function isCreatedEntityAction(action: string): boolean {
  return CREATED_ENTITY_ACTIONS.has(action.trim());
}

export function isReversibleSpaceCreationEntry(entry: AuditLogRecord): boolean {
  const target = resolveAuditEntryTarget(entry);
  return (
    entry.decision === "allowed" &&
    entry.reversible === true &&
    entry.reversedByAuditId == null &&
    target?.entityType === "space" &&
    REVERSIBLE_SPACE_CREATE_ACTIONS.has(entry.action)
  );
}

export function isReversibleEntityRollbackEntry(entry: AuditLogRecord): boolean {
  const normalized = normalizeAuditEntryForCascade(entry);
  if (isReversibleEntityAuditEntry(normalized)) {
    return true;
  }
  if (
    normalized.decision === "allowed" &&
    normalized.reversible === true &&
    normalized.reversedByAuditId == null &&
    normalized.entityType === "document" &&
    normalized.entityId != null &&
    REVERSIBLE_MUTATION_ACTIONS.has(normalized.action) &&
    isCreatedEntityAction(normalized.action) &&
    normalized.beforeRevisionId == null
  ) {
    return true;
  }
  return isReversibleSpaceCreationEntry(normalized);
}

/** Exactly what `AuditService.recordCapturedEvent` accepts as its event payload. */
export type CapturedAuditEvent = Parameters<AuditService["recordCapturedEvent"]>[1];

export type PendingSseEvent = Parameters<SseHub["publish"]>[0];

/** The document fields every rollback SSE / audit event needs. */
export type RollbackDocRef = Pick<DocumentRecord, "id" | "spaceId" | "kind" | "tags">;

/** One document rewound inside the rollback transaction. */
export interface RestoredDocumentOutcome {
  readonly restoredDoc: DocumentRecord;
  readonly restoredNodes: readonly OutlineNode[] | undefined;
  readonly beforeRevId: RevisionId | null;
  readonly afterRevId: RevisionId | null;
  readonly diffPreview: DiffPreview | null;
}

/** A document that the batch touched, resolved and authorized before the transaction. */
export interface BatchDocRollbackContext {
  readonly doc: AuthorizedDocument<"write">;
  readonly earliestEntry: AuditLogRecord;
  readonly latestVersionAfter: number | null;
  readonly docBatchAuditIds: readonly AuditLogId[];
  readonly docBatchAfterRevIds: readonly RevisionId[];
  readonly isCreatedImport: boolean;
}

/** Non-document entity mutation item queued for batch rollback (ordered newest-first). */
export interface BatchEntityRollbackItem {
  readonly entry: AuditLogRecord;
  readonly target: EntityRef;
  readonly spaceId: SpaceId | null;
  readonly title: string;
  readonly undoPayload: AuditUndoPayload;
}

export interface BatchEntityRollbackContext {
  readonly target: EntityRef;
  readonly title: string;
  readonly items: readonly BatchEntityRollbackItem[];
  readonly batchAuditIds: readonly AuditLogId[];
}

/** Everything `runBatchRollbackTx` needs: authorized docs, entity items, spaces, conflict radar output. */
export interface BatchRollbackPlan {
  readonly contexts: readonly BatchDocRollbackContext[];
  readonly entityContexts: readonly BatchEntityRollbackContext[];
  readonly reversibleSpaceEntries: readonly AuditLogRecord[];
  readonly conflicts: readonly BatchRollbackConflict[];
  readonly skippedAlreadyReversedCount: number;
  readonly batchId: AuditBatchId;
}

export interface BatchRollbackTxOutcome {
  readonly batchResult: BatchRollbackResult;
  readonly purgedResources: readonly PurgedDocumentResources[];
  readonly pendingEvents: readonly PendingSseEvent[];
  readonly changedDocIds: readonly DocumentId[];
}
