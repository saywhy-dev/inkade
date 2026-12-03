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
  ExecutionMode,
  SpaceId,
  UpdateDocumentInput,
  UserId,
} from "@inkade/core";

export interface ListDocumentsOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly kind?: DocumentKind | undefined;
  readonly allowedKinds?: readonly DocumentKind[] | undefined;
  readonly visibility?: DocumentVisibility | undefined;
  readonly tag?: string | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | null | undefined;
  readonly offset?: number | undefined;
}

export interface FindDocumentBySourceUrlOptions {
  readonly kind?: DocumentKind | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly allowedKinds?: readonly DocumentKind[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly includeTrashed?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly matchNormalized?: boolean | undefined;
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
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly skipRevision?: boolean | undefined;
}

export interface DocumentRepo {
  listDocumentSummaries(
    workspaceId: string,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentSummary[]>;
  listDocuments(
    workspaceId: string,
    options?: ListDocumentsOptions,
  ): Promise<readonly DocumentRecord[]>;
  getDocumentById(workspaceId: string, documentId: string): Promise<DocumentRecord | null>;
  getDocumentBySlug(workspaceId: string, slug: string): Promise<DocumentRecord | null>;
  findDocumentBySourceUrl(
    workspaceId: string,
    sourceUrl: string,
    options?: FindDocumentBySourceUrlOptions,
  ): Promise<DocumentRecord | null>;
  findActiveDailyDocumentId(workspaceId: string, dailyDate: string): Promise<DocumentId | null>;
  getOrCreateDailyOutline(
    workspaceId: string,
    dailySpaceId: string,
    dailyDate: string,
    title?: string,
  ): Promise<{ readonly document: DocumentRecord; readonly created: boolean }>;
  createDocument(
    workspaceId: string,
    input: CreateDocumentInput,
    options?: CreateDocumentOptions,
  ): Promise<DocumentRecord>;
  updateDocument(
    workspaceId: string,
    documentId: string,
    input: UpdateDocumentInput,
    options?: UpdateDocumentOptions,
  ): Promise<DocumentRecord>;
  trashDocument(workspaceId: string, documentId: string): Promise<DocumentRecord>;
  restoreDocument(workspaceId: string, documentId: string): Promise<DocumentRecord>;
  hardDeleteDocument(workspaceId: string, documentId: string): Promise<void>;
  markDocumentAgentUpdateRead(workspaceId: string, documentId: string): Promise<DocumentRecord>;
  setDocumentUnreadAgentUpdate(
    workspaceId: string,
    documentId: string,
    unread: boolean,
  ): Promise<DocumentRecord>;
  addDocumentTags(documentId: string, extraTags: readonly string[]): Promise<readonly string[]>;
}
