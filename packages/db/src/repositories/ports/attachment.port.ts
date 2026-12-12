import type {
  ArtifactCapabilities,
  ArtifactSourceMeta,
  AssetKind,
  AttachmentExtractionStatus,
  AttachmentId,
  AttachmentRecord,
  DocumentArtifact,
  DocumentArtifactId,
  DocumentArtifactSummary,
  DocumentAsset,
  DocumentAssetId,
  DocumentId,
  PdfAnnotation,
  PdfExtractedPage,
  WorkspaceId,
} from "@inkade/core";

export interface ListAttachmentsOptions {
  readonly orphanOnly?: boolean | undefined;
}

export interface CreateAttachmentInput {
  readonly id?: AttachmentId | undefined;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly filename: string;
  readonly uploadedByActorKey?: string | null | undefined;
  /**
   * Draft upload lease expiry (ISO instant). Attachments uploaded through the HTTP upload endpoint
   * always carry a lease so an orphan sweep can never reclaim an in-flight draft before it is
   * bound. `null` marks an attachment that is immediately eligible for orphan reclamation.
   */
  readonly draftLeaseExpiresAt?: string | null | undefined;
}

export interface GetAttachmentOptions {
  /** Include reclamation tombstones (`deleted_at IS NOT NULL`); default excludes them. */
  readonly includeDeleted?: boolean | undefined;
}

export interface FindOrphanCandidatesOptions {
  /** Restrict the sweep to specific attachment ids (used for transactional re-verification). */
  readonly attachmentIds?: readonly AttachmentId[] | undefined;
}

export interface CreateDocumentAssetInput {
  readonly id?: DocumentAssetId | undefined;
  readonly attachmentId: AttachmentId;
  readonly companionDocumentId?: DocumentId | null | undefined;
  readonly assetKind: AssetKind;
  readonly pageCount?: number | undefined;
  readonly annotations?: readonly PdfAnnotation[] | undefined;
  readonly extractedPages?: readonly PdfExtractedPage[] | undefined;
}

export interface UpdateDocumentAssetPatch {
  readonly companionDocumentId?: DocumentId | null | undefined;
  readonly pageCount?: number | undefined;
  readonly annotations?: readonly PdfAnnotation[] | undefined;
  readonly extractedPages?: readonly PdfExtractedPage[] | undefined;
}

export interface CreateDocumentArtifactRepoInput {
  readonly id?: DocumentArtifactId | undefined;
  readonly documentId: DocumentId;
  readonly title: string;
  readonly htmlSource: string;
  readonly capabilities: ArtifactCapabilities;
  readonly sources: readonly ArtifactSourceMeta[];
  readonly fallbackMarkdown: string;
  readonly heightPx: number;
  readonly sha256: string;
}

export interface UpdateDocumentArtifactRepoPatch {
  readonly title?: string | undefined;
  readonly htmlSource?: string | undefined;
  readonly capabilities?: ArtifactCapabilities | undefined;
  readonly sources?: readonly ArtifactSourceMeta[] | undefined;
  readonly fallbackMarkdown?: string | undefined;
  readonly heightPx?: number | undefined;
  readonly sha256?: string | undefined;
  readonly version?: number | undefined;
  readonly updatedAt?: string | undefined;
}

export interface AttachmentRepo {
  createAttachment(
    workspaceId: WorkspaceId,
    input: CreateAttachmentInput,
  ): Promise<AttachmentRecord>;
  getAttachmentById(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    options?: GetAttachmentOptions,
  ): Promise<AttachmentRecord | null>;
  listAttachments(
    workspaceId: WorkspaceId,
    options?: ListAttachmentsOptions,
  ): Promise<readonly AttachmentRecord[]>;
  deleteAttachment(workspaceId: WorkspaceId, attachmentId: AttachmentId): Promise<void>;
  updateAttachmentExtraction(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    extractedText: string | null,
    extractionStatus: AttachmentExtractionStatus,
  ): Promise<AttachmentRecord | null>;
  /**
   * Atomic claim: in one write transaction verifies the attachment is live (not reclaimed) and
   * clears its draft lease, so a concurrent orphan sweep can never reclaim it afterwards.
   * Throws `NOT_FOUND` when the row is gone and `CONFLICT` when it was already reclaimed.
   */
  claimAttachment(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
  ): Promise<AttachmentRecord>;
  /** Explicitly renews an unclaimed draft lease; returns `null` when the attachment is not claimable. */
  renewDraftLease(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    draftLeaseExpiresAt: string,
  ): Promise<AttachmentRecord | null>;
  /**
   * Single source of truth for orphan classification (P0-06 / P0-05 / P1-15): live attachments with
   * an expired (or absent) draft lease that are not bound through `entity_attachments`, not a
   * `document_assets` companion, and not referenced by any live document, outline node, task, or
   * comment body.
   */
  findOrphanCandidates(
    workspaceId: WorkspaceId,
    nowIso: string,
    options?: FindOrphanCandidatesOptions,
  ): Promise<readonly AttachmentRecord[]>;
  /**
   * Transactional re-verification + reclamation tombstone for a batch of orphan candidates.
   * Every id is re-checked against {@link findOrphanCandidates} inside the same write transaction
   * that stamps `deleted_at`, so a concurrent claim either wins the whole row or is skipped.
   * Returns only the rows actually reclaimed; blob files are deleted by the caller after commit.
   */
  reclaimOrphanCandidates(
    workspaceId: WorkspaceId,
    nowIso: string,
    attachmentIds: readonly AttachmentId[],
  ): Promise<readonly AttachmentRecord[]>;

  createDocumentAsset(
    workspaceId: WorkspaceId,
    input: CreateDocumentAssetInput,
  ): Promise<DocumentAsset>;
  getDocumentAssetById(
    workspaceId: WorkspaceId,
    assetId: DocumentAssetId | string,
  ): Promise<DocumentAsset | null>;
  getDocumentAssetByDocumentId(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
  ): Promise<DocumentAsset | null>;
  listDocumentAssets(
    workspaceId: WorkspaceId,
    options?: { readonly assetKind?: AssetKind | undefined },
  ): Promise<readonly DocumentAsset[]>;
  updateDocumentAsset(
    workspaceId: WorkspaceId,
    assetId: DocumentAssetId | string,
    patch: UpdateDocumentAssetPatch,
  ): Promise<DocumentAsset>;
  deleteDocumentAsset(
    workspaceId: WorkspaceId,
    assetId: DocumentAssetId | string,
  ): Promise<void>;

  createDocumentArtifact(
    workspaceId: WorkspaceId,
    input: CreateDocumentArtifactRepoInput,
  ): Promise<DocumentArtifact>;
  getDocumentArtifactById(
    workspaceId: WorkspaceId,
    artifactId: DocumentArtifactId | string,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<DocumentArtifact | null>;
  listDocumentArtifactsByDocument(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
    options?: { readonly includeDeleted?: boolean | undefined },
  ): Promise<readonly DocumentArtifactSummary[]>;
  updateDocumentArtifact(
    workspaceId: WorkspaceId,
    artifactId: DocumentArtifactId | string,
    patch: UpdateDocumentArtifactRepoPatch,
  ): Promise<DocumentArtifact>;
  softDeleteDocumentArtifact(
    workspaceId: WorkspaceId,
    artifactId: DocumentArtifactId | string,
  ): Promise<DocumentArtifact>;
}
