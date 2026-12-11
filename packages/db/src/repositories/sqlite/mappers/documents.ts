import {
  asActorId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asOutlineNodeId,
  asRevisionId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  jsonRecordSchema,
  parseJsonWithSchema,
  type DocumentRecord,
  type DocumentRevision,
  type DocumentSummary,
  type DocumentTriageState,
  type OutlineNode,
} from "@inkade/core";
import type {
  documentRevisions,
  documents,
  outlineNodes,
} from "../../../schema/sqlite.ts";

export type DocumentSummaryRow = Omit<
  typeof documents.$inferSelect,
  "contentMarkdown" | "contentText"
>;

export function mapDocumentSummaryRow(
  row: DocumentSummaryRow,
  tags: readonly string[],
  triage?: DocumentTriageState,
): DocumentSummary {
  return {
    id: asDocumentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    spaceId: asSpaceId(row.spaceId),
    kind: row.kind,
    visibility: row.visibility,
    trustTier: row.trustTier,
    ...(row.ownerAttestedAt !== null ? { ownerAttestedAt: row.ownerAttestedAt } : {}),
    ...(row.ownerAttestedBy !== null ? { ownerAttestedBy: asUserId(row.ownerAttestedBy) } : {}),
    ...(row.ownerAttestedHash !== null ? { ownerAttestedHash: row.ownerAttestedHash } : {}),
    ...(triage ? { triage } : {}),
    title: row.title,
    ...(row.icon !== null && row.icon !== undefined ? { icon: row.icon } : {}),
    ...(row.docStatus !== null && row.docStatus !== undefined ? { docStatus: row.docStatus } : {}),
    slug: row.slug,
    dailyDate: row.dailyDate,
    excerpt: row.excerpt,
    tags,
    sourceUrl: row.sourceUrl ?? undefined,
    sourceMeta: parseJsonWithSchema(row.sourceMetaJson, jsonRecordSchema.nullable(), null),
    properties: parseJsonWithSchema(row.propertiesJson, jsonRecordSchema.nullable(), null),
    version: row.version,
    pinned: row.pinned,
    unreadAgentUpdate: row.unreadAgentUpdate,
    lastEditedByType: row.lastEditedByType,
    trashedAt: row.trashedAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapDocumentRow(
  row: typeof documents.$inferSelect,
  tags: readonly string[],
  triage?: DocumentTriageState,
): DocumentRecord {
  return {
    ...mapDocumentSummaryRow(row, tags, triage),
    contentMarkdown: row.contentMarkdown,
    contentText: row.contentText,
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
    collapsed: row.collapsed,
    authorType: row.authorType,
    authorId: row.authorId ? asActorId(row.authorId) : null,
    sourceBindingId: row.sourceBindingId ? asThreadBindingId(row.sourceBindingId) : null,
    mirrorOfNodeId: row.mirrorOfNodeId ? asOutlineNodeId(row.mirrorOfNodeId) : null,
    rolledOverToDocId: row.rolledOverToDocId ? asDocumentId(row.rolledOverToDocId) : null,
    ...(row.embeddedEntityType && row.embeddedEntityId
      ? {
          embeddedEntity: {
            entityType: row.embeddedEntityType,
            entityId: row.embeddedEntityId,
          },
        }
      : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deletedAt: row.deletedAt,
  };
}

export function mapRevisionRow(row: typeof documentRevisions.$inferSelect): DocumentRevision {
  return {
    id: asRevisionId(row.id),
    documentId: asDocumentId(row.documentId),
    version: row.version,
    contentMarkdown: row.contentMarkdown,
    changeSummary: row.changeSummary,
    actorType: row.actorType,
    actorId: row.actorId ? asActorId(row.actorId) : null,
    createdAt: row.createdAt,
    ...(row.batchId !== null ? { batchId: asAuditBatchId(row.batchId) } : {}),
    executionMode: row.executionMode,
    ...(row.reversedByAuditId !== null
      ? { reversedByAuditId: asAuditLogId(row.reversedByAuditId) }
      : {}),
  };
}
