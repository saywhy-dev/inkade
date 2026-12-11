import type {
  ActorType,
  ApiTokenId,
  AuditBatchId,
  AuditLogId,
  CreateDocumentHighlightInput,
  DocumentHighlight,
  DocumentId,
  DocumentKind,
  DocumentLink,
  DocumentRevision,
  ExecutionMode,
  HighlightColor,
  HighlightComment,
  HighlightCommentAuthorType,
  HighlightCommentId,
  HighlightId,
  HighlightStatus,
  InboxFeedHighlightReplyItem,
  OutlineNode,
  RevisionId,
  SpaceId,
  UpdateDocumentHighlightInput,
  UserId,
  WakeEventId,
  WorkspaceHighlightsPageResponse,
  WorkspaceId,
} from "@inkade/core";
import type { DocumentScopePushdownFilter } from "../sqlite/scope-pushdown.ts";

export interface ListWorkspaceHighlightsRepoOptions {
  readonly spaceId?: SpaceId | string | undefined;
  readonly spaceIds?: readonly (SpaceId | string)[] | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly allowedKinds?: readonly DocumentKind[] | undefined;
  readonly tag?: string | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly color?: HighlightColor | undefined;
  readonly status?: HighlightStatus | "all" | undefined;
  readonly query?: string | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface RevisionWithOutlineSnapshot extends DocumentRevision {
  readonly outlineSnapshot: readonly OutlineNode[] | null;
}

export interface WorkspaceDocumentLinkEdge {
  readonly sourceDocumentId: DocumentId;
  readonly targetDocumentId: DocumentId;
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

export interface CreateHighlightCommentRecordInput {
  readonly id?: HighlightCommentId | undefined;
  readonly highlightId: HighlightId | string;
  readonly documentId: DocumentId | string;
  readonly authorType: HighlightCommentAuthorType;
  readonly authorId?: string | null | undefined;
  readonly authorName: string;
  readonly bodyMarkdown: string;
  readonly sentToAgentAt?: string | null | undefined;
  readonly wakeEventId?: WakeEventId | string | null | undefined;
  readonly createdAt?: string | undefined;
}

/**
 * Revision listing bounds.
 *
 * `listRevisions` used to `SELECT *` every snapshot of a document: one 300-node outline produced a
 * 9.5 MiB JSON response from 341 row-level full snapshots. The repo now always applies a LIMIT so no
 * caller can materialise an unbounded history, and writes prune old snapshots per document.
 */
export const DEFAULT_REVISIONS_LIMIT = 50;
export const MAX_REVISIONS_LIMIT = 200;
export const MAX_RETAINED_REVISIONS_PER_DOCUMENT = 200;
export const MIN_CONFIGURABLE_RETAINED_REVISIONS = 10;
export const MAX_CONFIGURABLE_RETAINED_REVISIONS = 10_000;

export interface ListRevisionsOptions {
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface RevisionLinkRepo {
  listRevisions(
    documentId: string,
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

  listBacklinks(workspaceId: string, documentId: string): Promise<readonly DocumentLink[]>;
  listOutgoingLinks(workspaceId: string, documentId: string): Promise<readonly DocumentLink[]>;
  listWorkspaceDocumentLinks(workspaceId: string): Promise<readonly WorkspaceDocumentLinkEdge[]>;
  listIncomingLinkSourceDocIds(
    workspaceId: WorkspaceId,
    renamedDocId: DocumentId,
    oldTitle: string,
  ): Promise<readonly DocumentId[]>;
  syncOutgoingLinks(
    workspaceId: WorkspaceId,
    sourceDocumentId: DocumentId,
    sourceNodeId: string | null,
    markdown: string,
  ): Promise<void>;

  listDocumentHighlights(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
  ): Promise<readonly DocumentHighlight[]>;
  listWorkspaceHighlights(
    workspaceId: WorkspaceId,
    options?: ListWorkspaceHighlightsRepoOptions,
  ): Promise<WorkspaceHighlightsPageResponse>;
  getDocumentHighlightById(
    workspaceId: WorkspaceId,
    highlightId: HighlightId,
  ): Promise<DocumentHighlight | null>;
  createDocumentHighlight(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    input: CreateDocumentHighlightInput,
    options?: { readonly id?: string | undefined },
  ): Promise<DocumentHighlight>;
  updateDocumentHighlight(
    workspaceId: WorkspaceId,
    highlightId: HighlightId,
    input: UpdateDocumentHighlightInput,
  ): Promise<DocumentHighlight>;
  deleteDocumentHighlight(workspaceId: WorkspaceId, highlightId: HighlightId): Promise<void>;

  listHighlightComments(
    workspaceId: WorkspaceId,
    highlightId: HighlightId,
  ): Promise<readonly HighlightComment[]>;
  listDocumentHighlightComments(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
  ): Promise<readonly HighlightComment[]>;
  createHighlightComment(
    workspaceId: WorkspaceId,
    input: CreateHighlightCommentRecordInput,
  ): Promise<HighlightComment>;
  deleteHighlightComment(
    workspaceId: WorkspaceId,
    commentId: HighlightCommentId | string,
  ): Promise<void>;
  markHighlightCommentsSentToAgent(
    workspaceId: WorkspaceId,
    commentIds: readonly (HighlightCommentId | string)[],
    wakeEventId: WakeEventId | string,
    sentAt: string,
  ): Promise<readonly HighlightComment[]>;
  updateHighlightStatus(
    workspaceId: WorkspaceId,
    highlightId: HighlightId,
    input: {
      readonly status: HighlightStatus;
      readonly resolvedAt: string | null;
      readonly resolvedByType: ActorType | null;
    },
  ): Promise<DocumentHighlight>;
  listInboxHighlightReplies(
    workspaceId: WorkspaceId,
    options?: DocumentScopePushdownFilter & { readonly limit?: number | undefined },
  ): Promise<readonly InboxFeedHighlightReplyItem[]>;
}
