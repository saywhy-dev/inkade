import type {
  ActorType,
  ApiTokenId,
  AuditBatchId,
  AuditLogId,
  CaptureOriginGroup,
  CaptureSource,
  ContentTrustTier,
  CreatePublicSiteInput,
  DocumentId,
  DocumentKind,
  DocumentRecord,
  DocumentRevision,
  DocumentVisibility,
  EntityTypePattern,
  ExecutionMode,
  InboxFeedKind,
  LibraryProjectionSortField,
  OutlineNode,
  OutlineNodeId,
  ParsedMarkdownDocument,
  RevisionId,
  SortDirection,
  SpaceId,
  UserId,
  WorkspaceId,
} from "@inkade/core";

/**
 * Port-free option/result shapes for the prose-tree store. V3.1 collapses the former narrow
 * document, outline, revision, share, and public-site port interfaces into these concrete types
 * so the prose-tree store never depends on the legacy port layer.
 */

export interface ListDocumentsOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly entitySubtypes?: readonly DocumentKind[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly tag?: string | undefined;
  /** Matches documents carrying any of these tags. */
  readonly tags?: readonly string[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly pinnedOnly?: boolean | undefined;
  /** Only trashed documents, newest trash first. Overrides `includeTrashed`. */
  readonly trashedOnly?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  /** Case-insensitive substring match on title / slug / excerpt, filtered in SQL. */
  readonly query?: string | undefined;
  /** Only documents whose triage row is marked unread, joined in SQL. */
  readonly unreadOnly?: boolean | undefined;
  readonly captureSource?: CaptureSource | undefined;
  readonly captureOriginGroup?: CaptureOriginGroup | undefined;
  readonly sortBy?: LibraryProjectionSortField | undefined;
  readonly sortDir?: SortDirection | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | null | undefined;
}

export interface FindDocumentBySourceUrlOptions {
  readonly kind?: DocumentKind | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly entitySubtypes?: readonly DocumentKind[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly matchNormalized?: boolean | undefined;
}

export interface InboxFeedKeysetCursor {
  readonly updatedAt: string;
  readonly id: string;
}

export type InboxDocumentStream = Exclude<
  Exclude<InboxFeedKind, "thread_waiting">,
  "comment_reply"
>;

export interface InboxCandidateDocumentCounts {
  readonly triage: number;
  readonly triageUnread: number;
  readonly agentUpdate: number;
  readonly agentUpdateUnread: number;
}

export interface ListInboxCandidateDocumentsOptions {
  readonly inboxSpaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly entitySubtypes?: readonly DocumentKind[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeRead?: boolean | undefined;
  readonly stream?: InboxDocumentStream | undefined;
  readonly nowIso?: string | undefined;
  readonly before?: InboxFeedKeysetCursor | undefined;
  readonly limit?: number | null | undefined;
}

interface DocumentWriteOptionsBase {
  readonly actorType?: ActorType | undefined;
  readonly actorId?: UserId | ApiTokenId | string | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  /**
   * Markdown parsed once by the caller (CommandPipeline Phase 1 `Prepare`). Reused verbatim so
   * large document bodies are never parsed twice under the SQLite write lock.
   */
  readonly parsedDocument?: ParsedMarkdownDocument | undefined;
}

export interface CreateDocumentOptions extends DocumentWriteOptionsBase {
  readonly id?: DocumentId | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly unreadAgentUpdate?: boolean | undefined;
  /** Accepts explicit `null` alongside `string`; create falls back to "Initial version" when null/undefined. */
  readonly changeSummary?: string | null | undefined;
}

export interface UpdateDocumentOptions extends DocumentWriteOptionsBase {
  /** PATCH tri-state: `null` explicitly clears attestation metadata; `undefined` preserves it. */
  readonly ownerAttestedAt?: string | null | undefined;
  readonly ownerAttestedBy?: UserId | null | undefined;
  readonly ownerAttestedHash?: string | null | undefined;
  readonly skipRevision?: boolean | undefined;
}

/** Original content + outline fingerprints captured atomically when a seed document is created. */
export interface DocumentSeedFingerprint {
  readonly contentSha256: string;
  readonly outlineSha256: string;
}

export interface DocumentSeedIdentity extends DocumentSeedFingerprint {
  readonly documentId: DocumentId;
  readonly workspaceId: WorkspaceId;
  readonly seedKey: string;
  readonly seedVersion: number;
  readonly createdAt: string;
}

/** Lightweight metadata projection used by async indexing freshness checks without reading body columns. */
export interface DocumentIndexFreshnessMeta {
  readonly id: DocumentId;
  readonly spaceId: SpaceId;
  readonly trustTier: ContentTrustTier;
  readonly visibility: DocumentVisibility;
  readonly trashedAt: string | null;
  readonly updatedAt: string;
  readonly version: number;
  readonly tags: readonly string[];
}

export interface ListOutlineNodesOptions {
  readonly includeDeleted?: boolean | undefined;
}

export interface OutlineRevisionRestoreResult {
  readonly document: DocumentRecord;
  readonly nodes: readonly OutlineNode[];
  readonly beforeRevision: DocumentRevision | null;
  readonly afterRevision: DocumentRevision;
}

export interface OutlineNodeMutationOptions {
  readonly actorType?: ActorType | undefined;
  readonly actorId?: string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly recordRevision?: boolean | undefined;
  readonly timestamp?: string | undefined;
  readonly preserveBindingNodeIds?: ReadonlySet<string> | undefined;
}

export interface OutlineCreateNodeOptions extends OutlineNodeMutationOptions {
  readonly id?: string | undefined;
}

export interface FindOutlineNodeInWorkspaceOptions {
  readonly includeDeleted?: boolean | undefined;
  readonly includeTrashedDocuments?: boolean | undefined;
}

export interface WorkspaceOutlineNodeMatch {
  readonly node: OutlineNode;
  readonly documentId: DocumentId;
  readonly documentTitle: string;
  readonly spaceId: SpaceId;
  readonly documentKind: DocumentKind;
}

export interface PaginatedWorkspaceOutlineNodeMatches {
  readonly matches: readonly WorkspaceOutlineNodeMatch[];
  readonly hasMore: boolean;
  readonly nextCursor: string | null;
}

export interface SearchOutlineNodesOptions {
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly entitySubtypes?: readonly DocumentKind[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly scopeHash?: string | undefined;
  readonly cursor?: string | undefined;
  readonly limit?: number | undefined;
}

export interface WorkspaceMirrorNodePair {
  readonly mirrorDocumentId: DocumentId;
  readonly targetDocumentId: DocumentId;
  readonly mirrorOfNodeId: OutlineNodeId;
}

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

export interface ListRevisionsOptions {
  readonly cursor?: string | undefined;
  readonly scopeHash?: string | undefined;
  readonly limit?: number | undefined;
}

export const DEFAULT_REVISIONS_LIMIT = 50;
export const MAX_REVISIONS_LIMIT = 200;
export const MAX_RETAINED_REVISIONS_PER_DOCUMENT = 200;
export const MIN_CONFIGURABLE_RETAINED_REVISIONS = 10;
export const MAX_CONFIGURABLE_RETAINED_REVISIONS = 10_000;

export interface CreateShareLinkRecordInput {
  readonly documentId: DocumentId;
  readonly token: string;
  readonly expiresAt?: string | null | undefined;
}

export interface CreatePublicSiteRecordInput extends CreatePublicSiteInput {
  readonly slug: string;
}
