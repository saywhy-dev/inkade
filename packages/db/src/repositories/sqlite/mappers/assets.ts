import {
  artifactCapabilitiesSchema,
  artifactSourcesArraySchema,
  asAttachmentId,
  asDocumentArtifactId,
  asDocumentAssetId,
  asDocumentChunkId,
  asDocumentId,
  asOutlineNodeId,
  asWorkspaceId,
  parseJsonWithSchema,
  pdfAnnotationArraySchema,
  pdfExtractedPageArraySchema,
  type AttachmentRecord,
  type DocumentArtifact,
  type DocumentArtifactSummary,
  type DocumentAsset,
  type DocumentChunkRecord,
} from "@inkade/core";
import type {
  attachments,
  documentArtifacts,
  documentAssets,
  documentChunks,
} from "../../../schema/sqlite.ts";

export type DocumentArtifactSummaryRow = Omit<
  typeof documentArtifacts.$inferSelect,
  "deletedAt" | "htmlSource"
>;

export function mapAttachmentRow(row: typeof attachments.$inferSelect): AttachmentRecord {
  return {
    id: asAttachmentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    documentId: row.documentId ? asDocumentId(row.documentId) : null,
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    sha256: row.sha256,
    storageKey: row.storageKey,
    filename: row.filename,
    extractedText: row.extractedText ?? null,
    extractionStatus: row.extractionStatus,
    createdAt: row.createdAt,
  };
}

/**
 * Maps a persisted `document_assets` row to `DocumentAsset`.
 * Transport URLs (e.g. download endpoints) belong to the HTTP layer, never SQLite mappers.
 */
export function mapDocumentAssetRow(
  row: typeof documentAssets.$inferSelect,
  att?: typeof attachments.$inferSelect | null,
): DocumentAsset {
  return {
    id: asDocumentAssetId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    attachmentId: asAttachmentId(row.attachmentId),
    companionDocumentId: row.companionDocumentId ? asDocumentId(row.companionDocumentId) : null,
    assetKind: row.assetKind,
    pageCount: row.pageCount,
    annotations: parseJsonWithSchema(row.annotationsJson, pdfAnnotationArraySchema, []),
    extractedPages: parseJsonWithSchema(
      row.extractedPagesJson,
      pdfExtractedPageArraySchema,
      [],
    ),
    ...(att
      ? {
          filename: att.filename,
          mimeType: att.mimeType,
          byteSize: att.byteSize,
        }
      : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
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

export function mapDocumentChunkRow(row: typeof documentChunks.$inferSelect): DocumentChunkRecord {
  return {
    id: asDocumentChunkId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    docId: asDocumentId(row.docId),
    chunkIndex: row.chunkIndex,
    headingPath: row.headingPath,
    nodeId: row.nodeId ? asOutlineNodeId(row.nodeId) : null,
    tokenCount: row.tokenCount,
    snippet: row.snippet,
    contentText: row.contentText,
    contentHash: row.contentHash,
    updatedAt: row.updatedAt,
  };
}
