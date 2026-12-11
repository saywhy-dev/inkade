import type {
  ApiTokenId,
  AuditBatchId,
  AuditDecision,
  AuditLogId,
  AuditLogRecord,
  AuditPrincipalKind,
  AuditTransport,
  AuditUndoPayload,
  DiffPreview,
  DocumentId,
  EntityRef,
  EntityType,
  ExecutionMode,
  MutationBatchRecord,
  MutationBatchStatus,
  RevisionId,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";

export interface CreateAuditLogInput {
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId?: ApiTokenId | null | undefined;
  readonly tokenName?: string | null | undefined;
  readonly transport: AuditTransport;
  readonly action: string;
  readonly resource: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly entityType?: EntityType | null | undefined;
  readonly entityId?: string | null | undefined;
  readonly entityVersionBefore?: number | null | undefined;
  readonly entityVersionAfter?: number | null | undefined;
  readonly decision: AuditDecision;
  readonly reason?: string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly beforeRevisionId?: RevisionId | null | undefined;
  readonly afterRevisionId?: RevisionId | null | undefined;
  readonly diffPreview?: DiffPreview | null | undefined;
  readonly reversible?: boolean | undefined;
  readonly irreversibleReason?: string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly reversedByAuditId?: AuditLogId | null | undefined;
  readonly undoPayload?: AuditUndoPayload | null | undefined;
}

export interface EnsureMutationBatchInput {
  readonly batchId: AuditBatchId | string;
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId?: ApiTokenId | null | undefined;
  readonly tokenName?: string | null | undefined;
  readonly transport: AuditTransport;
  readonly executionMode?: ExecutionMode | undefined;
  readonly summary?: string | null | undefined;
}

export interface ListAuditLogsOptions {
  readonly tokenId?: ApiTokenId | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly entityType?: EntityType | undefined;
  readonly entityId?: string | undefined;
  readonly batchId?: AuditBatchId | undefined;
  readonly decision?: AuditDecision | undefined;
  readonly transport?: AuditTransport | undefined;
  readonly action?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface AuditRepo {
  createAuditLog(workspaceId: WorkspaceId, input: CreateAuditLogInput): Promise<AuditLogRecord>;
  getAuditLogById(
    workspaceId: WorkspaceId,
    auditLogId: AuditLogId | string,
  ): Promise<AuditLogRecord | null>;
  listAuditLogs(
    workspaceId: WorkspaceId,
    options?: ListAuditLogsOptions,
  ): Promise<readonly AuditLogRecord[]>;
  listAuditLogsByBatch(
    workspaceId: WorkspaceId,
    batchId: AuditBatchId | string,
  ): Promise<readonly AuditLogRecord[]>;
  /**
   * External edits to one entity strictly after `afterCreatedAt`, excluding the given batch.
   * Queried in SQL so it is not limited by the `listAuditLogs` page window (cap: 1000 rows).
   */
  listLaterExternalAuditLogs(
    workspaceId: WorkspaceId,
    target: EntityRef,
    afterCreatedAt: string,
    excludeBatchId: AuditBatchId | string | null,
    limit?: number,
  ): Promise<readonly AuditLogRecord[]>;
  markAuditLogsReversed(
    workspaceId: WorkspaceId,
    auditLogIds: readonly (AuditLogId | string)[],
    reversedByAuditId: AuditLogId | string,
  ): Promise<void>;
  ensureMutationBatch(
    workspaceId: WorkspaceId,
    input: EnsureMutationBatchInput,
  ): Promise<MutationBatchRecord>;
  getMutationBatchById(
    workspaceId: WorkspaceId,
    batchId: AuditBatchId | string,
  ): Promise<MutationBatchRecord | null>;
  listMutationBatches(
    workspaceId: WorkspaceId,
    options?: { readonly limit?: number | undefined; readonly offset?: number | undefined },
  ): Promise<readonly MutationBatchRecord[]>;
  markMutationBatchReversed(
    workspaceId: WorkspaceId,
    batchId: AuditBatchId | string,
    reversedByAuditId: AuditLogId | string,
    status?: MutationBatchStatus,
  ): Promise<void>;
}
