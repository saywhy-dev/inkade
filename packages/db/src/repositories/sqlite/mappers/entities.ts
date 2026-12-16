import {
  asActorId,
  asAttachmentId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asEntityChunkId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asEntityTagId,
  asLinkId,
  asObjectId,
  asOutlineNodeId,
  asRevisionId,
  asSpaceId,
  asThreadBindingId,
  asWakeEventId,
  asWorkspaceId,
  commentAnchorSchema,
  entityLinkAnchorSchema,
  entityPropertySchemaFieldsArraySchema,
  jsonRecordSchema,
  OBJECT_CAPABILITIES,
  parseJsonWithSchema,
  type DocumentRevision,
  type EntityChunkRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertyIndexRow,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ObjectBlobRecord,
  type ObjectCapability,
  type ObjectRecord,
  type ObjectTypeIcon,
  type ObjectTypeRecord,
  type OutlineNode,
  type WorkspaceTagMeta,

  type EntityType,
} from "@inkade/core";
import type {
  documentRevisions,
  objectBlobs,
  objectTypes,
  objects,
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

export function mapObjectBlobRow(row: typeof objectBlobs.$inferSelect): ObjectBlobRecord {
  return {
    id: row.id as ObjectBlobRecord["id"],
    workspaceId: row.workspaceId as ObjectBlobRecord["workspaceId"],
    spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
    objectType: row.objectType,
    objectId: row.objectId as ObjectBlobRecord["objectId"],
    blobId: row.blobId as ObjectBlobRecord["blobId"],
    role: row.role,
    source: row.source,
    sourceRefId: row.sourceRefId,
    createdAt: row.createdAt,
    deletedAt: row.deletedAt,
  };
}

const OBJECT_CAPABILITY_SET: ReadonlySet<string> = new Set(OBJECT_CAPABILITIES);

function parseObjectCapabilities(raw: string): readonly ObjectCapability[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is ObjectCapability => typeof item === "string" && OBJECT_CAPABILITY_SET.has(item),
    );
  } catch {
    return [];
  }
}

export function mapObjectTypeRow(row: typeof objectTypes.$inferSelect): ObjectTypeRecord {
  return {
    workspaceId: asWorkspaceId(row.workspaceId),
    typeId: row.typeId,
    name: row.name,
    pluralName: row.pluralName,
    icon: row.icon as ObjectTypeIcon | null,
    description: row.description,
    capabilities: parseObjectCapabilities(row.capabilitiesJson),
    defaultLayout: row.defaultLayout,
    builtIn: row.builtIn,
    allowAgentWrite: row.allowAgentWrite,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapObjectRow(row: typeof objects.$inferSelect): ObjectRecord {
  return {
    id: asObjectId(row.id),
    typeId: row.typeId,
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: row.spaceId ? asSpaceId(row.spaceId) : null,
    parentId: row.parentId ? asObjectId(row.parentId) : null,
    title: row.title,
    summary: row.summary,
    icon: row.icon,
    coverBlobId: row.coverBlobId ? asAttachmentId(row.coverBlobId) : null,
    trustTier: row.trustTier,
    visibility: row.visibility,
    data: parseJsonWithSchema(row.dataJson, jsonRecordSchema, {}),
    ownerAttestedAt: row.ownerAttestedAt,
    ownerAttestedBy: row.ownerAttestedBy,
    ownerAttestedHash: row.ownerAttestedHash,
    version: row.version,
    syncSeq: row.syncSeq,
    trashedAt: row.trashedAt,
    deletedAt: row.deletedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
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
    scopeRootType: row.scopeRootType as EntityType,
    scopeRootId: row.scopeRootId,
    entityType: row.entityType as EntityType,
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
        ? { entityType: row.embeddedEntityType as EntityType, entityId: row.embeddedEntityId }
        : null,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export {
  mapAttachmentRow,
  mapDocumentArtifactRow,
  mapDocumentArtifactSummaryRow,
  mapDocumentAssetRow,
  type DocumentArtifactSummaryRow,
} from "./assets.ts";
