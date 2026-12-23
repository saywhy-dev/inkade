import {
  artifactCapabilitiesSchema,
  artifactSourcesArraySchema,
  asAttachmentId,
  asDocumentArtifactId,
  asDocumentAssetId,
  asDocumentId,
  asWorkspaceId,
  parseJsonWithSchema,
  pdfAnnotationArraySchema,
  pdfExtractedPageArraySchema,
  type AttachmentExtractionStatus,
  type AttachmentRecord,
  type DocumentArtifact,
  type DocumentArtifactSummary,
  type DocumentAsset,
  ATTACHMENT_EXTRACTION_STATUSES,
} from "@inkade/core";
import type { blobDerivatives, blobs, documentArtifacts, documentAssets } from "../../../schema/sqlite.ts";

export type DocumentArtifactSummaryRow = Omit<
  typeof documentArtifacts.$inferSelect,
  "deletedAt" | "htmlSource"
>;

type BlobDerivativeRow = typeof blobDerivatives.$inferSelect;
type BlobRow = typeof blobs.$inferSelect;

/** Extracted text is a recomputable derivative, never a column on `blobs`. */
function extractedProjection(
  derivative: BlobDerivativeRow | null,
): Pick<AttachmentRecord, "extractedText" | "extractionStatus"> & { extractionError: string | null } {
  if (!derivative) {
    return { extractedText: null, extractionStatus: ATTACHMENT_EXTRACTION_STATUSES.byKey.None, extractionError: null };
  }
  const status: AttachmentExtractionStatus =
    derivative.payloadJson !== null ? "ready" : derivative.errorCode ? "failed" : "pending";
  return {
    extractedText: derivative.payloadJson,
    extractionStatus: status,
    extractionError: derivative.errorCode,
  };
}

export function mapAttachmentRow(
  row: BlobRow,
  derivative: BlobDerivativeRow | null,
): AttachmentRecord {
  return {
    id: asAttachmentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    sha256: row.sha256,
    storageKey: row.storageKey,
    filename: row.filename,
    ...extractedProjection(derivative),
    uploadedByActorKey: row.uploadedByActorKey ?? null,
    createdAt: row.createdAt,
    draftLeaseExpiresAt: row.draftLeaseExpiresAt ?? null,
    deletedAt: row.deletedAt ?? null,
  };
}

function projectDocumentAssetRow(
  row: typeof documentAssets.$inferSelect,
  att: BlobRow | null,
): Omit<DocumentAsset, "extractedPages"> {
  return {
    id: asDocumentAssetId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    attachmentId: asAttachmentId(row.attachmentId),
    companionDocumentId: row.companionDocumentId ? asDocumentId(row.companionDocumentId) : null,
    assetKind: row.assetKind,
    pageCount: row.pageCount,
    annotations: parseJsonWithSchema(row.annotationsJson, pdfAnnotationArraySchema, []),
    filename: att ? att.filename : null,
    mimeType: att ? att.mimeType : null,
    byteSize: att ? att.byteSize : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/**
 * Maps a persisted `document_assets` row to `DocumentAsset`.
 * Transport URLs (e.g. download endpoints) belong to the HTTP layer, never SQLite mappers.
 */
export function mapDocumentAssetRow(
  row: typeof documentAssets.$inferSelect,
  att: BlobRow | null,
): DocumentAsset {
  return {
    ...projectDocumentAssetRow(row, att),
    extractedPages: parseJsonWithSchema(
      row.extractedPagesJson,
      pdfExtractedPageArraySchema,
      [],
    ),
  };
}

/**
 * Sync V3 down-wire projection: matches `mapDocumentAssetRow` minus the large
 * `extractedPages` payload that the sync protocol explicitly strips.
 */
export function mapDocumentAssetSyncRow(
  row: typeof documentAssets.$inferSelect,
  att: BlobRow | null,
): Omit<DocumentAsset, "extractedPages"> {
  return projectDocumentAssetRow(row, att);
}

export function mapDocumentArtifactSummaryRow(
  row: DocumentArtifactSummaryRow,
): DocumentArtifactSummary {
  return {
    id: asDocumentArtifactId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    documentId: asDocumentId(row.documentId),
    title: row.title,
    capabilities: parseJsonWithSchema(row.capabilitiesJson, artifactCapabilitiesSchema, {}),
    sources: parseJsonWithSchema(row.sourcesJson, artifactSourcesArraySchema, []),
    fallbackMarkdown: row.fallbackMarkdown,
    heightPx: row.heightPx,
    sha256: row.sha256,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapDocumentArtifactRow(
  row: typeof documentArtifacts.$inferSelect,
): DocumentArtifact {
  return {
    ...mapDocumentArtifactSummaryRow(row),
    htmlSource: row.htmlSource,
    deletedAt: row.deletedAt,
  };
}
