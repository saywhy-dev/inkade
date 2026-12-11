import {
  asActorId,
  asAuditBatchId,
  asAuditLogId,
  asDocumentId,
  asHighlightCommentId,
  asHighlightId,
  asLinkId,
  asOutlineNodeId,
  asRevisionId,
  asSpaceId,
  asTaskTargetId,
  asThreadBindingId,
  asWakeEventId,
  asWorkspaceId,
  jsonRecordSchema,
  parseJsonWithSchema,
  stringArraySchema,
  type DocumentHighlight,
  type DocumentLink,
  type DocumentRecord,
  type DocumentRevision,
  type DocumentSummary,
  type DocumentTaskRecord,
  type DocumentTriageState,
  type HighlightComment,
  type OutlineNode,
} from "@inkade/core";
import type {
  documentHighlights,
  documentLinks,
  documentRevisions,
  documents,
  documentTasks,
  highlightComments,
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
    ...(row.sourceDocId !== null ? { sourceDocId: asDocumentId(row.sourceDocId) } : {}),
    ...(row.sourceHighlightId !== null
      ? { sourceHighlightId: asHighlightId(row.sourceHighlightId) }
      : {}),
    mirrorOfNodeId: row.mirrorOfNodeId ? asOutlineNodeId(row.mirrorOfNodeId) : null,
    rolledOverToDocId: row.rolledOverToDocId ? asDocumentId(row.rolledOverToDocId) : null,
    ...(row.taskPriority !== null ? { priority: row.taskPriority } : {}),
    ...(row.taskScheduledDate !== null ? { scheduledDate: row.taskScheduledDate } : {}),
    ...(row.taskScheduledSlot !== null ? { scheduledSlot: row.taskScheduledSlot } : {}),
    ...(row.taskScheduledStartMin !== null ? { scheduledStartMin: row.taskScheduledStartMin } : {}),
    ...(row.taskDueDate !== null ? { dueDate: row.taskDueDate } : {}),
    ...(row.taskDurationMin !== null ? { durationMin: row.taskDurationMin } : {}),
    ...(row.taskRecurrenceRule !== null ? { recurrenceRule: row.taskRecurrenceRule } : {}),
    ...(row.taskCompletedAt !== null ? { completedAt: row.taskCompletedAt } : {}),
    ...(row.taskSpawnedNextNodeId !== null
      ? { spawnedNextNodeId: asOutlineNodeId(row.taskSpawnedNextNodeId) }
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

export function mapLinkRow(row: typeof documentLinks.$inferSelect): DocumentLink {
  return {
    id: asLinkId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    sourceDocumentId: asDocumentId(row.sourceDocumentId),
    sourceNodeId: row.sourceNodeId ? asOutlineNodeId(row.sourceNodeId) : null,
    targetDocumentId: row.targetDocumentId ? asDocumentId(row.targetDocumentId) : null,
    targetSlugOrTitle: row.targetSlugOrTitle,
    anchorText: row.anchorText,
    contextSnippet: row.contextSnippet,
    createdAt: row.createdAt,
  };
}

export function mapHighlightRow(
  row: typeof documentHighlights.$inferSelect,
  commentCount?: number,
): DocumentHighlight {
  return {
    id: asHighlightId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    documentId: asDocumentId(row.documentId),
    anchorKind: row.anchorKind ?? "quote",
    quote: row.quote,
    prefixContext: row.prefixContext,
    suffixContext: row.suffixContext,
    color: row.color,
    noteMarkdown: row.noteMarkdown,
    bindingId: row.bindingId ? asThreadBindingId(row.bindingId) : null,
    status: row.status,
    anchorStatus: row.anchorStatus,
    resolvedAt: row.resolvedAt ?? null,
    resolvedByType: row.resolvedByType ?? null,
    ...(commentCount !== undefined ? { commentCount } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapHighlightCommentRow(
  row: typeof highlightComments.$inferSelect,
): HighlightComment {
  return {
    id: asHighlightCommentId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    highlightId: asHighlightId(row.highlightId),
    documentId: asDocumentId(row.documentId),
    authorType: row.authorType,
    authorId: row.authorId ?? null,
    authorName: row.authorName,
    bodyMarkdown: row.bodyMarkdown,
    sentToAgentAt: row.sentToAgentAt ?? null,
    wakeEventId: row.wakeEventId ? asWakeEventId(row.wakeEventId) : null,
    createdAt: row.createdAt,
  };
}

export function mapDocumentTaskRow(row: typeof documentTasks.$inferSelect): DocumentTaskRecord {
  return {
    id: asTaskTargetId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    sourceEngine: row.sourceEngine,
    docId: asDocumentId(row.docId),
    ...(row.sourceDocId !== null ? { sourceDocId: asDocumentId(row.sourceDocId) } : {}),
    ...(row.sourceHighlightId !== null
      ? { sourceHighlightId: asHighlightId(row.sourceHighlightId) }
      : {}),
    blockKey: row.blockKey,
    lineIndex: row.lineIndex,
    title: row.title,
    completed: Boolean(row.completed),
    priority: row.priority ?? null,
    scheduledDate: row.scheduledDate,
    scheduledStartMin: row.scheduledStartMin,
    durationMin: row.durationMin,
    dueDate: row.dueDate,
    recurrenceRule: row.recurrenceRule ?? null,
    spaceId: asSpaceId(row.spaceId),
    tags: parseJsonWithSchema(row.tagsJson, stringArraySchema, []),
    updatedAt: row.updatedAt,
  };
}
