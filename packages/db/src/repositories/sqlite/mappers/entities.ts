import {
  artifactCapabilitiesSchema,
  artifactSourcesArraySchema,
  asActorId,
  asAttachmentId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentArtifactId,
  asDocumentAssetId,
  asDocumentId,
  asEntityAttachmentId,
  asEntityChunkId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asOutlineNodeId,
  asRevisionId,
  asSpaceId,
  asThreadBindingId,
  asWakeEventId,
  asWorkspaceId,
  commentAnchorSchema,
  entityLinkAnchorSchema,
  entityPropertySchemaFieldsArraySchema,
  parseJsonWithSchema,
  pdfAnnotationArraySchema,
  pdfExtractedPageArraySchema,
  type AttachmentRecord,
  type ChunkEmbeddingRecord,
  type DocumentArtifact,
  type DocumentArtifactSummary,
  type DocumentAsset,
  type DocumentRevision,
  type EntityAttachmentRecord,
  type EntityChunkRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertyIndexRow,
  type EntityPropertySchema,
  type EntityTagRecord,
  type OutlineNode,
  type WorkspaceTagMeta,
} from "@inkade/core";
import type {
  attachments,
  chunkEmbeddings,
  documentArtifacts,
  documentAssets,
  documentRevisions,
  entityAttachments,
  entityChunks,
  entityComments,
  entityLinks,
  entityPropertyIndex,
  entityPropertySchemas,
  entityTags,
  outlineNodes,
  workspaceTags,
} from "../../../schema/sqlite.ts";

function parseNullableJson<T>(
  raw: string | null | undefined,
  schema: { readonly safeParse: (v: unknown) => { readonly success: true; readonly data: T } | { readonly success: false } },
): T | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null) return null;
    const res = schema.safeParse(parsed);
    return res.success ? res.data : null;
  } catch {
    // intentional-fallback: corrupt nullable JSON column degrades to null.
    return null;
  }
}

export function encodeFloat32Vector(vector: readonly number[]): Buffer {
  const arr = new Float32Array(vector.length);
  for (let i = 0; i < vector.length; i++) {
    arr[i] = vector[i] ?? 0;
  }
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

export function decodeFloat32Vector(raw: Uint8Array | Buffer): number[] {
  if (!raw || raw.byteLength === 0 || raw.byteLength % 4 !== 0) {
    return [];
  }
  const aligned = new Uint8Array(raw.byteLength);
  aligned.set(raw);
  const f32 = new Float32Array(aligned.buffer);
  return Array.from(f32);
}

export function mapEntityTagRow(row: typeof entityTags.$inferSelect): EntityTagRecord {
  return {
    id: asEntityTagId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    entityType: row.entityType,
    entityId: row.entityId,
    tagKey: row.tagKey,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

export function mapEntityLinkRow(row: typeof entityLinks.$inferSelect): EntityLinkRecord {
  return {
    id: asLinkId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    srcType: row.srcType,
    srcId: row.srcId,
    srcSpaceId: asSpaceId(row.srcSpaceId),
    dstType: row.dstType,
    dstId: row.dstId,
    dstSpaceId: row.dstSpaceId ? asSpaceId(row.dstSpaceId) : null,
    dstUnresolvedKey: row.dstUnresolvedKey,
    relationKind: row.relationKind,
    anchor: parseNullableJson(row.anchorJson, entityLinkAnchorSchema),
    reanchorStatus: row.reanchorStatus,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapEntityAttachmentRow(
  row: typeof entityAttachments.$inferSelect,
): EntityAttachmentRecord {
  return {
    id: asEntityAttachmentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    entityType: row.entityType,
    entityId: row.entityId,
    attachmentId: asAttachmentId(row.attachmentId),
    role: row.role,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

export function mapEntityCommentRow(row: typeof entityComments.$inferSelect): EntityCommentRecord {
  return {
    id: asEntityCommentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    targetType: row.targetType,
    targetId: row.targetId,
    parentId: row.parentId ? asEntityCommentId(row.parentId) : null,
    anchorKind: row.anchorKind,
    color: row.color,
    anchor: parseNullableJson(row.anchorJson, commentAnchorSchema),
    bodyMarkdown: row.bodyMarkdown,
    status: row.status,
    trustTier: row.trustTier,
    authorType: row.authorType,
    authorId: row.authorId,
    authorName: row.authorName,
    bindingId: row.bindingId ? asThreadBindingId(row.bindingId) : null,
    wakeEventId: row.wakeEventId ? asWakeEventId(row.wakeEventId) : null,
    sentToAgentAt: row.sentToAgentAt,
    resolvedAt: row.resolvedAt,
    resolvedByType: row.resolvedByType,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapEntityPropertySchemaRow(
  row: typeof entityPropertySchemas.$inferSelect,
): EntityPropertySchema {
  return {
    id: asEntityPropertySchemaId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
    entityType: row.entityType,
    scopeType: row.scopeType,
    scopeId: row.scopeId,
    fields: parseJsonWithSchema(row.fieldsJson, entityPropertySchemaFieldsArraySchema, []),
    schemaVersion: row.schemaVersion,
    updatedAt: row.updatedAt,
  };
}

export function mapEntityPropertyIndexRow(
  row: typeof entityPropertyIndex.$inferSelect,
): EntityPropertyIndexRow {
  return {
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    entityType: row.entityType,
    entityId: row.entityId,
    fieldKey: row.fieldKey,
    valueIndex: row.valueIndex,
    valueText: row.valueText,
    valueNum: row.valueNum,
    valueNumInt: row.valueNumInt,
    valueDate: row.valueDate,
    valueBool: row.valueBool,
    schemaVersion: row.schemaVersion,
    updatedAt: row.updatedAt,
  };
}

export function mapEntityChunkRow(row: typeof entityChunks.$inferSelect): EntityChunkRecord {
  return {
    id: asEntityChunkId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    scopeRootType: row.scopeRootType,
    scopeRootId: row.scopeRootId,
    entityType: row.entityType,
    entityId: row.entityId,
    chunkIndex: row.chunkIndex,
    headingPath: row.headingPath,
    tokenCount: row.tokenCount,
    snippet: row.snippet,
    contentText: row.contentText,
    contentHash: row.contentHash,
    trustTier: row.trustTier,
    trashedAt: row.trashedAt,
    updatedAt: row.updatedAt,
  };
}

export function mapChunkEmbeddingRow(
  row: typeof chunkEmbeddings.$inferSelect,
): ChunkEmbeddingRecord {
  return {
    chunkId: asEntityChunkId(row.chunkId),
    workspaceId: asWorkspaceId(row.workspaceId),
    modelKey: row.modelKey,
    dimensions: row.dimensions,
    vector: decodeFloat32Vector(row.vectorBlob),
    updatedAt: row.updatedAt,
  };
}

export function mapAttachmentRow(row: typeof attachments.$inferSelect): AttachmentRecord {
  return {
    id: asAttachmentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    mimeType: row.mimeType,
    byteSize: row.byteSize,
    sha256: row.sha256,
    storageKey: row.storageKey,
    filename: row.filename,
    extractedText: row.extractedText,
    extractionStatus: row.extractionStatus,
    uploadedByActorKey: row.uploadedByActorKey ?? null,
    createdAt: row.createdAt,
  };
}

export function mapDocumentRevisionRow(
  row: typeof documentRevisions.$inferSelect,
): DocumentRevision {
  return {
    id: asRevisionId(row.id),
    documentId: asDocumentId(row.documentId),
    version: row.version,
    contentMarkdown: row.contentMarkdown,
    changeSummary: row.changeSummary,
    actorType: row.actorType,
    actorId: row.actorId ? asActorId(row.actorId) : null,
    createdAt: row.createdAt,
    batchId: row.batchId ? asAuditBatchId(row.batchId) : null,
    executionMode: row.executionMode,
    reversedByAuditId: row.reversedByAuditId ? asAuditLogId(row.reversedByAuditId) : null,
  };
}

export function mapWorkspaceTagRow(row: typeof workspaceTags.$inferSelect): WorkspaceTagMeta {
  return {
    workspaceId: asWorkspaceId(row.workspaceId),
    tagKey: row.tagKey,
    displayName: row.displayName,
    color: row.color,
    icon: row.icon,
    description: row.description,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapOutlineNodeRow(row: typeof outlineNodes.$inferSelect): OutlineNode {
  return {
    id: asOutlineNodeId(row.id),
    documentId: asDocumentId(row.documentId),
    parentNodeId: row.parentNodeId ? asOutlineNodeId(row.parentNodeId) : null,
    orderKey: row.orderKey,
    contentMarkdown: row.contentMarkdown,
    contentText: row.contentText,
    noteMarkdown: row.noteMarkdown,
    noteText: row.noteText,
    checked: row.checked,
    collapsed: Boolean(row.collapsed),
    authorType: row.authorType === "agent" ? "agent" : "human",
    authorId: row.authorId ? asActorId(row.authorId) : null,
    sourceBindingId: row.sourceBindingId ? asThreadBindingId(row.sourceBindingId) : null,
    mirrorOfNodeId: row.mirrorOfNodeId ? asOutlineNodeId(row.mirrorOfNodeId) : null,
    rolledOverToDocId: row.rolledOverToDocId ? asDocumentId(row.rolledOverToDocId) : null,
    embeddedEntity:
      row.embeddedEntityType && row.embeddedEntityId
        ? { entityType: row.embeddedEntityType, entityId: row.embeddedEntityId }
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export type DocumentArtifactSummaryRow = Omit<
  typeof documentArtifacts.$inferSelect,
  "deletedAt" | "htmlSource"
>;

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
    extractedPages: parseJsonWithSchema(row.extractedPagesJson, pdfExtractedPageArraySchema, []),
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
