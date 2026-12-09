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
  readonly documentId?: DocumentId | undefined;
  readonly orphanOnly?: boolean | undefined;
}

export interface CreateAttachmentInput {
  readonly id?: AttachmentId | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly filename: string;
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
  ): Promise<AttachmentRecord | null>;
  listAttachments(
    workspaceId: WorkspaceId,
    options?: ListAttachmentsOptions,
  ): Promise<readonly AttachmentRecord[]>;
  listAttachmentsByDocument(
    workspaceId: WorkspaceId,
    documentId: DocumentId,
  ): Promise<readonly AttachmentRecord[]>;
  deleteAttachment(workspaceId: WorkspaceId, attachmentId: AttachmentId): Promise<void>;
  bindDocumentId(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    documentId: DocumentId,
  ): Promise<AttachmentRecord | null>;
  updateAttachmentExtraction(
    workspaceId: WorkspaceId,
    attachmentId: AttachmentId,
    extractedText: string | null,
    extractionStatus: AttachmentExtractionStatus,
  ): Promise<AttachmentRecord | null>;
  findOrphanAttachments(workspaceId: string): Promise<readonly AttachmentRecord[]>;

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
