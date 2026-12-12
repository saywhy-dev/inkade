import type {
  ActorType,
  ApiTokenId,
  AuditBatchId,
  ContentTrustTier,
  CreateDocumentInput,
  DocumentId,
  DocumentKind,
  DocumentRecord,
  DocumentSummary,
  DocumentVisibility,
  EntityTypePattern,
  ExecutionMode,
  SpaceId,
  UpdateDocumentInput,
  UserId,
  WorkspaceId,
} from "@inkade/core";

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
  readonly limit?: number | null | undefined;
  readonly offset?: number | undefined;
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

export type InboxDocumentStream = "triage" | "agent_update";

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
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeRead?: boolean | undefined;
  readonly stream?: InboxDocumentStream | undefined;
  readonly nowIso?: string | undefined;
  readonly before?: InboxFeedKeysetCursor | undefined;
  readonly limit?: number | null | undefined;
}

export interface CreateDocumentOptions {
  readonly id?: DocumentId | undefined;
  readonly actorType?: ActorType | undefined;
  readonly actorId?: UserId | ApiTokenId | string | null | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly unreadAgentUpdate?: boolean | undefined;
  readonly changeSummary?: string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
}

export interface UpdateDocumentOptions {
  readonly actorType?: ActorType | undefined;
  readonly actorId?: UserId | ApiTokenId | string | null | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly ownerAttestedAt?: string | null | undefined;
  readonly ownerAttestedBy?: UserId | null | undefined;
  readonly ownerAttestedHash?: string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly skipRevision?: boolean | undefined;
}

export interface DocumentRepo {
  listDocumentSummaries(
    workspaceId: WorkspaceId,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentSummary[]>;
  /** Total rows matching the same filters, ignoring `limit` / `offset`. */
  countDocumentSummaries(workspaceId: WorkspaceId, options?: ListDocumentsOptions): Promise<number>;
  listDocuments(
    workspaceId: WorkspaceId,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentRecord[]>;
  listInboxCandidateDocuments(
    workspaceId: WorkspaceId,
    options?: ListInboxCandidateDocumentsOptions,
  ): Promise<readonly DocumentSummary[]>;
  countInboxCandidateDocuments(
    workspaceId: WorkspaceId,
    options?: Omit<ListInboxCandidateDocumentsOptions, "limit" | "before" | "stream">,
  ): Promise<InboxCandidateDocumentCounts>;
  getDocumentById(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord | null>;
  getDocumentBySlug(workspaceId: WorkspaceId, slug: string): Promise<DocumentRecord | null>;
  findDocumentBySourceUrl(
    workspaceId: WorkspaceId,
    sourceUrl: string,
    options?: FindDocumentBySourceUrlOptions,
  ): Promise<DocumentRecord | null>;
  findActiveDailyDocumentId(workspaceId: WorkspaceId, dailyDate: string): Promise<DocumentId | null>;
  getOrCreateDailyOutline(
    workspaceId: WorkspaceId,
    dailySpaceId: SpaceId,
    dailyDate: string,
    title?: string,
  ): Promise<{ readonly document: DocumentRecord; readonly created: boolean }>;
  createDocument(
    workspaceId: WorkspaceId,
    input: CreateDocumentInput,
    options?: CreateDocumentOptions,
  ): Promise<DocumentRecord>;
  updateDocument(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    input: UpdateDocumentInput,
    options?: UpdateDocumentOptions,
  ): Promise<DocumentRecord>;
  attestDocumentOwner(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    input: {
      readonly attestedBy: UserId;
      readonly attestedHash?: string | undefined;
      readonly attestedAt?: string | undefined;
      readonly expectedVersion?: number | undefined;
    },
  ): Promise<DocumentRecord>;
  trashDocument(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord>;
  restoreDocument(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord>;
  hardDeleteDocument(workspaceId: WorkspaceId, documentId: DocumentId): Promise<void>;
  markDocumentAgentUpdateRead(workspaceId: WorkspaceId, documentId: DocumentId): Promise<DocumentRecord>;
  setDocumentUnreadAgentUpdate(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    unread: boolean,
  ): Promise<DocumentRecord>;
  addDocumentTags(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    extraTags: readonly string[],
  ): Promise<readonly string[]>;
  /** Writes a server-only seed identity and computes its original fingerprints from current rows. */
  recordDocumentSeedIdentity(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    input: { readonly seedKey: string; readonly seedVersion?: number | undefined },
  ): Promise<DocumentSeedIdentity>;
  listDocumentSeedIdentities(workspaceId: WorkspaceId): Promise<readonly DocumentSeedIdentity[]>;
  /** True only when every canonical document field, tag and outline node still matches the seed. */
  matchesDocumentSeedFingerprint(workspaceId: WorkspaceId, documentId: DocumentId): Promise<boolean>;
}
