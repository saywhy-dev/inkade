import type {
  AuditBatchId,
  AuditLogId,
  AuditLogRecord,
  BatchRollbackConflict,
  BatchRollbackResult,
  DiffPreview,
  DocumentId,
  DocumentRecord,
  OutlineNode,
  RevisionId,
  WorkspaceId,
} from "@inkade/core";
import type {
  AuditRepo,
  DocumentRepo,
  PropertySchemaRepo,
  RevisionLinkRepo,
  SpaceRepo,
  TransactionRunner,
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
  readonly revisionLinkRepo: RevisionLinkRepo;
  readonly spaceRepo: SpaceRepo;
  readonly propertySchemaRepo: PropertySchemaRepo;
  readonly auditService: AuditService;
  readonly documentService: DocumentService;
  readonly outlineService: OutlineService;
  readonly sseHub?: SseHub | undefined;
  readonly onDocumentChanged?: ((workspaceId: WorkspaceId, documentId: DocumentId) => void) | undefined;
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
  readonly docBatchAuditIds: readonly AuditLogId[];
  readonly docBatchAfterRevIds: readonly RevisionId[];
  readonly isCreatedImport: boolean;
}

/** Everything `runBatchRollbackTx` needs: authorized docs, space entries, conflict radar output. */
export interface BatchRollbackPlan {
  readonly contexts: readonly BatchDocRollbackContext[];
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
