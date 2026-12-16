import type {
  ArtifactCapabilities,
  ArtifactSourceMeta,
  AssetKind,
  AttachmentId,
  AttachmentRecord,
  DocumentArtifactId,
  DocumentId,
  DocumentAssetId,
  EntityAttachmentId,
  EntityAttachmentRole,
  BlobDerivativeKind,
  BlobExtractionErrorCode,
  OpenEntityType,
  ObjectBlobRole,
  ObjectBlobSource,
  PdfAnnotation,
  PdfExtractedPage,
  SpaceId,
  SyncChangelogOp,
  SyncEntityType,
} from "@inkade/core";
import type { SqliteRepoContext } from "../helpers/common.ts";
import type {
  ReconcileInlineBlobRefsInput,
  ReconcileInlineBlobRefsResult,
} from "../helpers/inline-blob-refs.ts";
export type { ReconcileInlineBlobRefsInput, ReconcileInlineBlobRefsResult };
import { createAttachmentOps } from "./blob/attachment-ops.ts";
import { createEntityAttachmentOps } from "./blob/entity-attachment-ops.ts";

/**
 * Blob persistence: attachment lifecycle (draft leases, orphan reclamation), document
 * asset/artifact companions, and polymorphic entity attachment bindings. Composed from focused
 * modules so every file stays far below the 1000-line kernel limit.
 *
 * The persistence-input contracts below are declared here (not in a type-only sibling) so the
 * module owns both its surface and its records and every file stays instrumented.
 */
export function createBlobStore(ctx: SqliteRepoContext) {
  return {
    ...createAttachmentOps(ctx),
    ...createEntityAttachmentOps(ctx),
  };
}

export type BlobStore = ReturnType<typeof createBlobStore>;

export interface ListAttachmentsOptions {
  readonly orphanOnly?: boolean | undefined;
}

export interface UpsertBlobDerivativeRepoInput {
  readonly blobId: AttachmentId;
  readonly kind: BlobDerivativeKind;
  readonly payloadJson?: string | null | undefined;
  readonly byteSize?: number | undefined;
  readonly errorCode?: BlobExtractionErrorCode | null | undefined;
}

/** Array-compatible so pre-V3.2 callers can destructure; carries the new structured result too. */
export type ReclaimOrphanCandidatesResult = AttachmentRecord[] & Partial<{
  readonly reclaimed: readonly AttachmentRecord[];
  readonly releasableStorageKeys: readonly string[];
  readonly freedBytes: number;
}>;

export interface CreateAttachmentInput {
  readonly id?: AttachmentId | undefined;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly filename: string;
  readonly uploadedByActorKey?: string | null | undefined;
  readonly draftLeaseExpiresAt?: string | null | undefined;
}

export interface GetAttachmentOptions {
  readonly includeDeleted?: boolean | undefined;
}

export interface FindOrphanCandidatesOptions {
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

export interface BindEntityAttachmentInput {
  readonly id?: EntityAttachmentId | undefined;
  readonly spaceId: SpaceId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly attachmentId: AttachmentId;
  readonly role: EntityAttachmentRole;
}

export interface BindObjectBlobInput {
  readonly id?: EntityAttachmentId | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly objectType: OpenEntityType;
  readonly objectId: string;
  readonly blobId: AttachmentId;
  readonly role?: ObjectBlobRole | undefined;
  readonly source?: ObjectBlobSource | undefined;
  readonly sourceRefId?: string | undefined;
}

export interface SyncChangeRecordInput {
  readonly entityType: SyncEntityType;
  readonly entityId: string;
  readonly op: SyncChangelogOp;
  readonly scopeRootType: SyncEntityType;
  readonly scopeRootId: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly prevSpaceId?: SpaceId | null | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly visibility?: string | null | undefined;
  readonly occurredAt?: string | undefined;
}
