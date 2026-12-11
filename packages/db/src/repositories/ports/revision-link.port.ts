import type {
  ActorType,
  ApiTokenId,
  AuditBatchId,
  AuditLogId,
  DocumentId,
  DocumentRevision,
  ExecutionMode,
  OutlineNode,
  RevisionId,
  UserId,
} from "@inkade/core";

export interface RevisionWithOutlineSnapshot extends DocumentRevision {
  readonly outlineSnapshot: readonly OutlineNode[] | null;
}

export interface CreateRevisionRecordInput {
  readonly id?: RevisionId | undefined;
  readonly documentId: string;
  readonly version: number;
  readonly contentMarkdown: string;
  readonly outlineSnapshotJson?: string | null | undefined;
  readonly changeSummary?: string | null | undefined;
  readonly actorType: ActorType;
  readonly actorId?: UserId | ApiTokenId | string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly reversedByAuditId?: AuditLogId | null | undefined;
  readonly createdAt?: string | undefined;
}

export interface RecordOutlinePostMutationRevisionInput {
  readonly documentId: string;
  readonly currentVersion: number;
  readonly actorType: ActorType;
  readonly actorId?: string | null | undefined;
  readonly changeSummary: string;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly ts?: string | undefined;
  readonly updateLastEditedBy?: boolean | undefined;
}

export const DEFAULT_REVISIONS_LIMIT = 50;
export const MAX_REVISIONS_LIMIT = 200;
export const MAX_RETAINED_REVISIONS_PER_DOCUMENT = 200;
export const MIN_CONFIGURABLE_RETAINED_REVISIONS = 10;
export const MAX_CONFIGURABLE_RETAINED_REVISIONS = 10_000;

export interface ListRevisionsOptions {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface RevisionRepo {
  listRevisions(
    documentId: DocumentId | string,
    options?: ListRevisionsOptions,
  ): Promise<readonly DocumentRevision[]>;
  getRevision(documentId: DocumentId, version: number): Promise<DocumentRevision | null>;
  getRevisionById(revisionId: RevisionId): Promise<RevisionWithOutlineSnapshot | null>;
  getLatestRevision(documentId: DocumentId): Promise<DocumentRevision | null>;
  createRevision(input: CreateRevisionRecordInput): Promise<DocumentRevision>;
  markRevisionsReversed(
    revisionIds: readonly (RevisionId | string)[],
    reversedByAuditId: AuditLogId | string,
  ): Promise<void>;
  ensureOutlineBaselineRevision(
    doc: { readonly id: string; readonly version: number; readonly createdAt: string },
    ts?: string,
  ): Promise<void>;
  recordOutlinePostMutationRevision(
    input: RecordOutlinePostMutationRevisionInput,
  ): Promise<DocumentRevision>;
}
